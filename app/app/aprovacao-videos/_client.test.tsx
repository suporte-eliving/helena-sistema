import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { replaceMock, searchParamsState } = vi.hoisted(() => ({
  replaceMock: vi.fn(),
  searchParamsState: { current: new URLSearchParams() },
}));

vi.mock("next/navigation", () => ({
  useRouter: () => ({ replace: replaceMock, push: vi.fn(), prefetch: vi.fn() }),
  useSearchParams: () => searchParamsState.current,
}));

vi.mock("@/lib/i18n/IdiomaProvider", () => ({
  useIdioma: () => "pt-BR",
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

describe("AprovacaoVideosClient", () => {
  const originalFetch = global.fetch;

  beforeEach(() => {
    replaceMock.mockReset();
    searchParamsState.current = new URLSearchParams();

    const sampleVideo = {
      id: "11111111-1111-4111-8111-111111111111",
      organization_id: "685b4119-eb44-4f2c-b901-41845cd845cf",
      source_id: "22222222-2222-4222-8222-222222222222",
      drive_file_id: "1RZumzHYOVwZlvv18kmwmuYc59HZqRkvX",
      drive_file_name: "VID-RAF-PUB-001_v01.mp4",
      drive_md5: null,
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

  it("renderiza a fila de videos e o player de revisao sem erro de runtime", async () => {
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={qc}>
        <AprovacaoVideosClient />
      </QueryClientProvider>,
    );

    expect(await screen.findByDisplayValue("VID-RAF-PUB-001 — Antissabotagem 90s")).toBeTruthy();
    expect(screen.getByTitle("VID-RAF-PUB-001 — Antissabotagem 90s").tagName).toBe("IFRAME");
    expect(screen.getByText("Aprovar na grade")).toBeTruthy();
  });

  it("confirma a data no fuso da grade mesmo com o computador em outro fuso", async () => {
    const origem = global.fetch;
    const envios: unknown[] = [];
    global.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      if (String(input).endsWith("/approve")) {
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
    render(<QueryClientProvider client={qc}><AprovacaoVideosClient /></QueryClientProvider>);
    fireEvent.click(await screen.findByText("Agendar data"));
    const campo = screen.getByLabelText(/Agendar data.*Kat(h)?mandu/i);
    fireEvent.change(campo, { target: { value: "2030-01-01T01:15" } });
    fireEvent.click(screen.getByText("Confirmar agendamento"));
    await waitFor(() => expect(envios).toEqual([expect.objectContaining({
      mode: "manual_schedule", scheduledFor: "2029-12-31T19:30:00.000Z",
    })]));
  });

  it("exibe banner de sucesso para ?ok=drive_conectado e limpa todos os parametros OAuth ao dispensar", async () => {
    searchParamsState.current = new URLSearchParams(
      "ok=drive_conectado&drive_ok=1&erro=&drive_erro=&filtro=rafael",
    );
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={qc}>
        <AprovacaoVideosClient />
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
        <AprovacaoVideosClient />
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
        <AprovacaoVideosClient />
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
        <AprovacaoVideosClient />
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
        <AprovacaoVideosClient />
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
