// app/app/proposals/[id]/_components/DocumentoCanvas.test.tsx
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { DocumentoCanvas } from "./DocumentoCanvas";

const get = vi.hoisted(() => vi.fn());
const patch = vi.hoisted(() => vi.fn());
const post = vi.hoisted(() => vi.fn());
vi.mock("@/lib/api/client", () => ({ apiClient: { get, patch, post } }));
vi.mock("@/hooks/i18n/useT", () => ({ useT: () => (chave: string) => chave }));
vi.mock("@/components/feedback/ApiErrorToast", () => ({ showApiError: vi.fn() }));

function docBase(overrides: Record<string, unknown> = {}) {
  return {
    modeloSlug: null,
    modeloSlugSugerido: null,
    secoes: [],
    variaveisFaltando: [],
    prontidao: null,
    resumoComercial: null,
    ...overrides,
  };
}

// P5: o canvas busca a lista de modelos da organização em paralelo ao
// documento — o mock roteia pela URL, como manda o plano (a lista mockada
// tem um modelo da empresa para o caso "o seletor mostra o modelo da empresa").
const MODELOS_MOCKADOS = [
  { slug: "site_institucional", nome: "Site institucional" },
  { slug: "empresa_locacao", nome: "Locação" },
];

function responderDocumento(dado: unknown) {
  get.mockImplementation(async (url: string) =>
    url.includes("/settings/proposal-templates") ? { data: MODELOS_MOCKADOS } : { data: dado },
  );
}

describe("DocumentoCanvas", () => {
  beforeEach(() => {
    get.mockReset();
    patch.mockReset();
    post.mockReset();
  });

  it("sem modelo escolhido, mostra aviso em vez de tela vazia ou erro (Review Focus)", async () => {
    responderDocumento(docBase());
    render(<DocumentoCanvas propostaId="p1" />);
    await waitFor(() => expect(screen.getByText(/nenhum modelo escolhido/i)).toBeInTheDocument());
  });

  it.each([[false, true], [true, false]])("não oferece confirmação ou troca sem gestão do rascunho (%s, %s)", async (podeRevisar, emRascunho) => {
    responderDocumento(docBase({ modeloSlugSugerido: "site_institucional" }));
    render(<DocumentoCanvas propostaId="p1" podeRevisar={podeRevisar} emRascunho={emRascunho} />);
    expect(await screen.findByText(/A IA sugeriu o modelo/)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /usar este modelo/i })).toBeNull();
    expect(screen.queryByLabelText("Ou escolha outro modelo")).toBeNull();
    expect(patch).not.toHaveBeenCalled();
  });

  it("repete só a consulta quando o documento não carrega", async () => {
    get.mockImplementation(async (url: string) => {
      if (url.endsWith("/documento")) throw new Error("Leitura interrompida");
      return { data: MODELOS_MOCKADOS };
    });
    render(<DocumentoCanvas propostaId="p1" podeRevisar emRascunho />);
    expect(await screen.findByRole("alert")).toHaveTextContent(/dados do documento/i);
    responderDocumento(docBase());
    fireEvent.click(screen.getByRole("button", { name: "Tentar novamente" }));
    expect(await screen.findByLabelText("Ou escolha outro modelo")).toBeEnabled();
    expect(patch).not.toHaveBeenCalled();
    expect(post).not.toHaveBeenCalled();
  });

  it("com seções, mostra o título e o corpo de cada uma", async () => {
    responderDocumento(docBase({
        modeloSlug: "site_institucional",
        secoes: [{ id: "resumo", title: "Resumo", body: "Projeto: Site Catálogo", faltantes: [] }],
        prontidao: { status: "pronta_para_envio", checklist: {} },
      }));
    render(<DocumentoCanvas propostaId="p1" />);
    await waitFor(() => expect(screen.getByText("Resumo")).toBeInTheDocument());
    expect(screen.getByText("Projeto: Site Catálogo")).toBeInTheDocument();
  });

  it("com pendências, mostra a lista do que falta", async () => {
    responderDocumento(docBase({
        modeloSlug: "site_institucional",
        secoes: [{ id: "resumo", title: "Resumo", body: "Projeto: [a definir]", faltantes: ["project.name"] }],
        variaveisFaltando: ["project.name"],
        prontidao: { status: "incompleta", checklist: { cliente: false } },
      }));
    render(<DocumentoCanvas propostaId="p1" />);
    await waitFor(() => expect(screen.getByText(/1 pendência/i)).toBeInTheDocument());
  });

  it("mostra a sugestão da IA com botão de confirmar, quando não há modelo confirmado", async () => {
    responderDocumento(docBase({ modeloSlugSugerido: "site_institucional" }));
    render(<DocumentoCanvas propostaId="p1" podeRevisar emRascunho />);
    expect(await screen.findByText(/A IA sugeriu o modelo/)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /usar este modelo/i })).toBeInTheDocument();
  });

  it("ao confirmar, chama PATCH /modelo com o slug sugerido", async () => {
    responderDocumento(docBase({ modeloSlugSugerido: "site_institucional" }));
    patch.mockResolvedValue({ data: { template_slug: "site_institucional" } });
    render(<DocumentoCanvas propostaId="p1" podeRevisar emRascunho />);
    fireEvent.click(await screen.findByRole("button", { name: /usar este modelo/i }));
    await waitFor(() =>
      expect(patch).toHaveBeenCalledWith("/api/v1/proposals/p1/modelo", { template_slug: "site_institucional" }),
    );
  });

  it("PATCH de modelo bem-sucedido chama onModeloConfirmado com o slug", async () => {
    responderDocumento(docBase({ modeloSlugSugerido: "site_institucional" }));
    patch.mockResolvedValue({ data: { template_slug: "site_institucional" } });
    const onModeloConfirmado = vi.fn();
    render(<DocumentoCanvas propostaId="p1" podeRevisar emRascunho onModeloConfirmado={onModeloConfirmado} />);
    fireEvent.click(await screen.findByRole("button", { name: /usar este modelo/i }));
    await waitFor(() => expect(onModeloConfirmado).toHaveBeenCalledWith("site_institucional"));
  });

  it("PATCH de modelo que falha NÃO chama onModeloConfirmado", async () => {
    responderDocumento(docBase({ modeloSlugSugerido: "site_institucional" }));
    patch.mockRejectedValue(new Error("falha de rede"));
    const onModeloConfirmado = vi.fn();
    render(<DocumentoCanvas propostaId="p1" podeRevisar emRascunho onModeloConfirmado={onModeloConfirmado} />);
    fireEvent.click(await screen.findByRole("button", { name: /usar este modelo/i }));
    await waitFor(() =>
      expect(patch).toHaveBeenCalledWith("/api/v1/proposals/p1/modelo", { template_slug: "site_institucional" }),
    );
    // Dá tempo do catch de `executar` assentar antes de afirmar a ausência.
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(onModeloConfirmado).not.toHaveBeenCalled();
  });

  it("sem sugestão e sem modelo, mostra um seletor manual com os modelos da organização", async () => {
    responderDocumento(docBase());
    render(<DocumentoCanvas propostaId="p1" podeRevisar emRascunho />);
    const seletor = await screen.findByRole("combobox");
    expect(seletor).toBeInTheDocument();
    expect(screen.getByRole("option", { name: "Site institucional" })).toBeInTheDocument();
  });

  it("o seletor mostra o modelo da empresa", async () => {
    responderDocumento(docBase());
    render(<DocumentoCanvas propostaId="p1" podeRevisar emRascunho />);
    expect(await screen.findByRole("option", { name: "Locação" })).toBeInTheDocument();
  });

  it("o seletor esconde o modelo desligado", async () => {
    get.mockImplementation(async (url: string) =>
      url.includes("/settings/proposal-templates")
        ? { data: [{ slug: "site_institucional", nome: "Site institucional", oculto: true }, { slug: "empresa_locacao", nome: "Locação" }] }
        : { data: docBase() },
    );
    render(<DocumentoCanvas propostaId="p1" podeRevisar emRascunho />);
    await screen.findByRole("combobox");
    expect(screen.queryByRole("option", { name: "Site institucional" })).toBeNull();
    expect(screen.getByRole("option", { name: "Locação" })).toBeInTheDocument();
  });

  it("o modelo atual desligado continua no seletor, marcado (desligado)", async () => {
    get.mockImplementation(async (url: string) =>
      url.includes("/settings/proposal-templates")
        ? { data: [{ slug: "site_institucional", nome: "Site institucional", oculto: true }, { slug: "empresa_locacao", nome: "Locação" }] }
        : {
            data: docBase({
              modeloSlug: "site_institucional",
              secoes: [],
              prontidao: { status: "incompleta", checklist: {} },
            }),
          },
    );
    render(<DocumentoCanvas propostaId="p1" podeRevisar emRascunho />);
    const seletor = await screen.findByLabelText("Modelo do documento");
    expect(seletor).toHaveValue("site_institucional");
    expect(screen.getByRole("option", { name: "Site institucional (desligado)" })).toBeInTheDocument();
    expect(screen.queryByRole("option", { name: "Site institucional" })).toBeNull();
  });
});

describe("DocumentoCanvas — P1 (edição)", () => {
  beforeEach(() => {
    get.mockReset();
    patch.mockReset();
    post.mockReset();
  });

  const COM_MODELO = docBase({
    status: "rascunho",
    modeloSlug: "site_institucional",
    secoes: [
      { id: "summary", title: "Resumo", body: "Projeto: [a definir]", faltantes: ["project.name"], editada: false },
      { id: "terms", title: "Condições", body: "Texto escrito à mão", faltantes: [], editada: true },
    ],
    variaveisFaltando: ["project.name", "schedule.estimated_days"],
    camposFaltando: [
      { caminho: "project.name", rotulo: "Nome do projeto", onde: "briefing", secoes: ["summary"] },
      { caminho: "schedule.estimated_days", rotulo: "Prazo (dias úteis)", onde: "campo_prazo", secoes: ["schedule"] },
    ],
    temSecaoEditada: true,
  });

  it("sem papel de revisão, nada é editável", async () => {
    responderDocumento(COM_MODELO);
    render(<DocumentoCanvas propostaId="p1" emRascunho />);
    await screen.findByText("Resumo");
    expect(screen.queryByRole("textbox")).toBeNull();
  });

  it("salvar seção chama PATCH /documento com o texto", async () => {
    responderDocumento(COM_MODELO);
    patch.mockResolvedValue({ data: {} });
    render(<DocumentoCanvas propostaId="p1" podeRevisar emRascunho />);
    const caixa = await screen.findByLabelText("Resumo");
    fireEvent.change(caixa, { target: { value: "Projeto: Site da imobiliária" } });
    fireEvent.click(screen.getAllByRole("button", { name: "Salvar seção" })[0]!);
    await waitFor(() =>
      expect(patch).toHaveBeenCalledWith("/api/v1/proposals/p1/documento", { secaoId: "summary", texto: "Projeto: Site da imobiliária" }),
    );
  });

  it("voltar ao texto do modelo só aparece na seção reescrita, e manda texto null", async () => {
    responderDocumento(COM_MODELO);
    patch.mockResolvedValue({ data: {} });
    render(<DocumentoCanvas propostaId="p1" podeRevisar emRascunho />);
    const botoes = await screen.findAllByRole("button", { name: "Voltar ao texto do modelo" });
    expect(botoes).toHaveLength(1);
    fireEvent.click(botoes[0]!);
    await waitFor(() => expect(patch).toHaveBeenCalledWith("/api/v1/proposals/p1/documento", { secaoId: "terms", texto: null }));
  });

  it("campo do briefing tem caixa; prazo aponta para o campo de prazo", async () => {
    responderDocumento(COM_MODELO);
    patch.mockResolvedValue({ data: {} });
    render(<DocumentoCanvas propostaId="p1" podeRevisar emRascunho />);
    const campo = await screen.findByLabelText("Nome do projeto");
    fireEvent.change(campo, { target: { value: "Site da imobiliária" } });
    fireEvent.click(screen.getByRole("button", { name: "Preencher" }));
    await waitFor(() =>
      expect(patch).toHaveBeenCalledWith("/api/v1/proposals/p1/documento", { campo: "project.name", valor: "Site da imobiliária" }),
    );
    expect(screen.getByText("Preencha no campo Prazo (dias úteis), abaixo.")).toBeInTheDocument();
  });

  it("trocar o modelo com seção reescrita: cancelar a confirmação não chama nada", async () => {
    responderDocumento(COM_MODELO);
    const confirmar = vi.spyOn(window, "confirm").mockReturnValue(false);
    render(<DocumentoCanvas propostaId="p1" podeRevisar emRascunho />);
    fireEvent.change(await screen.findByLabelText("Modelo do documento"), { target: { value: "empresa_locacao" } });
    expect(confirmar).toHaveBeenCalled();
    expect(patch).not.toHaveBeenCalled();
    confirmar.mockRestore();
  });

  it("trocar o modelo confirmando manda descartar_reescritas", async () => {
    responderDocumento(COM_MODELO);
    patch.mockResolvedValue({ data: {} });
    const confirmar = vi.spyOn(window, "confirm").mockReturnValue(true);
    render(<DocumentoCanvas propostaId="p1" podeRevisar emRascunho />);
    fireEvent.change(await screen.findByLabelText("Modelo do documento"), { target: { value: "empresa_locacao" } });
    await waitFor(() =>
      expect(patch).toHaveBeenCalledWith("/api/v1/proposals/p1/modelo", { template_slug: "empresa_locacao", descartar_reescritas: true }),
    );
    confirmar.mockRestore();
  });

  it("botão 'Preencher com a conversa' só aparece com campo de briefing faltando e papel de revisão", async () => {
    responderDocumento(COM_MODELO);
    render(<DocumentoCanvas propostaId="p1" podeRevisar emRascunho />);
    await screen.findByText("Resumo");
    expect(screen.getByRole("button", { name: "Preencher com a conversa" })).toBeInTheDocument();
  });

  it("sem papel de revisão, o botão não aparece", async () => {
    responderDocumento(COM_MODELO);
    render(<DocumentoCanvas propostaId="p1" emRascunho />);
    await screen.findByText("Resumo");
    expect(screen.queryByRole("button", { name: "Preencher com a conversa" })).toBeNull();
  });

  it("clicar em 'Preencher com a conversa' pré-preenche a caixa do campo sugerido, sem gravar nada", async () => {
    responderDocumento(COM_MODELO);
    post.mockResolvedValue({
      data: { disponivel: true, motivo: null, sugestoes: [{ campo: "project.name", rotulo: "Nome do projeto", valor: "Site da Imobiliária Rio" }] },
    });
    render(<DocumentoCanvas propostaId="p1" podeRevisar emRascunho />);
    await screen.findByText("Resumo");
    fireEvent.click(screen.getByRole("button", { name: "Preencher com a conversa" }));
    await waitFor(() => expect(post).toHaveBeenCalledWith("/api/v1/proposals/p1/preencher-com-conversa", {}));
    const campo = await screen.findByLabelText("Nome do projeto");
    expect(campo).toHaveValue("Site da Imobiliária Rio");
    expect(patch).not.toHaveBeenCalled();
  });

  it("nenhuma sugestão: mostra aviso, não mexe nas caixas", async () => {
    responderDocumento(COM_MODELO);
    post.mockResolvedValue({ data: { disponivel: true, motivo: null, sugestoes: [] } });
    render(<DocumentoCanvas propostaId="p1" podeRevisar emRascunho />);
    await screen.findByText("Resumo");
    fireEvent.click(screen.getByRole("button", { name: "Preencher com a conversa" }));
    await waitFor(() => expect(screen.getByText("A conversa não respondeu nenhum dos campos que faltam.")).toBeInTheDocument());
  });

  it("avisa apenas nas transições de pendência e deixa desfazer uma seção sem gravar", async () => {
    responderDocumento(COM_MODELO);
    const avisar = vi.fn();
    const tela = () => <DocumentoCanvas propostaId="p1" podeRevisar emRascunho onPendenciaChange={(valor) => avisar(valor)} />;
    const { rerender } = render(tela());
    const texto = await screen.findByLabelText("Condições");
    fireEvent.change(texto, { target: { value: "Minuta" } });
    fireEvent.change(texto, { target: { value: "Minuta alterada" } });
    rerender(tela());
    expect(avisar.mock.calls).toEqual([[false], [true]]);
    expect(screen.getByLabelText("Modelo do documento")).toBeDisabled();
    expect(screen.getByRole("button", { name: "Voltar ao texto do modelo" })).toBeDisabled();
    fireEvent.click(screen.getByRole("button", { name: "Cancelar edição" }));
    expect(texto).toHaveValue("Texto escrito à mão");
    expect(avisar.mock.calls).toEqual([[false], [true], [false]]);
    expect(screen.getByLabelText("Modelo do documento")).toBeEnabled();
    expect(patch).not.toHaveBeenCalled();
  });

  it("protege o briefing manual quando uma sugestão antiga chega e permite cancelar", async () => {
    responderDocumento(COM_MODELO);
    const resposta = Promise.withResolvers<unknown>();
    post.mockReturnValue(resposta.promise);
    const avisar = vi.fn();
    render(<DocumentoCanvas propostaId="p1" podeRevisar emRascunho onPendenciaChange={avisar} />);
    const campo = await screen.findByLabelText("Nome do projeto");
    fireEvent.click(screen.getByRole("button", { name: "Preencher com a conversa" }));
    fireEvent.change(campo, { target: { value: "Texto manual" } });
    await act(async () => resposta.resolve({
      data: { disponivel: true, sugestoes: [{ campo: "project.name", valor: "Sugestão anterior" }] },
    }));
    expect(screen.getByLabelText("Nome do projeto")).toHaveValue("Texto manual");
    expect(avisar).toHaveBeenLastCalledWith(true);
    expect(screen.getByRole("button", { name: "Preencher com a conversa" })).toBeDisabled();
    const modelo = screen.getByLabelText("Modelo do documento");
    expect(modelo).toBeDisabled();
    fireEvent.change(modelo, { target: { value: "empresa_locacao" } });
    fireEvent.click(screen.getByRole("button", { name: "Cancelar edição" }));
    expect(avisar).toHaveBeenLastCalledWith(false);
    expect(modelo).toBeEnabled();
    expect(patch).not.toHaveBeenCalled();
  });

  it.each([
    ["Nome do projeto", "Preencher"],
    ["Resumo", "Salvar seção"],
  ])("mantém a edição de %s se falhar e libera o envio após nova gravação", async (rotulo, acao) => {
    responderDocumento(COM_MODELO);
    patch.mockRejectedValueOnce(new Error("Tente novamente")).mockResolvedValueOnce({ data: {} });
    const avisar = vi.fn();
    render(<DocumentoCanvas propostaId="p1" podeRevisar emRascunho onPendenciaChange={avisar} />);
    const campo = await screen.findByLabelText(rotulo);
    fireEvent.change(campo, { target: { value: "Ainda em revisão" } });
    const gravar = screen.getAllByRole("button", { name: acao })[0]!;
    fireEvent.click(gravar);
    expect(campo).toBeDisabled();
    await waitFor(() => expect(gravar).toBeEnabled());
    expect(campo).toHaveValue("Ainda em revisão");
    expect(avisar.mock.calls).toEqual([[false], [true]]);
    fireEvent.click(gravar);
    await waitFor(() => expect(avisar).toHaveBeenLastCalledWith(false));
    expect(patch).toHaveBeenCalledTimes(2);
  });

  it("salva o campo e preserva a seção local quando a leitura seguinte falha e é repetida", async () => {
    responderDocumento(COM_MODELO);
    patch.mockResolvedValue({ data: {} });
    const avisar = vi.fn();
    render(<DocumentoCanvas propostaId="p1" podeRevisar emRascunho onPendenciaChange={avisar} />);
    fireEvent.change(await screen.findByLabelText("Resumo"), { target: { value: "Texto pendente" } });
    fireEvent.change(screen.getByLabelText("Nome do projeto"), { target: { value: "Projeto" } });
    get.mockRejectedValueOnce(new Error("Leitura interrompida"));
    fireEvent.click(screen.getByRole("button", { name: "Preencher" }));
    const tentar = await screen.findByRole("button", { name: "Tentar novamente" });
    responderDocumento({
      ...COM_MODELO,
      camposFaltando: [],
      secoes: [{ id: "summary", title: "Resumo", body: "Resumo calculado", faltantes: [] }],
    });
    fireEvent.click(tentar);
    const resumo = await screen.findByLabelText("Resumo");
    expect(resumo).toHaveValue("Texto pendente");
    expect(avisar.mock.calls).toEqual([[false], [true]]);
    fireEvent.click(screen.getByRole("button", { name: "Cancelar edição" }));
    expect(resumo).toHaveValue("Resumo calculado");
    expect(avisar).toHaveBeenLastCalledWith(false);
    expect(patch).toHaveBeenCalledTimes(1);
  });

  it("impede reescrever a seção que ocultaria um campo em edição, sem travar seções independentes", async () => {
    responderDocumento(COM_MODELO);
    render(<DocumentoCanvas propostaId="p1" podeRevisar emRascunho />);
    const campo = await screen.findByLabelText("Nome do projeto");
    fireEvent.change(campo, { target: { value: "Novo projeto" } });
    fireEvent.change(screen.getByLabelText("Resumo"), { target: { value: "Resumo manual" } });
    fireEvent.change(screen.getByLabelText("Condições"), { target: { value: "Condições manuais" } });
    const salvar = screen.getAllByRole("button", { name: "Salvar seção" });
    expect(salvar[0]).toBeDisabled();
    expect(salvar[0]).toHaveAccessibleDescription("Preencha os campos obrigatórios antes de continuar: Nome do projeto.");
    expect(salvar[1]).toBeEnabled();
    fireEvent.click(salvar[0]!);
    expect(patch).not.toHaveBeenCalled();
    expect(campo).toHaveValue("Novo projeto");
    fireEvent.click(screen.getAllByRole("button", { name: "Cancelar edição" })[0]!);
    expect(campo).toHaveValue("");
    expect(salvar[0]).toBeEnabled();
    expect(screen.getByLabelText("Resumo")).toHaveValue("Resumo manual");
  });

  it("sinaliza a gravação do modelo e permite repetir a escolha depois de uma falha", async () => {
    responderDocumento(docBase());
    const gravacao = Promise.withResolvers<unknown>();
    patch.mockReturnValueOnce(gravacao.promise).mockResolvedValueOnce({ data: {} });
    const avisar = vi.fn();
    const confirmar = vi.fn();
    render(<DocumentoCanvas propostaId="p1" podeRevisar emRascunho onPendenciaChange={avisar} onModeloConfirmado={confirmar} />);
    const seletor = await screen.findByLabelText("Ou escolha outro modelo");
    fireEvent.change(seletor, { target: { value: "empresa_locacao" } });
    expect(avisar).toHaveBeenLastCalledWith(true);
    expect(seletor).toBeDisabled();
    await act(async () => gravacao.reject(new Error("Interrupção")));
    expect(avisar).toHaveBeenLastCalledWith(false);
    expect(seletor).toHaveValue("");
    expect(confirmar).not.toHaveBeenCalled();
    fireEvent.change(seletor, { target: { value: "empresa_locacao" } });
    await waitFor(() => expect(confirmar).toHaveBeenCalledWith("empresa_locacao"));
    expect(avisar.mock.calls).toEqual([[false], [true], [false], [true], [false]]);
  });

  it("sugestão sem edição manual só sinaliza pendência ao gravar o campo", async () => {
    responderDocumento(COM_MODELO);
    post.mockResolvedValue({ data: { disponivel: true, sugestoes: [{ campo: "project.name", valor: "Sugerido" }] } });
    const gravacao = Promise.withResolvers<unknown>();
    patch.mockReturnValueOnce(gravacao.promise);
    const avisar = vi.fn();
    render(<DocumentoCanvas propostaId="p1" podeRevisar emRascunho onPendenciaChange={avisar} />);
    fireEvent.click(await screen.findByRole("button", { name: "Preencher com a conversa" }));
    await screen.findByDisplayValue("Sugerido");
    expect(avisar.mock.calls).toEqual([[false]]);
    fireEvent.click(screen.getByRole("button", { name: "Preencher" }));
    expect(avisar).toHaveBeenLastCalledWith(true);
    await act(async () => gravacao.resolve({ data: {} }));
    expect(avisar).toHaveBeenLastCalledWith(false);
  });

  it("usa a última data lida ao gravar campo, salvar ou restaurar seção e mudar modelo", async () => {
    const antes = "2026-10-02T10:00:00.123456Z";
    const depois = "2026-10-02T10:05:00.987654Z";
    responderDocumento({ ...COM_MODELO, atualizadoEm: antes });
    const onRevisaoDoBriefing = vi.fn();
    patch.mockResolvedValue({ data: { revision: 5 } });
    render(<DocumentoCanvas propostaId="p1" podeRevisar emRascunho onRevisaoDoBriefing={onRevisaoDoBriefing} />);
    const campo = await screen.findByLabelText("Nome do projeto");
    responderDocumento({ ...COM_MODELO, atualizadoEm: depois, temSecaoEditada: false });
    fireEvent.change(campo, { target: { value: "Projeto A" } });
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Preencher" })); });
    expect(patch).toHaveBeenLastCalledWith("/api/v1/proposals/p1/documento", {
      campo: "project.name", valor: "Projeto A", atualizadoEm: antes,
    });
    fireEvent.change(screen.getByLabelText("Resumo"), { target: { value: "Texto A" } });
    await act(async () => { fireEvent.click(screen.getAllByRole("button", { name: "Salvar seção" })[0]!); });
    expect(patch).toHaveBeenLastCalledWith("/api/v1/proposals/p1/documento", {
      secaoId: "summary", texto: "Texto A", atualizadoEm: depois,
    });
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Voltar ao texto do modelo" })); });
    expect(patch).toHaveBeenLastCalledWith("/api/v1/proposals/p1/documento", {
      secaoId: "terms", texto: null, atualizadoEm: depois,
    });
    await act(async () => { fireEvent.change(screen.getByLabelText("Modelo do documento"), { target: { value: "empresa_locacao" } }); });
    expect(patch).toHaveBeenLastCalledWith("/api/v1/proposals/p1/modelo", {
      template_slug: "empresa_locacao", atualizadoEm: depois,
    });
    expect(screen.queryByText(depois)).toBeNull();
    expect(onRevisaoDoBriefing).toHaveBeenCalledTimes(1);
    expect(onRevisaoDoBriefing).toHaveBeenCalledWith(5);
  });
});
