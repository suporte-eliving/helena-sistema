// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import type { ComponentProps } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { enviarCarrossel, type CarrosselLido } from "./enviar-carrossel";
import { ImportarCarrossel } from "./ImportarCarrossel";
import { MarketingPostsView } from "./MarketingPostsView";

const m = vi.hoisted(() => ({ salvar: vi.fn(), mover: vi.fn(), rede: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn() }) }));
vi.mock("@/hooks/i18n/useT", () => ({ useT: () => (s: string) => s }));
vi.mock("@/hooks/i18n/useLocaleDeData", () => ({ useTagDeIdioma: () => "pt-BR" }));
vi.mock("@/app/app/marketing/actions", () => ({
  createSignedMediaUploadAction: vi.fn(), registerMediaAssetAction: vi.fn(),
}));
vi.mock("@/app/app/marketing/workflow-actions", () => ({
  duplicateMarketingPostAction: vi.fn(), saveMarketingPostDraftAction: m.salvar,
  transitionMarketingPostWorkflowAction: m.mover,
}));
vi.mock("./ImportarCarrossel", () => ({ ImportarCarrossel: vi.fn(() => null) }));
vi.mock("./enviar-carrossel", () => ({ enviarCarrossel: vi.fn() }));

const id = (n: number) => "00000000-0000-4000-8000-" + String(n).padStart(12, "0");
const medidas = { width: 1080, height: 1350 };
const paginas = [1, 2, 3, 4];
const dados: CarrosselLido = {
  titulo: "A01 — Amostra", legenda: "Legenda sintética", dimensoes: paginas.map(() => medidas),
  fotos: paginas.map((n) => new File([String(n)], "0" + n + "-amostra.jpg", { type: "image/jpeg" })),
};
const anexos = paginas.map((n, order) => ({
  id: id(n), previa: null,
  referencia: { type: "image" as const, asset_id: id(n), order, mime_type: "image/jpeg", ...medidas },
}));
function tela(empresa = id(10), userId = id(40)) {
  const props = {
    ctx: {
      userId, activeOrg: { id: empresa, displayName: "Loja", role: "manager", timezone: "America/Sao_Paulo" },
      selectedBrandId: null, consolidatedMode: false,
      brands: [20, 21].map((n) => ({ id: id(n), organization_id: empresa, name: "Marca " + n })),
    },
    posts: [], currentPage: 1, totalCount: 0, pageSize: 20, initialSearch: "", initialBrandId: id(20),
    initialStatusFilter: "all", initialKindFilter: "all", initialCampaignFilter: "all",
    authorizedDestinations: [], driveFiles: [], mediaAssets: [], members: [], campaigns: [],
    initialEditingPost: null, initialDriveFile: null, prefilledDate: null, openNewComposer: true, driveMode: true,
  } as unknown as ComponentProps<typeof MarketingPostsView>;
  return <MarketingPostsView {...props} />;
}

// Invocar o callback mesmo com bloqueio testa também a defesa do compositor.
const seletor = () => vi.mocked(ImportarCarrossel).mock.calls.at(-1)![0];
const titulo = () => screen.getByLabelText("Título de identificação") as HTMLInputElement;
const marca = () => screen.getByLabelText("Marca / Unidade") as HTMLSelectElement;
const salvar = () => screen.getByTitle("Salvar rascunho") as HTMLButtonElement;
async function importar(esperado: boolean) {
  await act(async () => { expect(await seletor().aoImportar(dados)).toBe(esperado); });
}
function intacto(texto = "") {
  expect(titulo().value).toBe(texto);
  expect((screen.getByLabelText(/Texto principal \(herdado/) as HTMLTextAreaElement).value).toBe("");
  expect(screen.queryAllByTitle("Remover mídia")).toHaveLength(0);
  expect(m.salvar).not.toHaveBeenCalled();
}

beforeEach(() => {
  vi.stubGlobal("fetch", m.rede);
  vi.mocked(enviarCarrossel).mockResolvedValue(anexos);
  m.salvar.mockResolvedValue({ ok: true, data: { postId: id(90), revision: 1, status: "draft" } });
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  for (const n of [10, 11]) {
    for (const u of [40, 41]) window.localStorage.removeItem("mkt_composer_draft_" + id(n) + "_" + id(u));
  }
  expect(m.rede).not.toHaveBeenCalled();
  expect(m.mover).not.toHaveBeenCalled();
  vi.clearAllMocks();
});

describe("Importação de um carrossel no compositor", () => {
  it("preenche quatro fotos em ordem e só salva por ação manual, com revisão obrigatória", async () => {
    render(tela());
    expect(seletor()).toMatchObject({ empresa: "Loja", marca: "Marca 20", bloqueio: null });
    await importar(true);
    expect(enviarCarrossel).toHaveBeenCalledTimes(1);
    expect(enviarCarrossel).toHaveBeenCalledWith(dados, { orgIdDaAba: id(10), usuarioIdDaAba: id(40), brandId: id(20) }, expect.any(AbortSignal));
    expect(screen.getAllByTitle("Remover mídia")).toHaveLength(4);
    const revisao = screen.getByLabelText("Exigir revisão aprovada antes de agendar") as HTMLInputElement;
    expect(revisao.checked && revisao.disabled).toBe(true);
    for (const acao of ["Agendar no fuso selecionado", "Publicar agora"]) {
      expect((screen.getByTitle(acao) as HTMLButtonElement).disabled).toBe(true);
    }
    expect(m.salvar).not.toHaveBeenCalled();
    expect(m.mover).not.toHaveBeenCalled();
    fireEvent.click(salvar());
    await screen.findByText(/Rascunho salvo com sucesso/);
    expect(m.salvar).toHaveBeenCalledTimes(1);
    expect(m.salvar).toHaveBeenCalledWith(expect.objectContaining({
      organizationId: id(10), payload: expect.objectContaining({
        title: dados.titulo, content: dados.legenda, approval_required: true, brand_id: id(20),
        scheduled_local_at: null, targets: [], crosspost_policy: "explicit_only",
        media_items: anexos.map(({ referencia }) => expect.objectContaining(referencia)),
      }),
    }));
  });

  it("não substitui uma edição iniciada antes da importação", async () => {
    render(tela());
    fireEvent.change(titulo(), { target: { value: "Minha edição" } });
    expect(seletor().bloqueio).toBeTruthy();
    await importar(false);
    expect(enviarCarrossel).not.toHaveBeenCalled();
    intacto("Minha edição");
  });

  it.each(["antes", "durante"])("preserva a edição de outra aba gravada %s do envio", async (momento) => {
    render(tela());
    const chave = "mkt_composer_draft_" + id(10) + "_" + id(40);
    const edicao = JSON.stringify({ title: "Outra aba", content: "Edição local", entryKind: "post", brandId: id(20) });
    // Sem evento storage, para isolar as leituras imediatamente antes e depois do envio.
    if (momento === "antes") window.localStorage.setItem(chave, edicao);
    else vi.mocked(enviarCarrossel).mockImplementationOnce(async () => {
      window.localStorage.setItem(chave, edicao);
      return anexos;
    });
    await importar(false);
    expect(enviarCarrossel).toHaveBeenCalledTimes(momento === "antes" ? 0 : 1);
    expect(window.localStorage.getItem(chave)).toBe(edicao);
    intacto();
  });

  it.each(["empresa", "usuário", "edição"])("descarta um retorno tardio após mudança de %s", async (mudanca) => {
    let concluir!: (fotos: typeof anexos) => void;
    vi.mocked(enviarCarrossel).mockReturnValueOnce(new Promise<typeof anexos>((r) => { concluir = r; }));
    const telaAtual = render(tela());
    let resposta!: Promise<boolean>;
    act(() => { resposta = seletor().aoImportar(dados); });
    const sinal = vi.mocked(enviarCarrossel).mock.calls[0]![2];
    expect(sinal.aborted).toBe(false);
    expect(marca().disabled && salvar().disabled).toBe(true);
    if (mudanca === "empresa") telaAtual.rerender(tela(id(11)));
    else if (mudanca === "usuário") telaAtual.rerender(tela(id(10), id(41)));
    else fireEvent.change(titulo(), { target: { value: "Título mais recente" } });
    expect(sinal.aborted).toBe(true);
    await act(async () => { concluir(anexos); expect(await resposta).toBe(false); });
    intacto(mudanca === "edição" ? "Título mais recente" : "");
  });

  it("impede salvar os anexos em outra marca após o envio", async () => {
    render(tela());
    await importar(true);
    fireEvent.change(marca(), { target: { value: id(21) } });
    fireEvent.click(salvar());
    expect(screen.getByText(/A marca selecionada não corresponde/)).toBeTruthy();
    expect(m.salvar).not.toHaveBeenCalled();
  });

  it.each(["parcial", "duplicado", "recusado"])("não aplica um lote %s", async (caso) => {
    const envio = vi.mocked(enviarCarrossel);
    if (caso === "recusado") envio.mockRejectedValueOnce(new Error("recusa sintética"));
    else if (caso === "parcial") envio.mockResolvedValueOnce(anexos.slice(0, 2));
    else envio.mockResolvedValueOnce([...anexos.slice(0, 3), {
      ...anexos[0]!, referencia: { ...anexos[0]!.referencia, order: 3 },
    }]);
    render(tela());
    await importar(false);
    expect(envio).toHaveBeenCalledTimes(1);
    intacto();
  });
});
