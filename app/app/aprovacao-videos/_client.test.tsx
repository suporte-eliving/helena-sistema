import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ImagemEditorial } from "./_imagens";

const avisos = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn(), warning: vi.fn(), info: vi.fn() }));
vi.mock("sonner", () => ({ toast: avisos }));

const empresa = {
  userId: "pessoa-a", orgId: "685b4119-eb44-4f2c-b901-41845cd845cf",
  orgName: "Oficina do Bairro", podeAlternar: true,
};

const { replaceMock, searchParamsState, idioma } = vi.hoisted(() => ({
  idioma: { atual: "pt-BR" },
  replaceMock: vi.fn(),
  searchParamsState: { current: new URLSearchParams() },
}));

vi.mock("next/navigation", () => ({
  useRouter: () => ({ replace: replaceMock, push: vi.fn(), prefetch: vi.fn() }),
  useSearchParams: () => searchParamsState.current,
}));

vi.mock("@/lib/i18n/IdiomaProvider", () => ({
  useIdioma: () => idioma.atual,
}));

vi.mock("@/hooks/i18n/useT", () => ({
  useT: () => (texto: string) => texto,
}));

import {
  AprovacaoVideosClient,
  DRIVE_OAUTH_KNOWN_ERROR_CODES,
  buildUrlWithoutDriveOAuthParams,
  formatDriveOAuthError,
  resolveDriveOAuthParams,
} from "./_client";

const rotaDasImagens = "/api/v1/marketing/fila-imagens";
const agendada = {
  id: "00420d65-2ffc-42b2-a064-f50248eacc27",
  title: "Foto da inauguração",
  status: "scheduled",
  scheduledFor: "2030-04-18T13:30:00.000Z",
  timeZone: "America/Sao_Paulo",
  brand: "Oficina",
  caption: "Visite a oficina",
  updatedAt: "2029-11-27T15:00:00.000Z",
  images: [{ url: "https://fotos.invalid/imagens-da-fila/inauguracao.png", alt: "Fachada da oficina" }],
  destinations: ["Instagram"],
};
const rascunho = {
  ...agendada,
  id: "bbbea750-fe9e-4024-bfb4-a325a65f18f9",
  title: "Teste local | Helena",
  caption: "Imagem ainda em preparação",
  status: "draft",
  scheduledFor: null,
  images: [{ url: "https://fotos.invalid/imagens-da-fila/icone.png", alt: "Ícone de demonstração" }],
  destinations: [],
};

function simularFila(
  responder: (orgId: string) => { orgId: string; items: ImagemEditorial[] },
) {
  const videos = global.fetch;
  const pedidos: { url: string; metodo: string; orgId: string }[] = [];
  global.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const orgId = new Headers(init?.headers).get("X-Org-Da-Aba") ?? "";
    const metodo = init?.method ?? "GET";
    pedidos.push({ url, metodo, orgId });
    if (metodo !== "GET") return new Response(null, { status: 405 });
    if (url === rotaDasImagens) {
      return Response.json({ data: { ...responder(orgId), truncated: false } });
    }
    const res = await videos(input, init);
    if (!url.startsWith("/api/v1/videos?")) return res;
    const { data } = await res.json();
    const filtro = new URLSearchParams(url.split("?")[1]).get("status");
    if (orgId !== empresa.orgId) {
      data.items = [];
      data.countsByStatus = {};
      data.countsByCharacter = {};
    } else {
      data.countsByStatus.scheduled = 1;
      if (!filtro || filtro === "scheduled") {
        data.items = [{ ...data.items[0], status: "scheduled", scheduled_for: agendada.scheduledFor }];
      }
    }
    return Response.json({ data });
  }) as typeof fetch;
  return pedidos;
}

describe("AprovacaoVideosClient", () => {
  const originalFetch = global.fetch;

  beforeEach(() => {
    vi.clearAllMocks();
    replaceMock.mockReset();
    idioma.atual = "pt-BR";
    searchParamsState.current = new URLSearchParams();

    const sampleVideo = {
      id: "11111111-1111-4111-8111-111111111111",
      organization_id: "685b4119-eb44-4f2c-b901-41845cd845cf",
      source_id: "22222222-2222-4222-8222-222222222222",
      drive_file_id: "1RZumzHYOVwZlvv18kmwmuYc59HZqRkvX",
      drive_file_name: "VID-RAF-PUB-001_v01.mp4",
      drive_md5: "e".repeat(32),
      drive_web_view_link: "https://drive.google.com/file/d/1RZumzHYOVwZlvv18kmwmuYc59HZqRkvX/view",
      drive_thumbnail_link: null,
      size_bytes: 25530541,
      drive_srt_file_id: null,
      drive_caption_file_id: null,
      character_name: "Rafael",
      title: "VID-RAF-PUB-001 — Antissabotagem 90s",
      caption_instagram: "Legenda teste IG",
      caption_tiktok: "Legenda teste TT",
      srt_content: null,
      status: "pending_approval",
      publish_mode: "auto_grid",
      target_accounts: [],
      tiktok_options: {},
      scheduled_for: null,
      approved_by: null,
      approved_at: null,
      rejected_reason: null,
      published_at: null,
      last_error: null,
      retry_count: 0,
      next_retry_at: null,
      created_at: "2026-11-20T15:00:00.000Z",
      updated_at: "2026-11-20T15:00:00.000Z",
      jobs: [],
    };

    const source = {
      id: "22222222-2222-4222-8222-222222222222",
      status: "disconnected",
      accountEmail: "eliving.oficial@gmail.com",
      rootFolderId: "1yAKjrk6A2ObADIwLTTz7M8zawRcuym7q",
      rootFolderName: "eLiving_Escala_200_Prontos",
      dailyLimit: 4,
      timezone: "America/Sao_Paulo",
      publishSlots: ["09:00", "11:30", "14:00", "16:30"],
      interleaveCharacters: true,
      defaultTargets: [],
      characterTargets: {},
      defaultTiktokOptions: {
        privacyLevel: "PUBLIC_TO_EVERYONE",
        allowComment: true,
        allowDuet: true,
        allowStitch: true,
        videoMadeWithAi: false,
      },
      lastSyncAt: "2026-11-20T15:00:00.000Z",
      lastSyncError: null,
    };

    global.fetch = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.startsWith("/api/v1/videos/config")) {
        return new Response(
          JSON.stringify({
            data: {
              googleOAuthConfigured: false,
              callbackPath: "/api/v1/videos/drive/callback",
              source,
              socialAccounts: [],
            },
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      return new Response(
        JSON.stringify({
          data: {
            items: [sampleVideo],
            countsByStatus: {
              pending_approval: 200,
              approved: 0,
              scheduled: 0,
              publishing: 0,
              published: 0,
              rejected: 0,
              failed: 0,
            },
            countsByCharacter: { Rafael: 50, Alex: 50, "Dr. Vital": 50, Sirlene: 50 },
            source,
            socialAccounts: [],
          },
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    }) as typeof fetch;
  });

  afterEach(() => {
    global.fetch = originalFetch;
    cleanup();
  });

  it.each(["parcial", "completo", "duplicado", "sem recibo", "empresa errada"] as const)(
    "relata os vídeos confirmados e mantém os demais selecionados (%s)", async (tipo) => {
      const origem = global.fetch;
      const id1 = "11111111-1111-4111-8111-111111111111";
      const id2 = "22222222-2222-4222-8222-222222222222";
      const pedidos: string[] = [];
      const versoes: unknown[] = [];
      global.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        if (url.endsWith("/bulk-approve")) {
          pedidos.push(new Headers(init?.headers).get("X-Org-Da-Aba") ?? "");
          versoes.push(JSON.parse(String(init?.body)).expectedUpdates);
          const ids = tipo === "parcial" ? [id2] : tipo === "duplicado" ? [id1, id1] : [id1, id2];
          return Response.json({ data: {
            organizationId: tipo === "empresa errada" ? id2 : empresa.orgId,
            aprovados: ids.length,
            agendamentos: tipo === "sem recibo" ? [] : ids.map((videoId) => ({
              videoId, scheduledFor: "2030-12-01T15:00:00Z",
            })),
          } });
        }
        const res = await origem(input, init);
        if (!url.startsWith("/api/v1/videos?")) return res;
        const { data } = await res.json();
        data.items.push({ ...data.items[0], id: id2, title: "Segundo vídeo local" });
        return Response.json({ data });
      }) as typeof fetch;
      const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
      render(<QueryClientProvider client={qc}><AprovacaoVideosClient {...empresa} /></QueryClientProvider>);
      const primeiro = await screen.findByRole("checkbox", { name: /Antissabotagem/ });
      const segundo = screen.getByRole("checkbox", { name: "Segundo vídeo local" });
      fireEvent.click(screen.getByRole("button", { name: "Selecionar todos visíveis" }));
      fireEvent.click(screen.getByRole("button", { name: "Aprovar 2 selecionados na grade" }));
      if (tipo === "parcial") {
        await waitFor(() => expect(avisos.warning).toHaveBeenCalledWith(expect.stringContaining("1 de 2")));
      } else if (tipo === "completo") {
        await waitFor(() => expect(avisos.success).toHaveBeenCalledWith(expect.stringContaining("2 vídeo")));
      } else {
        await waitFor(() => expect(avisos.error).toHaveBeenCalledWith(expect.stringMatching(/não foi confirmada/)));
      }
      expect(avisos.success).toHaveBeenCalledTimes(tipo === "completo" ? 1 : 0);
      expect(primeiro.getAttribute("aria-checked")).toBe(String(tipo !== "completo"));
      expect(segundo.getAttribute("aria-checked")).toBe(String(tipo !== "completo" && tipo !== "parcial"));
      expect(pedidos).toEqual([empresa.orgId]);
      expect(versoes).toEqual([{ [id1]: "2026-11-20T15:00:00.000Z", [id2]: "2026-11-20T15:00:00.000Z" }]);
    },
  );

  it.each([false, true])("só permite executar a automação quando a fila está ativa (%s)", async (ativa) => {
    const origem = global.fetch;
    let envios = 0;
    global.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      if (!String(input).endsWith("/comment-rules")) return origem(input, init);
      if (init?.method === "POST") {
        envios++;
        return Response.json({ data: { summary: { dmsEnviadas: 1, erros: 0 } } });
      }
      return Response.json({ data: { canRunNow: ativa, rules: [] } });
    }) as typeof fetch;
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(<QueryClientProvider client={qc}><AprovacaoVideosClient {...empresa} /></QueryClientProvider>);
    fireEvent.click(await screen.findByRole("button", { name: "Comentou → Direct" }));
    await screen.findByText("Nenhuma regra cadastrada ainda.");
    const botao = screen.getByRole("button", { name: "Executar varredura agora" });
    expect(botao.hasAttribute("disabled")).toBe(!ativa);
    fireEvent.click(botao);
    if (ativa) await waitFor(() => expect(avisos.success).toHaveBeenCalledOnce());
    else expect(avisos.success).not.toHaveBeenCalled();
    expect(envios).toBe(ativa ? 1 : 0);
  });

  it("ao voltar do editor, mantém Imagens e Agendados sem gravar a busca no endereço", async () => {
    const endereco = window.location.href;
    const segunda = { ...agendada, id: "43fef4f5-1363-45c8-935d-f750120ebbf9", title: "Segunda foto" };
    const pedidos = simularFila((orgId) => ({ orgId, items: [agendada, segunda, rascunho] }));
    const montar = () => (
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
        <AprovacaoVideosClient {...empresa} podeVerImagens />
      </QueryClientProvider>
    );
    try {
      window.history.replaceState(null, "", "/app/aprovacao-videos?origem=menu#fila");
      const primeira = render(montar());
      await screen.findByDisplayValue("VID-RAF-PUB-001 — Antissabotagem 90s");
      fireEvent.click(screen.getByRole("button", { name: "Imagens" }));
      fireEvent.keyDown(screen.getByRole("tab", { name: /Agendados.*2/ }), { key: "Enter" });
      fireEvent.click(screen.getByRole("button", { name: /Segunda foto/ }));
      fireEvent.change(screen.getByRole("searchbox"), { target: { value: "busca reservada" } });
      const params = new URLSearchParams(window.location.search);
      expect(params.get("origem")).toBe("menu");
      expect(params.get("midia")).toBe("imagens");
      expect(params.get("fila")).toBe("agendados");
      expect(params.get("foto_fila")).toBe(segunda.id);
      expect(window.location.hash).toBe("#fila");
      expect(window.location.href).not.toContain("reservada");
      primeira.unmount();
      searchParamsState.current = params;
      pedidos.length = 0;
      render(montar());
      expect(await screen.findByRole("heading", { name: "Segunda foto" })).toBeTruthy();
      expect(screen.getByRole("button", { name: "Imagens" }).getAttribute("aria-pressed")).toBe("true");
      expect(screen.getByRole("tab", { name: /Agendados.*2/ }).getAttribute("aria-selected")).toBe("true");
      expect(pedidos.every((p) => !p.url.startsWith("/api/v1/videos?"))).toBe(true);
    } finally {
      window.history.replaceState(null, "", endereco);
    }
  });

  function montarPaginada(proxima: () => Response, inicial: ImagemEditorial[] = [agendada]) {
    const original = global.fetch;
    const leituras: string[] = [];
    global.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (!url.startsWith(rotaDasImagens)) return original(input, init);
      expect(new Headers(init?.headers).get("X-Org-Da-Aba")).toBe(empresa.orgId);
      expect(init?.method ?? "GET").toBe("GET");
      leituras.push(url);
      return url === rotaDasImagens
        ? Response.json({ data: { orgId: empresa.orgId, items: inicial, truncated: true,
            pagination: { offset: 0, total: 201, nextOffset: 200 } } })
        : proxima();
    }) as typeof fetch;
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(<QueryClientProvider client={qc}><AprovacaoVideosClient {...empresa} podeVerImagens /></QueryClientProvider>);
    return leituras;
  }

  const outraFoto = { ...agendada, id: "43fef4f5-1363-45c8-935d-f750120ebbf9", title: "Foto da outra página" };
  function paginaFinal(item = outraFoto, orgId = empresa.orgId) {
    return Response.json({ data: { orgId, items: [item], truncated: false,
      pagination: { offset: 200, total: 201, nextOffset: null } } });
  }
  async function verFotosAgendadas() {
    await screen.findByRole("button", { name: "Carregar mais imagens" });
    fireEvent.click(screen.getByRole("button", { name: /Agendados/i, pressed: false }));
    fireEvent.click(screen.getByRole("button", { name: "Imagens" }));
  }
  const continuarFotos = () => fireEvent.click(screen.getByRole("button", { name: "Carregar mais imagens" }));

  it("mantém Agendados ao abrir Imagens enquanto a primeira leitura de fotos está pendente", async () => {
    const pedidos = simularFila(() => ({ orgId: empresa.orgId, items: [rascunho, agendada] }));
    const base = global.fetch;
    let liberar!: () => void;
    const pendente = new Promise<void>((resolve) => { liberar = resolve; });
    global.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      if (String(input) === rotaDasImagens) await pendente;
      return base(input, init);
    }) as typeof fetch;
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(<QueryClientProvider client={qc}><AprovacaoVideosClient {...empresa} podeVerImagens /></QueryClientProvider>);
    try {
      await screen.findByDisplayValue("VID-RAF-PUB-001 — Antissabotagem 90s");
      fireEvent.click(screen.getByRole("button", { name: /Agendados/i, pressed: false }));
      fireEvent.click(screen.getByRole("button", { name: "Imagens" }));
      expect(screen.getByRole("button", { name: /Agendados/i, pressed: true })).toBeVisible();
      expect(screen.queryByText(agendada.title)).toBeNull();
    } finally {
      liberar();
    }
    expect(await screen.findByRole("heading", { name: agendada.title })).toBeVisible();
    expect(screen.getByRole("button", { name: /Agendados/i, pressed: true })).toBeVisible();
    expect(screen.queryByText(rascunho.title)).toBeNull();
    expect(pedidos.filter((pedido) => pedido.url === rotaDasImagens)).toHaveLength(1);
    expect(pedidos.every((pedido) => pedido.metodo === "GET" && pedido.orgId === empresa.orgId)).toBe(true);
  });

  it("busca a próxima página e conserva Agendados quando a primeira só tem vídeos", async () => {
    const leituras = montarPaginada(() => paginaFinal(), []);
    await verFotosAgendadas();
    expect(screen.getByText("Carregue mais imagens para continuar a busca.")).toBeVisible();
    continuarFotos();
    expect(await screen.findByRole("heading", { name: outraFoto.title })).toBeVisible();
    expect(screen.queryByRole("button", { name: "Carregar mais imagens" })).toBeNull();
    expect(leituras).toEqual([rotaDasImagens, rotaDasImagens + "?offset=200"]);
    expect(screen.getByRole("button", { name: /Agendados/i, pressed: true })).toBeTruthy();
  });

  it("mantém a foto selecionada em falha transitória e recupera a continuação", async () => {
    let falha = true;
    const leituras = montarPaginada(() => falha ? new Response(null, { status: 503 }) : paginaFinal());
    await verFotosAgendadas();
    fireEvent.click(screen.getByRole("button", { name: /Foto da inauguração/ }));
    continuarFotos();
    expect(await screen.findByText(/Não foi possível carregar mais imagens/)).toBeVisible();
    expect(screen.getByRole("heading", { name: agendada.title })).toBeVisible();
    falha = false;
    continuarFotos();
    expect(await screen.findByRole("button", { name: /Foto da outra página/ })).toBeVisible();
    expect(screen.getByRole("heading", { name: agendada.title })).toBeVisible();
    expect(leituras.slice(1)).toEqual([rotaDasImagens + "?offset=200", rotaDasImagens + "?offset=200"]);
  });

  it.each(["outra empresa", "permissão revogada"])("oculta as fotos após %s na continuação", async (motivo) => {
    montarPaginada(() => motivo === "outra empresa"
      ? paginaFinal(outraFoto, "empresa-b") : new Response(null, { status: 403 }));
    await verFotosAgendadas();
    expect(screen.getByRole("heading", { name: agendada.title })).toBeVisible();
    continuarFotos();
    expect(await screen.findByText("Imagens indisponíveis")).toBeVisible();
    expect(screen.queryByText(agendada.title)).toBeNull();
    expect(screen.queryByText(outraFoto.title)).toBeNull();
    expect(screen.queryByAltText("Fachada da oficina")).toBeNull();
  });

  it("sinaliza mudança entre páginas sem duplicar a mesma postagem", async () => {
    montarPaginada(() => paginaFinal(agendada));
    await verFotosAgendadas();
    continuarFotos();
    expect(await screen.findByRole("button", { name: "Atualizar imagens" })).toBeVisible();
    expect(screen.getAllByRole("button", { name: /Foto da inauguração/ })).toHaveLength(1);
  });

  it("reúne fotos e vídeos agendados, filtra a mídia e separa os rascunhos sem publicar", async () => {
    const pedidos = simularFila((orgId) => ({ orgId, items: [agendada, rascunho] }));
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(<QueryClientProvider client={qc}><AprovacaoVideosClient {...empresa} podeVerImagens /></QueryClientProvider>);
    const video = "VID-RAF-PUB-001 — Antissabotagem 90s";
    await screen.findByDisplayValue(video);
    fireEvent.click(screen.getByRole("button", { name: /Agendados/i, pressed: false }));
    expect((await screen.findAllByText(agendada.title)).length).toBeGreaterThan(0);
    expect(screen.queryByText(rascunho.title)).toBeNull();
    const filtrar = (name: string) => {
      const grupo = screen.getByRole("group", { name: "Tipo de mídia" });
      fireEvent.click(within(grupo).getByRole("button", { name }));
    };
    filtrar("Imagens");
    const [foto] = await screen.findAllByRole("img", { name: "Fachada da oficina" });
    expect(foto?.getAttribute("src")).toBe("https://fotos.invalid/imagens-da-fila/inauguracao.png");
    expect(screen.queryByTitle(video)).toBeNull();
    expect(screen.queryByRole("button", { name: /Aprovar na grade|Agendar data|Publicar agora/i })).toBeNull();
    filtrar("Vídeos");
    expect(await screen.findByTitle(video)).toBeTruthy();
    expect(screen.queryByText(agendada.title)).toBeNull();
    expect(screen.queryByAltText("Fachada da oficina")).toBeNull();
    filtrar("Tudo");
    expect((await screen.findAllByText(agendada.title)).length).toBeGreaterThan(0);
    fireEvent.keyDown(screen.getByRole("tab", { name: /Rascunhos/i }), { key: "Enter" });
    expect((await screen.findAllByText(rascunho.title)).length).toBeGreaterThan(0);
    expect(screen.queryByText(agendada.title)).toBeNull();
    expect(screen.queryByTitle(video)).toBeNull();
    expect(screen.queryByRole("button", { name: /Aprovar na grade|Agendar data|Publicar agora/i })).toBeNull();
    expect(pedidos.some((p) => p.url === rotaDasImagens)).toBe(true);
    expect(pedidos.every((p) => p.metodo === "GET" && p.orgId === empresa.orgId)).toBe(true);
  });

  it("combina a marca com Canceladas e Sem marca sem mostrar vídeos nem manter o filtro em outra empresa", async () => {
    const marca = "a6b30c80-e681-481b-90c3-08aa4e54fb6d";
    const outra = "d896fd0a-664c-4db4-9b28-1dc1f8fa2f11";
    const baixada = { ...rascunho, title: "Oficina cancelada", status: "cancelled", brandId: marca };
    const livre = { ...baixada, id: "livre", title: "Sem vínculo", brandId: null, brand: null };
    const pedidos = simularFila((orgId) => ({
      orgId, items: orgId === empresa.orgId
        ? [baixada, livre, { ...agendada, brandId: outra, brand: "Exposição" }] : [],
    }));
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const montar = (orgId: string) => (
      <QueryClientProvider client={qc}>
        <AprovacaoVideosClient {...empresa} orgId={orgId} podeVerImagens />
      </QueryClientProvider>
    );
    const { rerender } = render(montar(empresa.orgId));
    await screen.findByDisplayValue("VID-RAF-PUB-001 — Antissabotagem 90s");
    const grupo = screen.getByRole("group", { name: "Tipo de mídia" });
    fireEvent.click(within(grupo).getByRole("button", { name: "Imagens" }));
    const seletor = await screen.findByRole("combobox", { name: "Marca da postagem" });
    const destino = () => new URL(
      screen.getByRole("link", { name: "Nova postagem com imagem" }).getAttribute("href")!,
      "https://teste.invalid",
    ).searchParams;
    expect(destino().get("organization_id")).toBe(empresa.orgId);
    expect(destino().has("marca_inicial")).toBe(false);
    fireEvent.change(seletor, { target: { value: marca } });
    expect(Object.fromEntries(destino())).toEqual({
      modo: "nova", fonte: "biblioteca", organization_id: empresa.orgId, marca_inicial: marca,
    });
    expect(screen.queryByText(agendada.title)).toBeNull();
    fireEvent.keyDown(screen.getByRole("tab", { name: /Canceladas.*1/ }), { key: "Enter" });
    expect((await screen.findAllByText(baixada.title)).length).toBeGreaterThan(0);
    expect(screen.queryByText(livre.title)).toBeNull();
    expect(screen.queryByRole("button", { name: /Aprovar na grade|Agendar data|Publicar agora/i })).toBeNull();
    fireEvent.change(seletor, { target: { value: "none" } });
    expect(destino().has("marca_inicial")).toBe(false);
    expect((await screen.findAllByText(livre.title)).length).toBeGreaterThan(0);
    expect(screen.queryByText(baixada.title)).toBeNull();
    rerender(montar(outra));
    expect(screen.queryByText(livre.title)).toBeNull();
    expect(screen.queryByRole("combobox", { name: "Marca da postagem" })).toBeNull();
    await waitFor(() => expect(pedidos.some(p => p.url === rotaDasImagens && p.orgId === outra)).toBe(true));
    expect(destino().get("organization_id")).toBe(outra);
    expect(destino().has("marca_inicial")).toBe(false);
    expect(pedidos.every(p => p.metodo === "GET" && !p.url.includes("status=cancelled"))).toBe(true);
  });

  it("não carrega fotos sem acesso ao Marketing", async () => {
    const pedidos = simularFila((orgId) => ({ orgId, items: [agendada] }));
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={qc}>
        <AprovacaoVideosClient {...empresa} podeVerImagens={false} />
      </QueryClientProvider>,
    );
    await screen.findByDisplayValue("VID-RAF-PUB-001 — Antissabotagem 90s");
    fireEvent.click(screen.getByRole("button", { name: /Agendados/i, pressed: false }));
    await screen.findByTitle("VID-RAF-PUB-001 — Antissabotagem 90s");
    expect(pedidos.some((p) => p.url === rotaDasImagens)).toBe(false);
    expect(screen.queryByText(agendada.title)).toBeNull();
  });

  it("volta aos vídeos ao perder acesso às imagens na mesma empresa, mesmo com a foto em cache", async () => {
    const pedidos = simularFila((orgId) => ({ orgId, items: [agendada] }));
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } });
    const montar = (permitido: boolean) => (
      <QueryClientProvider client={qc}>
        <AprovacaoVideosClient {...empresa} podeVerImagens={permitido} />
      </QueryClientProvider>
    );
    const view = render(montar(true));
    const video = "VID-RAF-PUB-001 — Antissabotagem 90s";
    await screen.findByDisplayValue(video);
    fireEvent.click(screen.getByRole("button", { name: /Agendados/i, pressed: false }));
    await screen.findAllByText(agendada.title);
    const grupo = screen.getByRole("group", { name: "Tipo de mídia" });
    fireEvent.click(within(grupo).getByRole("button", { name: "Imagens" }));
    await screen.findByRole("img", { name: "Fachada da oficina" });
    expect(screen.queryByTitle(video)).toBeNull();
    expect(qc.getQueryData(["marketing-approval-images", empresa.userId, empresa.orgId]))
      .toMatchObject({ pages: [{ items: [agendada] }], pageParams: [0] });

    view.rerender(montar(false));
    expect(screen.queryByRole("group", { name: "Tipo de mídia" })).toBeNull();
    expect(screen.queryByText(agendada.title)).toBeNull();
    expect(screen.queryByAltText("Fachada da oficina")).toBeNull();
    expect(await screen.findByTitle(video)).toBeTruthy();
    expect(pedidos.filter((p) => p.url === rotaDasImagens)).toHaveLength(1);
    expect(pedidos.every((p) => p.metodo === "GET")).toBe(true);
  });

  it("isola a consulta por empresa e usuário e descarta fotos de uma resposta de outra empresa", async () => {
    const outra = { ...empresa, orgId: "2f69a9fb-1131-4402-a5a2-735712f2c7a4", orgName: "Gráfica Local" };
    let obsoleto = false;
    const pedidos = simularFila((orgId) => ({
      orgId: obsoleto ? empresa.orgId : orgId,
      items: orgId === empresa.orgId || obsoleto ? [agendada] : [],
    }));
    const consultas = () => pedidos.filter((p) => p.url === rotaDasImagens).map((p) => p.orgId);
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } });
    const montar = (props: typeof empresa) => (
      <QueryClientProvider client={qc}><AprovacaoVideosClient {...props} podeVerImagens /></QueryClientProvider>
    );
    const agendados = () => fireEvent.click(screen.getByRole("button", { name: /Agendados/i, pressed: false }));
    const view = render(montar(empresa));
    await screen.findByDisplayValue("VID-RAF-PUB-001 — Antissabotagem 90s");
    agendados();
    await screen.findAllByText(agendada.title);
    view.rerender(montar(outra));
    expect(screen.queryByText(agendada.title)).toBeNull();
    agendados();
    await waitFor(() => expect(consultas()).toEqual([empresa.orgId, outra.orgId]));
    await waitFor(() => expect(qc.isFetching()).toBe(0));
    expect(screen.queryByText(agendada.title)).toBeNull();
    obsoleto = true;
    view.rerender(montar({ ...outra, userId: "pessoa-b" }));
    agendados();
    await waitFor(() => expect(consultas()).toEqual([empresa.orgId, outra.orgId, outra.orgId]));
    await waitFor(() => expect(qc.isFetching()).toBe(0));
    expect(screen.queryByText(agendada.title)).toBeNull();
    expect(screen.queryByAltText("Fachada da oficina")).toBeNull();
    expect(pedidos.every((p) => p.metodo === "GET")).toBe(true);
  });

  it.each([
    ["published", "pt-BR", "Vídeo publicado."],
    ["publishing", "es", "Publicación en curso"],
  ] as const)("não altera vídeo %s, em %s", async (status, linguagem, texto) => {
    idioma.atual = linguagem;
    const baseFetch = global.fetch;
    global.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const res = await baseFetch(input, init);
      if (!String(input).startsWith("/api/v1/videos?")) return res;
      const conteudo = await res.json();
      conteudo.data.items[0].status = status;
      return Response.json(conteudo);
    });
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(<QueryClientProvider client={qc}><AprovacaoVideosClient {...empresa} /></QueryClientProvider>);
    expect(await screen.findByText(new RegExp(texto))).toBeTruthy();
    const salvar = screen.getByRole("button", { name: /salvar rascunho|guardar borrador/i });
    expect(salvar).toBeDisabled();
    fireEvent.click(salvar);
    expect(screen.getByDisplayValue("VID-RAF-PUB-001 — Antissabotagem 90s")).toBeDisabled();
    expect(vi.mocked(global.fetch).mock.calls.every(([, init]) => !init?.method || init.method === "GET")).toBe(true);
  });

  it.each([
    ["pt-BR", "Conferir arquivo no Drive", "Arquivo conferido"],
    ["es", "Verificar archivo en Drive", "Archivo verificado"],
  ] as const)("recupera a versão em %s sem aprovar, sem reservar horário e sem enviar", async (lingua, acao, aviso) => {
    idioma.atual = lingua;
    const original = global.fetch;
    const pedidos: Record<string, unknown>[] = [];
    global.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      if (init?.method === "POST") {
        expect(String(input)).toBe("/api/v1/videos/11111111-1111-4111-8111-111111111111/approve");
        pedidos.push(JSON.parse(String(init.body)));
        return Response.json({ data: {
          id: "11111111-1111-4111-8111-111111111111", organizationId: empresa.orgId, reviewed: true,
          status: "pending_approval", updatedAt: "2026-11-20T16:00:00.000Z",
        } });
      }
      const resposta = await original(input, init);
      if (!String(input).startsWith("/api/v1/videos?")) return resposta;
      const conteudo = await resposta.json();
      if (pedidos.length === 0) conteudo.data.items[0].drive_md5 = null;
      else conteudo.data.items[0].updated_at = "2026-11-20T16:00:00.000Z";
      return Response.json(conteudo);
    });
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(<QueryClientProvider client={qc}><AprovacaoVideosClient {...empresa} /></QueryClientProvider>);
    const botao = await screen.findByRole("button", { name: acao });
    expect(screen.getByRole("button", { name: /Aprovar na grade|Aprobar en la parrilla/i })).toBeDisabled();
    fireEvent.click(botao);
    await waitFor(() => expect(avisos.success).toHaveBeenCalledWith(expect.stringContaining(aviso)));
    expect(pedidos).toEqual([{ mode: "review_drive", expectedUpdatedAt: "2026-11-20T15:00:00.000Z" }]);
    expect(screen.queryByRole("button", { name: acao })).toBeNull();
    expect(avisos.error).not.toHaveBeenCalled();
  });

  it.each([
    ["pt-BR", /Confira os destinos e aprove novamente/, "Assumir e enviar pendentes agora"],
    ["es", /Revisa los destinos y vuelve a aprobarlo/, "Asumir y enviar los pendientes ahora"],
  ] as const)("mostra a reaprovação em %s sem assumir o envio ao abrir a fila", async (lingua, aviso, acao) => {
    idioma.atual = lingua;
    const original = global.fetch;
    global.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const resposta = await original(input, init);
      if (!String(input).startsWith("/api/v1/videos?")) return resposta;
      const conteudo = await resposta.json();
      Object.assign(conteudo.data.items[0], {
        status: "failed",
        last_error: "Não foi possível confirmar o acesso de quem aprovou o vídeo. Confira os destinos e aprove novamente para assumir o envio.",
      });
      return Response.json(conteudo);
    });
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(<QueryClientProvider client={qc}><AprovacaoVideosClient {...empresa} /></QueryClientProvider>);
    expect(await screen.findByText(aviso)).toBeTruthy();
    expect(screen.getByRole("button", { name: acao })).toBeEnabled();
    expect(vi.mocked(global.fetch).mock.calls.every(([, init]) => !init?.method || init.method === "GET")).toBe(true);
  });

  it.each([
    ["pt-BR", "recusa"], ["es", "recusa"], ["pt-BR", "pendente"], ["es", "pendente"],
    ["pt-BR", "em curso"], ["pt-BR", "definitiva"],
  ] as const)("distingue recusa local de entrega em andamento ou sem confirmação em %s (%s)", async (lingua, caso) => {
    idioma.atual = lingua;
    const original = global.fetch;
    const espanhol = lingua === "es";
    const revisar = "Confira a conexão e os destinos antes de aprovar o vídeo novamente.";
    const pendente = "Confirmação pendente. Confira a publicação antes de reenviar.";
    global.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const resposta = await original(input, init);
      if (!String(input).startsWith("/api/v1/videos?")) return resposta;
      const { data } = await resposta.json();
      const erro = caso === "definitiva" ? "Recusa confirmada" : revisar;
      Object.assign(data.items[0], {
        status: "failed", last_error: erro,
        jobs: [{
          id: "tentativa-a", platform: "instagram", account_id: "conta-a", content_type: "reel", attempts: 1,
          status: caso === "em curso" ? "submitted" : "failed",
          error_message: caso === "pendente" ? pendente : erro,
        }],
      });
      return Response.json({ data });
    }) as typeof fetch;
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(<QueryClientProvider client={qc}><AprovacaoVideosClient {...empresa} /></QueryClientProvider>);
    const caixa = await screen.findByRole("checkbox", { name: /Antissabotagem/ });
    const repetir = espanhol ? "Intentar de nuevo" : "Tentar novamente";
    const assumir = espanhol ? "Asumir y enviar los pendientes ahora" : "Assumir e enviar pendentes agora";
    if (caso === "definitiva") {
      expect(screen.getByRole("button", { name: repetir })).toBeEnabled();
      expect(caixa).toBeEnabled();
    } else {
      expect(caixa).toBeDisabled();
      expect(screen.queryByRole("button", { name: repetir })).toBeNull();
      if (caso === "recusa") {
        expect(screen.getByText(espanhol ? /Comprueba la conexión y los destinos/ : /Confira a conexão e os destinos/)).toBeVisible();
        expect(screen.getByRole("button", { name: assumir })).toBeEnabled();
      } else {
        expect(screen.queryByRole("button", { name: assumir })).toBeNull();
        expect(screen.getByRole("button", { name: espanhol ? "Publicar ahora" : "Publicar agora" })).toBeDisabled();
        expect(screen.getByRole("button", { name: espanhol ? "Aprobar en la parrilla" : "Aprovar na grade" })).toBeDisabled();
      }
    }
    expect(vi.mocked(global.fetch).mock.calls.every(([, init]) => !init?.method || init.method === "GET")).toBe(true);
  });

  it("renderiza a fila de videos e o player de revisao sem erro de runtime", async () => {
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={qc}>
        <AprovacaoVideosClient {...empresa} />
      </QueryClientProvider>,
    );

    expect(await screen.findByDisplayValue("VID-RAF-PUB-001 — Antissabotagem 90s")).toBeTruthy();
    expect(screen.getByTitle("VID-RAF-PUB-001 — Antissabotagem 90s").tagName).toBe("IFRAME");
    expect(screen.getByText("Aprovar na grade")).toBeTruthy();
  });

  it.each(["normal", "erro", "outra-empresa", "revogado", "conflito", "repetida"])(
    "mantém a seleção de Agendados somente com acesso válido ao carregar mais vídeos (%s)", async (modo) => {
      const base = global.fetch;
      const consultas: URLSearchParams[] = [];
      let tentativas = 0;
      global.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const res = await base(input, init);
        const url = String(input);
        if (!url.startsWith("/api/v1/videos?")) return res;
        expect(new Headers(init?.headers).get("X-Org-Da-Aba")).toBe(empresa.orgId);
        const parametros = new URLSearchParams(url.split("?")[1]);
        if (parametros.get("status") !== "scheduled") return res;
        consultas.push(parametros);
        const offset = Number(parametros.get("offset"));
        const { data } = await res.json();
        const primeiro = { ...data.items[0], title: "Agendamento próximo", status: "scheduled" };
        data.countsByStatus.scheduled = 1000;
        data.filteredCountsByStatus = { scheduled: 2 };
        data.items = [primeiro];
        data.pagination = { orgId: empresa.orgId, offset, total: 2, nextOffset: offset === 0 ? 1 : null };
        if (offset === 0) return Response.json({ data });
        tentativas++;
        if (tentativas === 1 && modo === "erro") return Response.json({}, { status: 500 });
        if (tentativas === 1 && modo === "revogado") return new Response(null, { status: 403 });
        if (tentativas === 1 && modo === "conflito") {
          return Response.json({ error: { code: "state_conflict" } }, { status: 409 });
        }
        const segundo = {
          ...primeiro, title: "Agendamento mais antigo", id: "22222222-2222-4222-8222-222222222222",
        };
        if (tentativas === 1 && modo === "outra-empresa") segundo.organization_id = "outra";
        if (tentativas === 1 && modo === "repetida") segundo.id = primeiro.id;
        return Response.json({ data: { items: [segundo], pagination: data.pagination } });
      }) as typeof fetch;
      const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
      render(<QueryClientProvider client={qc}><AprovacaoVideosClient {...empresa} /></QueryClientProvider>);
      await screen.findByDisplayValue("VID-RAF-PUB-001 — Antissabotagem 90s");
      fireEvent.click(within(screen.getByRole("group", { name: "Personagens" })).getByRole("button", { name: /Rafael/ }));
      await screen.findByDisplayValue("VID-RAF-PUB-001 — Antissabotagem 90s");
      fireEvent.change(screen.getByRole("searchbox"), { target: { value: "Agenda" } });
      await screen.findByDisplayValue("VID-RAF-PUB-001 — Antissabotagem 90s");
      fireEvent.click(screen.getByRole("button", { name: /Agendados/i, pressed: false }));
      const campo = await screen.findByDisplayValue("Agendamento próximo");
      fireEvent.change(campo, { target: { value: "Edição ainda local" } });
      const escolha = screen.getByRole("checkbox", { name: "Agendamento próximo" });
      fireEvent.click(escolha);
      expect(screen.getByRole("button", { name: "Aprovar 1 selecionado na grade" })).toBeDisabled();
      fireEvent.click(screen.getByRole("button", { name: "Carregar mais vídeos" }));
      if (["outra-empresa", "revogado", "conflito"].includes(modo)) {
        await screen.findByText("Não foi possível carregar a fila de vídeos.");
        expect(screen.queryByDisplayValue("Edição ainda local")).toBeNull();
        expect(screen.queryByRole("checkbox", { name: "Agendamento próximo" })).toBeNull();
        expect(screen.queryByText("Agendamento mais antigo")).toBeNull();
        expect(screen.queryByRole("button", { name: "Aprovar 1 selecionado na grade" })).toBeNull();
        fireEvent.click(screen.getByRole("button", { name: "Atualizar fila" }));
        const recuperado = await screen.findByRole("checkbox", { name: "Agendamento próximo" });
        expect(recuperado).toHaveAttribute("aria-checked", "false");
        expect(screen.queryByDisplayValue("Edição ainda local")).toBeNull();
        expect(consultas.map((q) => q.get("offset"))).toEqual(["0", "1", "0"]);
        expect(vi.mocked(global.fetch).mock.calls.every(([, init]) => !init?.method || init.method === "GET")).toBe(true);
        return;
      }
      if (modo !== "normal") {
        await screen.findByText(/Não foi possível carregar a próxima página de vídeos/);
        expect(screen.queryByText("Agendamento mais antigo")).toBeNull();
        expect(escolha).toHaveAttribute("aria-checked", "true");
        if (modo === "repetida") {
          expect(screen.getAllByRole("checkbox", { name: "Agendamento próximo" })).toHaveLength(1);
          return;
        }
        fireEvent.click(screen.getByRole("button", { name: "Carregar mais vídeos" }));
      }
      await screen.findByRole("checkbox", { name: "Agendamento mais antigo" });
      expect(screen.getByDisplayValue("Edição ainda local")).toBe(campo);
      expect(escolha).toHaveAttribute("aria-checked", "true");
      expect(screen.getByRole("tab", { name: /Agendados.*2/ })).toBeTruthy();
      expect(screen.queryByRole("button", { name: "Carregar mais vídeos" })).toBeNull();
      expect(consultas[0]?.get("offset")).toBe("0");
      expect(consultas[1]?.get("offset")).toBe("1");
      expect(consultas[1]?.get("continuacao")).toBe("1");
      expect(consultas.every((q) => q.get("character") === "Rafael" && q.get("q") === "Agenda")).toBe(true);
      expect(vi.mocked(global.fetch).mock.calls.every(([, init]) => !init?.method || init.method === "GET")).toBe(true);
    },
  );

  it("uma alteração externa da versão exige remarcar o vídeo antes da aprovação em lote", async () => {
    const base = global.fetch;
    let alterado = false;
    global.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const resposta = await base(input, init);
      if (!String(input).startsWith("/api/v1/videos?") || !alterado) return resposta;
      const { data } = await resposta.json();
      Object.assign(data.items[0], { updated_at: "2027-01-05T13:15:00Z", title: "Novo título da equipe" });
      return Response.json({ data });
    }) as typeof fetch;
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(<QueryClientProvider client={qc}><AprovacaoVideosClient {...empresa} /></QueryClientProvider>);
    fireEvent.click(await screen.findByRole("checkbox", { name: /Antissabotagem/ }));
    expect(screen.getByRole("button", { name: "Aprovar 1 selecionado na grade" })).toBeEnabled();
    alterado = true;
    fireEvent.click(screen.getByRole("button", { name: "Atualizar fila" }));
    const caixa = await screen.findByRole("checkbox", { name: "Novo título da equipe" });
    expect(caixa).toHaveAttribute("aria-checked", "false");
    expect(screen.queryByRole("button", { name: "Aprovar 1 selecionado na grade" })).toBeNull();
    fireEvent.click(caixa);
    expect(screen.getByRole("button", { name: "Aprovar 1 selecionado na grade" })).toBeEnabled();
    expect(vi.mocked(global.fetch).mock.calls.every(([, init]) => !init?.method || init.method === "GET")).toBe(true);
  });

  it("mantém aprovados e em publicação juntos em Outros estados sem trazer agendados", async () => {
    const base = global.fetch;
    global.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const res = await base(input, init);
      if (!String(input).startsWith("/api/v1/videos?")) return res;
      const { data } = await res.json();
      const params = new URLSearchParams(String(input).split("?")[1]);
      data.countsByStatus.approved = 1;
      data.countsByStatus.publishing = 1;
      if (params.get("status") === "approved,publishing") {
        data.items = [
          { ...data.items[0], title: "Aprovado local", status: "approved" },
          { ...data.items[0], title: "Em andamento", status: "publishing", id: "22222222-2222-4222-8222-222222222222" },
        ];
      }
      return Response.json({ data });
    }) as typeof fetch;
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(<QueryClientProvider client={qc}><AprovacaoVideosClient {...empresa} /></QueryClientProvider>);
    fireEvent.keyDown(await screen.findByRole("tab", { name: /Outros estados.*2/ }), { key: "Enter" });
    expect(await screen.findByRole("checkbox", { name: "Aprovado local" })).toBeTruthy();
    expect(screen.getByRole("checkbox", { name: "Em andamento" })).toBeTruthy();
    expect(screen.queryByRole("checkbox", { name: /Antissabotagem/ })).toBeNull();
  });

  it("mostra a empresa ativa e o escopo do filtro, em português e espanhol", async () => {
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const view = render(
      <QueryClientProvider client={qc}><AprovacaoVideosClient {...empresa} /></QueryClientProvider>,
    );
    await screen.findByDisplayValue("VID-RAF-PUB-001 — Antissabotagem 90s");
    expect(screen.getByText("Empresa ativa")).toBeTruthy();
    expect(screen.getByText(empresa.orgName)).toBeTruthy();
    expect(screen.getByText(/troque de empresa no menu superior/i)).toBeTruthy();
    expect(screen.getByRole("group", { name: "Personagens" })).toBeTruthy();

    idioma.atual = "es";
    view.rerender(
      <QueryClientProvider client={qc}>
        <AprovacaoVideosClient {...empresa} podeAlternar={false} />
      </QueryClientProvider>,
    );
    expect(screen.getByText("Empresa activa")).toBeTruthy();
    expect(screen.getByRole("group", { name: "Personajes" })).toBeTruthy();
    expect(screen.getByText(/La cola y la carpeta de Drive/)).toBeTruthy();
    expect(screen.queryByText(/cambia de empresa/i)).toBeNull();
  });

  it("não traz seleção, configuração ou regras da empresa ou pessoa anterior", async () => {
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } });
    const montar = (props: typeof empresa) => (
      <QueryClientProvider client={qc}><AprovacaoVideosClient {...props} /></QueryClientProvider>
    );
    const view = render(montar(empresa));
    const titulo = "VID-RAF-PUB-001 — Antissabotagem 90s";
    await screen.findByDisplayValue(titulo);
    fireEvent.click(screen.getByRole("button", { name: "Comentou → Direct" }));
    await waitFor(() => expect(qc.getQueryData(["video-comment-rules", empresa.userId, empresa.orgId])).toBeTruthy());
    const outra = { ...empresa, orgId: "2f69a9fb-1131-4402-a5a2-735712f2c7a4", orgName: "Gráfica Local" };
    const cabecalhos: string[] = [];
    global.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      cabecalhos.push(new Headers(init?.headers).get("X-Org-Da-Aba") ?? "");
      const url = String(input);
      if (url.includes("/comment-rules")) return Response.json({ data: { rules: [] } });
      if (url.includes("/config")) return Response.json({ data: { source: null, socialAccounts: [] } });
      return Response.json({ data: { items: [], countsByStatus: {}, countsByCharacter: {}, socialAccounts: [] } });
    }) as typeof fetch;
    view.rerender(montar(outra));
    expect(screen.queryByDisplayValue(titulo)).toBeNull();
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.getByText(outra.orgName)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Comentou → Direct" }));
    await waitFor(() => expect(qc.getQueryData(["video-comment-rules", outra.userId, outra.orgId])).toEqual({ rules: [] }));
    const novo = { ...outra, userId: "pessoa-b" };
    view.rerender(montar(novo));
    await waitFor(() => expect(qc.getQueryData(["video-approval-config", novo.userId, novo.orgId])).toBeTruthy());
    for (const atual of [outra, novo]) {
      expect(qc.getQueryData(["video-approval-list", atual.userId, atual.orgId, "pending_approval", "all", ""])).toMatchObject({ pages: [{ items: [] }], pageParams: [0] });
    }
    expect(cabecalhos.length).toBeGreaterThanOrEqual(5);
    expect(cabecalhos.every((id) => id === outra.orgId)).toBe(true);
    expect(screen.queryByDisplayValue(titulo)).toBeNull();
  });

  it("confirma a data no fuso da grade mesmo com o computador em outro fuso", async () => {
    const origem = global.fetch;
    const envios: unknown[] = [];
    const empresasDoEnvio: Array<string | null> = [];
    const gravacoes: string[] = [];
    global.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      if (init?.method) gravacoes.push(init.method);
      if (String(input).endsWith("/approve")) {
        empresasDoEnvio.push(new Headers(init?.headers).get("X-Org-Da-Aba"));
        envios.push(JSON.parse(String(init?.body)));
        return Response.json({ data: {} });
      }
      const resposta = await origem(input, init);
      const json = await resposta.json();
      json.data.source.timezone = "Asia/Kathmandu";
      json.data.source.defaultTargets = [{ platform: "instagram", accountId: "acc1", contentType: "reel" }];
      json.data.socialAccounts = [{ accountId: "acc1", platform: "instagram", username: "exemplo", displayName: "Exemplo" }];
      return Response.json(json);
    }) as typeof fetch;
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(<QueryClientProvider client={qc}><AprovacaoVideosClient {...empresa} /></QueryClientProvider>);
    fireEvent.change(await screen.findByDisplayValue("VID-RAF-PUB-001 — Antissabotagem 90s"), {
      target: { value: "Alteração junto com a aprovação" },
    });
    fireEvent.click(await screen.findByText("Agendar data"));
    const campo = screen.getByLabelText(/Agendar data.*Kat(h)?mandu/i);
    fireEvent.change(campo, { target: { value: "2030-01-01T01:15" } });
    fireEvent.click(screen.getByText("Confirmar agendamento"));
    await waitFor(() => expect(envios).toEqual([expect.objectContaining({
      mode: "manual_schedule", scheduledFor: "2029-12-31T19:30:00.000Z",
      title: "Alteração junto com a aprovação", expectedUpdatedAt: "2026-11-20T15:00:00.000Z",
    })]));
    expect(empresasDoEnvio).toEqual([empresa.orgId]);
    expect(gravacoes).toEqual(["POST"]);
    // Um 200 sem o item e a data gravada não é uma confirmação de agendamento.
    await waitFor(() => expect(avisos.error).toHaveBeenCalledWith(expect.stringMatching(/não foi confirmada/)));
    expect(avisos.success).not.toHaveBeenCalled();
  });

  it("exibe banner de sucesso para ?ok=drive_conectado e limpa todos os parametros OAuth ao dispensar", async () => {
    searchParamsState.current = new URLSearchParams(
      "ok=drive_conectado&drive_ok=1&erro=&drive_erro=&filtro=rafael",
    );
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={qc}>
        <AprovacaoVideosClient {...empresa} />
      </QueryClientProvider>,
    );

    const statusBanner = await screen.findByRole("status");
    expect(statusBanner.textContent).toContain("Google Drive conectado com sucesso!");

    fireEvent.click(screen.getByRole("button", { name: "Dispensar" }));
    expect(replaceMock).toHaveBeenCalledWith("/app/aprovacao-videos?filtro=rafael", {
      scroll: false,
    });
    expect(screen.queryByRole("status")).toBeNull();
  });

  it("aceita ?drive_ok=1 legado e limpa URL ao dispensar", async () => {
    searchParamsState.current = new URLSearchParams("drive_ok=1");
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={qc}>
        <AprovacaoVideosClient {...empresa} />
      </QueryClientProvider>,
    );

    expect(await screen.findByRole("status")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Dispensar" }));
    expect(replaceMock).toHaveBeenCalledWith("/app/aprovacao-videos", { scroll: false });
  });

  it("exibe mensagem clara em PT-BR para ?erro=<codigo> do callback sem vazar codigo cru e limpa URL ao dispensar", async () => {
    searchParamsState.current = new URLSearchParams("erro=sem_token_de_renovacao");
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={qc}>
        <AprovacaoVideosClient {...empresa} />
      </QueryClientProvider>,
    );

    const alertBanner = await screen.findByRole("alert");
    expect(alertBanner.textContent).toContain("Não foi possível conectar o Google Drive:");
    expect(alertBanner.textContent).toContain("token de renovação");
    expect(alertBanner.textContent).not.toContain("sem_token_de_renovacao");

    fireEvent.click(screen.getByRole("button", { name: "Dispensar" }));
    expect(replaceMock).toHaveBeenCalledWith("/app/aprovacao-videos", { scroll: false });
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("aceita ?drive_erro=<codigo> legado com mensagem traduzida em PT-BR", async () => {
    searchParamsState.current = new URLSearchParams("drive_erro=troca_de_codigo_falhou");
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={qc}>
        <AprovacaoVideosClient {...empresa} />
      </QueryClientProvider>,
    );

    const alertBanner = await screen.findByRole("alert");
    expect(alertBanner.textContent).toContain("troca do código de autorização");
    expect(alertBanner.textContent).not.toContain("troca_de_codigo_falhou");
  });

  it("mapeia todos os 9 codigos reais de drive/connect e drive/callback em PT-BR e ES", () => {
    const codigosDasRotas = [
      "google_nao_configurado",
      "segredo_indisponivel",
      "conexao_cancelada",
      "retorno_nao_verificavel",
      "retorno_incompleto",
      "troca_de_codigo_falhou",
      "sem_token_de_renovacao",
      "cifra_indisponivel",
      "nao_consegui_guardar",
    ];

    for (const codigo of codigosDasRotas) {
      expect(DRIVE_OAUTH_KNOWN_ERROR_CODES).toContain(codigo);
      const pt = formatDriveOAuthError(codigo, false);
      const es = formatDriveOAuthError(codigo, true);
      expect(pt.length).toBeGreaterThan(15);
      expect(es.length).toBeGreaterThan(15);
      expect(pt).not.toContain(codigo);
      expect(es).not.toContain(codigo);
    }

    expect(formatDriveOAuthError("codigo_desconhecido_xyz", false)).not.toContain(
      "codigo_desconhecido_xyz",
    );
    expect(resolveDriveOAuthParams(new URLSearchParams("ok=drive_conectado"))).toEqual({
      driveOk: true,
      driveErrorCode: null,
    });
    expect(resolveDriveOAuthParams(new URLSearchParams("drive_ok=1"))).toEqual({
      driveOk: true,
      driveErrorCode: null,
    });
    expect(resolveDriveOAuthParams(new URLSearchParams("erro=conexao_cancelada"))).toEqual({
      driveOk: false,
      driveErrorCode: "conexao_cancelada",
    });
    expect(resolveDriveOAuthParams(new URLSearchParams("drive_erro=cifra_indisponivel"))).toEqual({
      driveOk: false,
      driveErrorCode: "cifra_indisponivel",
    });
    expect(
      buildUrlWithoutDriveOAuthParams(
        "/app/aprovacao-videos",
        new URLSearchParams("ok=drive_conectado&erro=x&drive_ok=1&drive_erro=y"),
      ),
    ).toBe("/app/aprovacao-videos");
  });

  it("remove accountIds desconectados de defaultTargets e characterTargets ao salvar configuracoes", async () => {
    const putPayloads: Array<{ defaultTargets?: unknown[]; characterTargets?: Record<string, unknown[]> }> = [];
    const sourceComContasAntigas = {
      id: "22222222-2222-4222-8222-222222222222",
      status: "connected",
      accountEmail: "eliving.oficial@gmail.com",
      rootFolderId: "1yAKjrk6A2ObADIwLTTz7M8zawRcuym7q",
      rootFolderName: "eLiving_Escala_200_Prontos",
      dailyLimit: 4,
      timezone: "America/Sao_Paulo",
      publishSlots: ["09:00", "11:30", "14:00", "16:30"],
      interleaveCharacters: true,
      defaultTargets: [
        { platform: "instagram", accountId: "acc_desconectada", contentType: "reel" },
        { platform: "instagram", accountId: "acc_conectada", contentType: "reel" },
      ],
      characterTargets: {
        Rafael: [
          { platform: "tiktok", accountId: "acc_desconectada_tt", contentType: "video" },
          { platform: "instagram", accountId: "acc_conectada", contentType: "story" },
        ],
        Alex: [{ platform: "instagram", accountId: "acc_desconectada", contentType: "reel" }],
      },
      defaultTiktokOptions: {
        privacyLevel: "PUBLIC_TO_EVERYONE",
        allowComment: true,
        allowDuet: true,
        allowStitch: true,
        videoMadeWithAi: false,
      },
      lastSyncAt: "2026-11-20T15:00:00.000Z",
      lastSyncError: null,
    };

    const contasConectadasAtuais = [
      {
        accountId: "acc_conectada",
        platform: "instagram",
        username: "marca.oficial",
        displayName: "Marca Oficial",
      },
    ];

    global.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.startsWith("/api/v1/videos/config") && init?.method === "PUT") {
        putPayloads.push(JSON.parse(String(init.body)));
        return new Response(
          JSON.stringify({ data: { source: sourceComContasAntigas } }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      if (url.startsWith("/api/v1/videos/config")) {
        return new Response(
          JSON.stringify({
            data: {
              googleOAuthConfigured: true,
              callbackPath: "/api/v1/videos/drive/callback",
              source: sourceComContasAntigas,
              socialAccounts: contasConectadasAtuais,
            },
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      return new Response(
        JSON.stringify({
          data: {
            items: [],
            countsByStatus: {
              pending_approval: 0,
              approved: 0,
              scheduled: 0,
              publishing: 0,
              published: 0,
              rejected: 0,
              failed: 0,
            },
            countsByCharacter: { Rafael: 2, Alex: 1 },
            source: sourceComContasAntigas,
            socialAccounts: contasConectadasAtuais,
          },
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    }) as typeof fetch;

    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={qc}>
        <AprovacaoVideosClient {...empresa} />
      </QueryClientProvider>,
    );

    const openBtn = await screen.findByRole("button", {
      name: /Configurar Drive & Grade/i,
    });
    fireEvent.click(openBtn);

    const saveBtn = await screen.findByRole("button", { name: "Salvar configurações" });
    fireEvent.click(saveBtn);

    await vi.waitFor(() => {
      expect(putPayloads).toHaveLength(1);
    });

    expect(putPayloads[0]?.defaultTargets).toEqual([
      expect.objectContaining({ accountId: "acc_conectada", platform: "instagram" }),
    ]);
    expect(putPayloads[0]?.characterTargets).toEqual({
      Rafael: [expect.objectContaining({ accountId: "acc_conectada", platform: "instagram" })],
    });
  });
});
