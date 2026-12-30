import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { AbaOrcamento } from "./_orcamento";

const api = vi.hoisted(() => ({ get: vi.fn(), post: vi.fn(), put: vi.fn() }));
vi.mock("@/lib/api/client", () => ({ apiClient: api }));
vi.mock("@/hooks/i18n/useT", () => ({ useT: () => (texto: string) => texto }));
vi.mock("@/components/feedback/ApiErrorToast", () => ({ showApiError: vi.fn() }));
vi.mock("@/lib/ai/pacing-knobs", () => ({ diaDeHojeLocal: () => "2026-11-19" }));

const plano = "11111111-1111-4111-8111-111111111111";
const caminho = "/api/v1/financeiro/orcamentos";
const meta = {
  id: "22222222-2222-4222-8222-222222222222",
  account_plan_id: plano,
  period_month: "2026-11-01",
  budget_cents: 9000,
  currency: "BRL",
};
const copia = { from_month: "2026-10-01", to_month: "2026-11-01", total_origem: 5, copiados: 3 };

function bloco(valor: number, mes: string) {
  return {
    orcado_entradas_cents: valor, realizado_entradas_cents: 0, pago_entradas_cents: 0,
    orcado_saidas_cents: 0, realizado_saidas_cents: 0, pago_saidas_cents: 0,
    sem_plano_qtd: 0, sem_plano_cents: 0,
    linhas: [{
      account_plan_id: plano, name: "Plano " + mes, code: "1.01", direction: "in",
      dre_group: "receita_bruta", budget_id: "meta-" + valor, budget_cents: valor,
      paid_cents: 0, pending_cents: 0, realized_cents: 0, notes: "Nota anterior",
    }],
  };
}

function abrir(gestor = true) {
  const qc = new QueryClient({
    defaultOptions: { queries: { retry: false, gcTime: 0 }, mutations: { retry: false } },
  });
  render(
    <QueryClientProvider client={qc}>
      <AbaOrcamento moedaDaOrg="BRL" podeGerirOrcamento={gestor} />
    </QueryClientProvider>,
  );
  return userEvent.setup();
}

async function aguardarPlanoEmReais() {
  // A consulta é assíncrona. Espere a empresa carregar antes de procurar as ações na sua moeda.
  const titulo = await screen.findByRole("heading", { name: "BRL" }, { timeout: 5_000 });
  return within(titulo.closest("section")!).getByRole("button", { name: "Definir meta" });
}

async function editar() {
  const user = abrir();
  await user.click(await aguardarPlanoEmReais());
  fireEvent.change(screen.getByLabelText("Valor da meta"), { target: { value: "90,00" } });
  return user;
}

async function confirmarCopia() {
  const user = abrir();
  await aguardarPlanoEmReais();
  await user.click(screen.getByRole("button", { name: "Copiar metas do mês anterior" }));
  const dialogo = await screen.findByRole("alertdialog");
  expect(api.put).not.toHaveBeenCalled();
  await user.click(within(dialogo).getByRole("button", { name: "Confirmar cópia" }));
}

beforeEach(() => {
  api.get.mockReset().mockImplementation(async (url: string) => {
    const mes = new URL(url, "http://localhost").searchParams.get("mes");
    if (!mes || !/^\d{4}-\d{2}$/.test(mes)) throw new Error("Consulta sem competência mensal válida.");
    return { data: { mes: mes + "-01", por_moeda: { BRL: bloco(10000, mes), EUR: bloco(2000, mes) } } };
  });
  api.post.mockReset().mockResolvedValue({ data: meta });
  api.put.mockReset().mockResolvedValue({ data: copia });
});
afterEach(cleanup);

describe("Edição da meta mensal", () => {
  it("só oferece a edição do plano na moeda da empresa e não envia notas nem moeda no corpo", async () => {
    const user = await editar();
    const brl = screen.getByRole("heading", { name: "BRL" }).closest("section")!;
    const eur = screen.getByRole("heading", { name: "EUR" }).closest("section")!;
    expect(within(eur).queryByRole("button", { name: "Definir meta" })).toBeNull();
    expect(within(eur).queryByLabelText("Valor da meta")).toBeNull();
    expect(within(brl).getByLabelText("Valor da meta")).toHaveValue("90,00");
    expect(screen.getByRole("button", { name: "Copiar metas do mês anterior" })).toBeDisabled();
    await user.click(within(brl).getByRole("button", { name: "Salvar" }));
    await screen.findByText("Meta salva.");
    expect(api.post).toHaveBeenCalledTimes(1);
    expect(api.post).toHaveBeenCalledWith(
      caminho,
      { account_plan_id: plano, period_month: "2026-11", budget_cents: 9000 },
      { retryOn503: false, headers: { "X-Orcamento-Moeda-Esperada": "BRL" } },
    );
    expect(screen.queryByLabelText("Valor da meta")).toBeNull();
  });

  it("descarta a edição ao mudar de competência e bloqueia mês vazio", async () => {
    await editar();
    const campo = screen.getByTestId("orcamento-mes");
    fireEvent.change(campo, { target: { value: "2026-12" } });
    await screen.findAllByText(/Plano 2026-12/);
    expect(screen.queryByLabelText("Valor da meta")).toBeNull();
    expect(screen.getByRole("button", { name: "Definir meta" })).toBeEnabled();
    fireEvent.change(campo, { target: { value: "" } });
    expect(screen.getByRole("button", { name: "Copiar metas do mês anterior" })).toBeDisabled();
    expect(screen.queryByRole("button", { name: "Definir meta" })).toBeNull();
    expect(api.get).not.toHaveBeenCalledWith("/api/v1/reports/financeiro/orcamento?mes=");
    expect(api.post).not.toHaveBeenCalled();
    expect(api.put).not.toHaveBeenCalled();
  });

  it("bloqueia edição e cópia quando o relatório vem de outro mês", async () => {
    api.get.mockResolvedValue({ data: { mes: "2026-10-01", por_moeda: { BRL: bloco(300, "2026-10") } } });
    abrir();
    expect(await screen.findByRole("alert")).toHaveTextContent(/competência recebida/i);
    expect(screen.queryByRole("button", { name: "Definir meta" })).toBeNull();
    expect(screen.getByRole("button", { name: "Copiar metas do mês anterior" })).toBeDisabled();
  });

  it("mantém a consulta de quem não gerencia, sem ações de escrita", async () => {
    abrir(false);
    await screen.findAllByText(/Plano 2026-11/);
    expect(screen.queryByRole("button", { name: /Definir meta|Copiar metas/ })).toBeNull();
  });

  it.each([
    { id: "" }, { currency: "EUR" }, { period_month: "2026-12-01" },
    { account_plan_id: "outro" }, { budget_cents: 3 },
  ])("mantém o rascunho quando o recibo da meta diverge em %j", async (mudanca) => {
    api.post.mockResolvedValue({ data: { ...meta, ...mudanca } });
    const user = await editar();
    await user.click(screen.getByRole("button", { name: "Salvar" }));
    expect(await screen.findByRole("alert")).toHaveTextContent(/confirmar a meta/);
    expect(screen.getByLabelText("Valor da meta")).toHaveValue("90,00");
    expect(screen.queryByText("Meta salva.")).toBeNull();
    expect(api.post).toHaveBeenCalledTimes(1);
  });
});

describe("Cópia de metas do mês anterior", () => {
  it("confirma a virada do ano e permite cancelar sem gravar", async () => {
    const user = abrir();
    fireEvent.change(screen.getByTestId("orcamento-mes"), { target: { value: "2027-01" } });
    await screen.findAllByText(/Plano 2027-01/);
    await user.click(screen.getByRole("button", { name: "Copiar metas do mês anterior" }));
    const dialogo = await screen.findByRole("alertdialog");
    expect(dialogo).toHaveTextContent(/12\/2026.*01\/2027/);
    expect(dialogo).toHaveTextContent(/metas ausentes/);
    await user.click(within(dialogo).getByRole("button", { name: "Cancelar" }));
    expect(api.put).not.toHaveBeenCalled();
  });

  it("trava o mês e o segundo clique até receber as quantidades conferidas", async () => {
    let concluir!: (valor: { data: typeof copia }) => void;
    api.put.mockReturnValueOnce(new Promise((resolve) => { concluir = resolve; }));
    const user = abrir();
    await screen.findByRole("button", { name: "Definir meta" });
    await user.click(screen.getByRole("button", { name: "Copiar metas do mês anterior" }));
    const botao = within(await screen.findByRole("alertdialog")).getByRole("button", { name: "Confirmar cópia" });
    fireEvent.click(botao);
    fireEvent.click(botao);
    await waitFor(() => expect(api.put).toHaveBeenCalledTimes(1));
    expect(screen.getByTestId("orcamento-mes")).toBeDisabled();
    expect(botao).toBeDisabled();
    expect(api.put).toHaveBeenCalledWith(
      caminho, { from_month: "2026-10", to_month: "2026-11" }, { retryOn503: false },
    );
    concluir({ data: copia });
    await screen.findByText(/Metas copiadas 3.*Metas já existentes 2/);
    expect(screen.getByTestId("orcamento-mes")).toBeEnabled();
    expect(screen.queryByRole("alertdialog")).toBeNull();
  });

  it.each([
    { from_month: "2026-09-01" }, { to_month: "2026-12-01" },
    { copiados: -1 }, { copiados: 6 }, { copiados: "3" }, { total_origem: undefined }, { total_origem: 1001 },
  ])("não anuncia cópia com recibo inconsistente em %j", async (mudanca) => {
    api.put.mockResolvedValue({ data: { ...copia, ...mudanca } });
    await confirmarCopia();
    expect(await screen.findByRole("alert")).toHaveTextContent(/confirmar a cópia/);
    expect(screen.queryByText(/Metas copiadas/)).toBeNull();
    expect(api.put).toHaveBeenCalledTimes(1);
  });
});
