// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({
  contexto: vi.fn(), biblioteca: vi.fn(), assinar: vi.fn(), registrar: vi.fn(), envio: vi.fn(), atualizar: vi.fn(),
}));
vi.mock("@/app/app/marketing/_lib/context", () => ({ loadMarketingWorkspaceContext: m.contexto }));
vi.mock("@/app/app/marketing/_lib/queries", () => ({ loadMediaLibraryData: m.biblioteca }));
vi.mock("@/lib/marketing/drive", () => ({ listMarketingDriveWorkspace: async () => ({ settings: null }) }));
vi.mock("@/lib/branding/saida", () => ({ marcaDaSaida: async () => ({ nome: "Empresa ativa", accent: "#123456" }) }));
vi.mock("@/lib/estudio/assinatura-proxy", () => ({
  cabecalhosAssinadosDoEstudio: () => ({}), urlInternaDoEstudio: () => "https://estudio.invalid",
}));
vi.mock("@/components/marketing/MarketingDriveLibrary", () => ({ MarketingDriveLibrary: () => null }));
vi.mock("@/app/app/marketing/actions", () => ({
  createSignedMediaUploadAction: m.assinar, registerMediaAssetAction: m.registrar,
}));
vi.mock("@/hooks/i18n/useT", () => ({ useT: () => (texto: string) => texto }));
vi.mock("@/hooks/i18n/useLocaleDeData", () => ({ useTagDeIdioma: () => "pt-BR" }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: m.atualizar }) }));

import Biblioteca from "./(editorial)/midias/page";

const org = "693bea27-3924-4987-8bcd-6434c6187a33";
const outra = "8b61cbf3-af4d-4dda-97ce-6efba70d05a4";
const marca = "1e2ee004-a30c-4445-a577-1a82e3518499";
const externa = "76761f10-0c00-49bf-9201-9a9ee76a2d0d";

async function abrir(id: string, selecionada: string | null, consolidado = false) {
  m.contexto.mockResolvedValueOnce({
    ctx: {
      activeOrg: { id, timezone: "America/Sao_Paulo" },
      selectedBrandId: selecionada,
      brands: [
        { id: marca, name: "Marca local", organization_id: id },
        ...(consolidado ? [{ id: externa, name: "Marca externa", organization_id: outra }] : []),
      ],
      consolidatedMode: consolidado, estudioEnabled: consolidado, canManageConnections: false,
    },
    db: {}, effectiveOrgIds: consolidado ? [id, outra] : [id],
  });
  return Biblioteca({ searchParams: Promise.resolve({}) });
}

async function escolherFoto(abrirAba = true) {
  if (abrirAba) fireEvent.click(screen.getByText("Enviar primeiro arquivo"));
  const input = document.querySelector('input[type="file"]');
  if (!input) throw new Error("O seletor de arquivos não abriu.");
  const file = new File(["amostra"], "foto.png", { type: "image/png" });
  fireEvent.change(input, { target: { files: [file] } });
  await waitFor(() => expect(screen.getByRole("button", { name: "Enviar e catalogar" })).toBeEnabled());
}

beforeEach(() => {
  vi.clearAllMocks();
  m.biblioteca.mockResolvedValue({ assets: [] });
  vi.stubGlobal("fetch", m.envio);
  vi.stubGlobal("URL", Object.assign(class extends URL {}, {
    createObjectURL: () => "blob:local", revokeObjectURL: vi.fn(),
  }));
  vi.stubGlobal("Image", class {
    naturalWidth = 640;
    naturalHeight = 480;
    onload?: () => void;
    set src(_url: string) { this.onload?.(); }
  });
  m.assinar.mockResolvedValue({
    ok: true,
    data: { signedUploadUrl: "https://storage.invalid/upload", storagePath: org + "/arquivo.png", bucket: "whatsapp-media" },
  });
  m.envio.mockResolvedValue({ ok: true });
  m.registrar.mockResolvedValue({ ok: false, error: "A empresa da sessão mudou." });
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const link = "https://imagem.invalid/historia.png?edicao=2";
async function abrirUrl() {
  render(await abrir(org, marca));
  fireEvent.click(screen.getByRole("button", { name: "Cadastrar URL HTTPS" }));
  fireEvent.change(screen.getByLabelText("URL HTTPS pública"), { target: { value: link } });
  fireEvent.change(screen.getByLabelText("Título do ativo"), { target: { value: "Imagem de teste" } });
}
function preencher(largura: string, altura: string) {
  fireEvent.change(screen.getByLabelText("Largura em pixels"), { target: { value: largura } });
  fireEvent.change(screen.getByLabelText("Altura em pixels"), { target: { value: altura } });
}
function registrarUrl() {
  fireEvent.click(screen.getByRole("button", { name: "Registrar URL na biblioteca" }));
}

describe("Dimensões de uma foto por URL", () => {
  it("solicita o formato de um endereço sem extensão e preserva o formato confirmado", async () => {
    await abrirUrl();
    const url = "https://imagem.invalid/arquivo?nome=referencia.jpg";
    fireEvent.change(screen.getByLabelText("URL HTTPS pública"), { target: { value: url } });
    registrarUrl();
    expect(screen.getByText("Selecione o formato da imagem para continuar.")).toBeInTheDocument();
    expect(m.registrar).not.toHaveBeenCalled();
    fireEvent.change(screen.getByLabelText("Formato da imagem"), { target: { value: "image/png" } });
    registrarUrl();
    expect(await screen.findByText("A empresa da sessão mudou.")).toBeInTheDocument();
    expect(m.registrar.mock.calls[0]?.[0]).toMatchObject({ publicUrl: url, mimeType: "image/png" });
    expect(m.envio).not.toHaveBeenCalled();
  });

  it("envia o par declarado e o escopo atual sem baixar a imagem", async () => {
    await abrirUrl();
    expect(screen.getByText(/Para o Story do Instagram, informe medidas na proporção 9:16/)).toBeVisible();
    preencher("1080", "1920");
    m.registrar.mockResolvedValueOnce({ ok: true, data: { assetId: "ensaio", previewUrl: link } });
    registrarUrl();
    await waitFor(() => expect(m.atualizar).toHaveBeenCalledOnce());
    expect(m.registrar).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      orgIdDaAba: org, brandId: marca, publicUrl: link, mimeType: "image/png", width: 1080, height: 1920,
    }));
    expect(m.assinar).not.toHaveBeenCalled();
    expect(m.envio).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Cadastrar URL HTTPS" }));
    expect(screen.getByLabelText("Largura em pixels")).toHaveValue("");
    expect(screen.getByLabelText("Altura em pixels")).toHaveValue("");
  });

  it.each([["1080", ""], ["", "1920"], ["0", "1"], ["1", "-2"], ["9.5", "16"], ["1e3", "16"], ["1", "32769"]])(
    "não registra medidas incompletas ou inválidas %s × %s", async (w, h) => {
      await abrirUrl();
      preencher(w, h);
      registrarUrl();
      expect(screen.getByText(/Informe a largura e a altura em pixels/)).toBeInTheDocument();
      expect(m.registrar).not.toHaveBeenCalled();
      expect(m.envio).not.toHaveBeenCalled();
    },
  );

  it("aceita o limite superior e permite uma foto quadrada para o Feed", async () => {
    await abrirUrl();
    preencher("32768", "32768");
    registrarUrl();
    expect(await screen.findByText("A empresa da sessão mudou.")).toBeInTheDocument();
    expect(m.registrar.mock.calls[0]?.[0]).toMatchObject({ width: 32768, height: 32768 });
    expect(m.envio).not.toHaveBeenCalled();
  });

  it("retira as medidas do link anterior sem exigir nenhuma para o Feed", async () => {
    await abrirUrl();
    preencher("1080", "1920");
    fireEvent.change(screen.getByLabelText("URL HTTPS pública"), { target: { value: "https://imagem.invalid/feed.jpg" } });
    registrarUrl();
    expect(await screen.findByText("A empresa da sessão mudou.")).toBeInTheDocument();
    expect(m.registrar.mock.calls[0]?.[0]).not.toHaveProperty("width");
    expect(m.registrar.mock.calls[0]?.[0]).not.toHaveProperty("height");
    expect(m.envio).not.toHaveBeenCalled();
  });

  it.each(["video", "document"])("preserva %s sem exigir ou reutilizar medidas de foto", async (tipo) => {
    await abrirUrl();
    preencher("81", "");
    fireEvent.change(screen.getByLabelText("Tipo de mídia"), { target: { value: tipo } });
    expect(screen.queryByLabelText("Largura em pixels")).toBeNull();
    registrarUrl();
    expect(await screen.findByText("A empresa da sessão mudou.")).toBeInTheDocument();
    expect(m.registrar.mock.calls[0]?.[0]).toMatchObject({ mediaType: tipo });
    expect(m.registrar.mock.calls[0]?.[0]).not.toHaveProperty("width");
    expect(m.registrar.mock.calls[0]?.[0]).not.toHaveProperty("height");
    expect(m.envio).not.toHaveBeenCalled();
  });
});

describe("Empresa da aba da biblioteca", () => {
  it.each([null, marca])("mantém empresa e marca %s nos dois pedidos e mostra a recusa", async (brandId) => {
    render(await abrir(org, brandId));
    await escolherFoto();
    fireEvent.click(screen.getByRole("button", { name: "Enviar e catalogar" }));
    expect(await screen.findByText("A empresa da sessão mudou.")).toBeInTheDocument();
    expect(m.assinar).toHaveBeenCalledWith(expect.objectContaining({ orgIdDaAba: org, brandId }));
    expect(m.registrar).toHaveBeenCalledWith(expect.objectContaining({ orgIdDaAba: org, brandId }));
    expect(m.envio).toHaveBeenCalledOnce();
    expect(m.atualizar).not.toHaveBeenCalled();
  });
  it.each([
    { filtro: externa, esperada: "" },
    { filtro: marca, esperada: marca },
  ])("mantém a leitura consolidada e só cadastra na empresa ativa com filtro $filtro", async ({ filtro, esperada }) => {
    m.envio.mockResolvedValueOnce({ ok: true, json: async () => ({ assets: [] }) });
    render(await abrir(org, filtro, true));
    expect(m.biblioteca).toHaveBeenCalledWith(
      expect.anything(), expect.objectContaining({ selectedBrandId: filtro }), [org, outra],
    );
    for (const [aba, id] of [
      ["Cadastrar URL HTTPS", "ext-brand"],
      [/^Exportações do Estúdio\s*0$/u, "estudio-link-brand"],
      ["Upload seguro", "upload-brand"],
    ] as const) {
      fireEvent.click(screen.getByRole("button", { name: aba }));
      const campo = document.getElementById(id);
      if (!(campo instanceof HTMLSelectElement)) throw new Error("Seletor ausente " + id);
      expect(Array.from(campo.options, (item) => item.value)).toEqual(["", marca]);
      expect(campo.value).toBe(esperada);
    }
    await escolherFoto(false);
    fireEvent.click(screen.getByRole("button", { name: "Enviar e catalogar" }));
    expect(await screen.findByText("A empresa da sessão mudou.")).toBeInTheDocument();
    const contexto = expect.objectContaining({ orgIdDaAba: org, brandId: esperada || null });
    expect(m.assinar).toHaveBeenCalledWith(contexto);
    expect(m.registrar).toHaveBeenCalledWith(contexto);
  });
  it("descarta a seleção sem marca se a própria página mudar de empresa", async () => {
    const tela = render(await abrir(org, null));
    await escolherFoto();
    tela.rerender(await abrir(outra, null));
    expect(screen.getByText("Enviar primeiro arquivo")).toBeInTheDocument();
    expect(screen.queryByText("Enviar e catalogar")).not.toBeInTheDocument();
    expect(m.assinar).not.toHaveBeenCalled();
    expect(m.envio).not.toHaveBeenCalled();
    expect(m.registrar).not.toHaveBeenCalled();
  });
});
