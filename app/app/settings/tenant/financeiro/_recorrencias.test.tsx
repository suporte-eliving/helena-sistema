import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { CatalogoFinanceiro } from "./_client";
import { Recorrencias, type Recorrencia } from "./_recorrencias";

const api = vi.hoisted(() => ({
  get: vi.fn(),
  post: vi.fn(),
  patch: vi.fn(),
  delete: vi.fn(),
}));
vi.mock("@/lib/api/client", () => ({ apiClient: api }));
vi.mock("@/components/feedback/ApiErrorToast", () => ({ showApiError: vi.fn() }));
vi.mock("@/hooks/i18n/useT", () => ({ useT: () => (texto: string) => texto }));
vi.mock("@/hooks/auth/AuthProvider", () => ({ useMoedaDaOrgAtiva: () => "BRL" }));

const contas = [
  { id: "br", name: "Caixa", currency: "BRL", is_active: true },
  { id: "us", name: "Banco", currency: "USD", is_active: true },
  { id: "antiga", name: "Arquivada", currency: "BRL", is_active: false },
];
const mensal: Recorrencia = {
  id: "mensal",
  name: "Licença",
  account_id: "us",
  direction: "out",
  amount_cents: 3500,
  day_of_month: 8,
  currency: "USD",
};

beforeEach(() => {
  vi.clearAllMocks();
});
afterEach(cleanup);

function aba(linha = mensal, lista = contas) {
  const onCriar = vi.fn();
  const onEditar = vi.fn();
  render(
    <Recorrencias
      recorrencias={[linha]}
      contas={lista}
      podeEditar
      carregando={false}
      onCriar={onCriar}
      onEditar={onEditar}
      onInativar={vi.fn()}
    />,
  );
  return { onCriar, onEditar };
}

const campo = (nome: string) => screen.getByLabelText<HTMLInputElement>(nome);
const botao = (name: string) => screen.getByRole<HTMLButtonElement>("button", { name });

describe("Recorrências · moeda e conta", () => {
  it("na criação usa a moeda da empresa e só lista as contas ativas compatíveis", () => {
    const { onCriar } = aba();
    expect(screen.getByRole("option", { name: /Caixa.*BRL/ })).toBeTruthy();
    expect(screen.queryByRole("option", { name: /Banco|Arquivada/ })).toBeNull();
    fireEvent.change(campo("Conta"), { target: { value: "br" } });
    fireEvent.change(campo("Nome do lançamento"), { target: { value: "Locação" } });
    fireEvent.change(campo("Valor"), { target: { value: "1,300" } });
    fireEvent.click(botao("Adicionar"));
    expect(onCriar).toHaveBeenCalledWith(expect.objectContaining({ amount_cents: 130, account_id: "br" }));
    expect(onCriar.mock.calls[0]?.[0]).not.toHaveProperty("currency");
  });

  it("edita em USD mesmo após mudança da empresa para BRL e mantém os campos até o sucesso", () => {
    const { onEditar } = aba();
    fireEvent.click(botao("Editar"));
    expect(screen.getByRole("option", { name: /Banco.*USD/ })).toBeTruthy();
    expect(screen.queryByRole("option", { name: /Caixa/ })).toBeNull();
    expect(campo("Conta").value).toBe("us");
    fireEvent.change(campo("Valor"), { target: { value: "1,300" } });
    fireEvent.click(botao("Salvar"));
    expect(onEditar).toHaveBeenCalledWith("mensal", {
      name: "Licença", direction: "out", account_id: "us", amount_cents: 130000, day_of_month: 8,
    }, expect.any(Function));
    expect(campo("Valor").value).toBe("1,300");
    fireEvent.click(botao("Cancelar"));
    expect(screen.getByRole("option", { name: /Caixa.*BRL/ })).toBeTruthy();
    expect(campo("Conta").value).toBe("");
  });

  it("permite substituir uma conta incompatível sem converter o valor nem perder a linha", () => {
    const { onEditar } = aba({ ...mensal, account_id: "br" });
    fireEvent.click(botao("Editar"));
    expect(campo("Conta").value).toBe("");
    expect(screen.getByText(/Escolha uma conta ativa/)).toBeTruthy();
    expect(botao("Salvar").disabled).toBe(true);
    fireEvent.change(campo("Conta"), { target: { value: "us" } });
    fireEvent.click(botao("Salvar"));
    expect(onEditar).toHaveBeenCalledWith("mensal",
      expect.objectContaining({ account_id: "us", amount_cents: 3500 }), expect.any(Function));
  });

  it("avisa quando falta conta na moeda anterior, mantendo a recorrência acessível", () => {
    aba(mensal, contas.filter((c) => c.currency === "BRL"));
    fireEvent.click(botao("Editar"));
    expect(screen.getByText(/Nenhuma conta ativa nesta moeda/)).toBeTruthy();
    expect(botao("Salvar").disabled).toBe(true);
    expect(botao("Desativar recorrência")).toBeTruthy();
  });
});

describe("Recorrências · leitura do catálogo", () => {
  it.each(["recorrencias", "contas"])("informa falha em %s e recupera sem perder o formulário", async (origem) => {
    let falhar = true;
    api.get.mockImplementation(async (url: string) => {
      if (falhar && url.endsWith("/" + origem)) throw new Error("erro de leitura");
      const data = url.endsWith("/recorrencias") ? [mensal] : url.endsWith("/contas") ? contas : [];
      return { data };
    });
    const cliente = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(<QueryClientProvider client={cliente}><CatalogoFinanceiro podeEditar /></QueryClientProvider>);
    const secao = screen.getByRole("heading", { name: "Todo mês" }).closest("section")!;
    const ui = within(secao);
    await ui.findByRole("alert");
    expect(ui.queryByText("Nenhum lançamento recorrente.")).toBeNull();
    expect(ui.queryByText(/Nenhuma conta ativa/)).toBeNull();
    const nome = ui.getByLabelText<HTMLInputElement>("Nome do lançamento");
    fireEvent.change(nome, { target: { value: "Rascunho" } });
    falhar = false;
    fireEvent.click(ui.getByRole("button", { name: "Tentar novamente" }));
    await waitFor(() => expect(ui.queryByRole("alert")).toBeNull());
    await ui.findByText(/Licença/);
    expect(ui.getByRole("option", { name: /Caixa.*BRL/ })).toBeTruthy();
    expect(nome.value).toBe("Rascunho");
    expect(api.post).not.toHaveBeenCalled();
    cliente.clear();
  });
});

describe("Recorrências · confirmação do envio", () => {
  async function prepararCriacao() {
    api.get.mockImplementation(async (url: string) => ({
      data: url.endsWith("/contas") ? contas : url.endsWith("/recorrencias") ? [mensal] : [],
    }));
    let confirmar!: () => void;
    let recusar!: (erro: Error) => void;
    const resposta = new Promise<void>((resolve, reject) => {
      confirmar = resolve;
      recusar = reject;
    });
    api.post.mockReturnValue(resposta);
    api.patch.mockReturnValue(resposta);
    const cliente = new QueryClient({
      defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
    });
    render(
      <QueryClientProvider client={cliente}>
        <CatalogoFinanceiro podeEditar />
      </QueryClientProvider>,
    );
    const secao = screen.getByRole("heading", { name: "Todo mês" }).closest("section")!;
    const ui = within(secao);
    await ui.findByRole("option", { name: /Caixa.*BRL/ });
    const nome = ui.getByLabelText<HTMLInputElement>("Nome do lançamento");
    const conta = ui.getByLabelText<HTMLSelectElement>("Conta");
    const valor = ui.getByLabelText<HTMLInputElement>("Valor");
    const adicionar = ui.getByRole<HTMLButtonElement>("button", { name: "Adicionar" });
    fireEvent.change(nome, { target: { value: "Sala" } });
    fireEvent.change(conta, { target: { value: "br" } });
    fireEvent.change(valor, { target: { value: "250,00" } });
    return { nome, conta, valor, adicionar, confirmar, recusar, cliente, ui };
  }

  it("processa um único pedido no duplo clique e limpa após o aceite", async () => {
    const { adicionar, nome, conta, valor, confirmar, cliente } = await prepararCriacao();
    fireEvent.click(adicionar);
    fireEvent.click(adicionar);
    await waitFor(() => expect(api.post).toHaveBeenCalledTimes(1));
    expect(adicionar.disabled).toBe(true);
    expect(nome.value).toBe("Sala");
    expect(valor.value).toBe("250,00");
    confirmar();
    await waitFor(() => expect(nome.value).toBe(""));
    expect(conta.value).toBe("");
    expect(valor.value).toBe("");
    expect(api.post).toHaveBeenCalledTimes(1);
    cliente.clear();
  });

  it("conserva os campos na falha e libera uma nova tentativa", async () => {
    const { adicionar, nome, conta, valor, recusar, cliente } = await prepararCriacao();
    fireEvent.click(adicionar);
    await waitFor(() => expect(api.post).toHaveBeenCalledTimes(1));
    recusar(new Error("Recusa simulada"));
    await waitFor(() => expect(adicionar.disabled).toBe(false));
    expect(nome.value).toBe("Sala");
    expect(conta.value).toBe("br");
    expect(valor.value).toBe("250,00");
    api.post.mockResolvedValueOnce({ data: { id: "nova" } });
    fireEvent.click(adicionar);
    await waitFor(() => expect(nome.value).toBe(""));
    expect(api.post).toHaveBeenCalledTimes(2);
    expect(api.post.mock.calls[1]).toEqual(api.post.mock.calls[0]);
    cliente.clear();
  });

  it("não apaga alterações feitas enquanto aguarda a confirmação", async () => {
    const { adicionar, nome, valor, confirmar, cliente } = await prepararCriacao();
    fireEvent.click(adicionar);
    await waitFor(() => expect(api.post).toHaveBeenCalledTimes(1));
    fireEvent.change(nome, { target: { value: "Novo rascunho" } });
    fireEvent.change(valor, { target: { value: "480" } });
    confirmar();
    await waitFor(() => expect(adicionar.disabled).toBe(false));
    expect(nome.value).toBe("Novo rascunho");
    expect(valor.value).toBe("480");
    expect(api.post).toHaveBeenCalledWith(
      "/api/v1/financeiro/catalogo/recorrencias",
      expect.objectContaining({ name: "Sala", amount_cents: 25000 }),
    );
    cliente.clear();
  });

  it.each([false, true])("evita dois PATCH e protege alterações posteriores (%s)", async (mudou) => {
    const { ui, nome, valor, confirmar, cliente } = await prepararCriacao();
    fireEvent.click(await ui.findByRole("button", { name: "Editar" }));
    const salvar = ui.getByRole<HTMLButtonElement>("button", { name: "Salvar" });
    fireEvent.change(valor, { target: { value: "1,300" } });
    fireEvent.click(salvar);
    fireEvent.click(salvar);
    await waitFor(() => expect(api.patch).toHaveBeenCalledTimes(1));
    expect(salvar.disabled).toBe(true);
    if (mudou) fireEvent.change(valor, { target: { value: "1,400" } });
    confirmar();
    await waitFor(() => expect(salvar.getAttribute("aria-busy")).toBe("false"));
    expect(nome.value).toBe(mudou ? "Licença" : "");
    expect(valor.value).toBe(mudou ? "1,400" : "");
    expect(api.patch).toHaveBeenCalledTimes(1);
    expect(api.patch).toHaveBeenCalledWith(
      "/api/v1/financeiro/catalogo/recorrencias",
      expect.objectContaining({ id: "mensal", amount_cents: 130000 }),
    );
    expect(api.post).not.toHaveBeenCalled();
    cliente.clear();
  });
});
