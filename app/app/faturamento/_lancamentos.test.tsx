import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/api/client", () => ({
  apiClient: { get: vi.fn(), post: vi.fn(), patch: vi.fn(), delete: vi.fn() },
}));
vi.mock("@/components/feedback/ApiErrorToast", () => ({ showApiError: vi.fn() }));
vi.mock("@/hooks/i18n/useT", () => ({ useT: () => (s: string) => s }));

import { showApiError } from "@/components/feedback/ApiErrorToast";
import { apiClient } from "@/lib/api/client";

import { Faturamento } from "./_client";
import type { Lancamento } from "./_lancamentos";

const pendente: Lancamento = {
  id: "lanc-1",
  direction: "out",
  amount_cents: 13500,
  currency: "BRL",
  description: "Contabilidade de teste",
  entry_date: "2026-12-03",
  status: "pending",
  origin: "manual",
};

function abrirCaixa(listar: () => Promise<Lancamento[]> = async () => [pendente]) {
  vi.mocked(apiClient.get).mockImplementation(async (url: string) => {
    if (url.startsWith("/api/v1/financeiro/lancamentos?")) return { data: await listar() };
    if (url.endsWith("/catalogo/contas")) return { data: [
      { id: "c1", name: "Conta de teste", currency: "BRL", is_active: true },
      { id: "c2", name: "Conta em dólares", currency: "USD", is_active: true },
      { id: "c3", name: "Conta arquivada", currency: "BRL", is_active: false },
    ] };
    if (url.startsWith("/api/v1/reports/financeiro?")) {
      return {
        data: {
          entradas_cents: 0,
          saidas_cents: 0,
          saldo_cents: 0,
          comandas_finalizadas: 0,
          comandas_estornadas: 0,
          faturado_cents: 0,
          ticket_medio_cents: 0,
          por_forma: [],
          por_profissional: [],
          por_servico: [],
          por_cliente: [],
        },
      };
    }
    return { data: [] };
  });
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={qc}>
      <Faturamento moedaDaOrg="BRL" podeLancar moduloOperacoesAtivo />
    </QueryClientProvider>,
  );
}

describe("Caixa e obrigações", () => {
  beforeEach(() => {
    vi.resetAllMocks();
  });

  it("diferencia carregamento, erro recuperável e período realmente vazio", async () => {
    const listar = vi.fn().mockRejectedValueOnce(new Error("sem rede")).mockResolvedValueOnce([]);
    abrirCaixa(listar);
    expect(screen.getByText("Carregando dados…")).toBeTruthy();
    expect(screen.queryByText("Nenhum lançamento no período.")).toBeNull();
    const alerta = await screen.findByRole("alert");
    expect(alerta.textContent).toContain("Não foi possível carregar os dados.");
    expect(screen.queryByText("Nenhum lançamento no período.")).toBeNull();
    fireEvent.click(within(alerta).getByText("Tentar novamente"));
    expect(await screen.findByText("Nenhum lançamento no período.")).toBeTruthy();
    expect(listar).toHaveBeenCalledTimes(2);
  });

  it("oferece somente contas ativas na moeda da organização", async () => {
    abrirCaixa();
    await screen.findByText("Conta de teste");
    expect(screen.queryByText("Conta em dólares")).toBeNull();
    expect(screen.queryByText("Conta arquivada")).toBeNull();
  });

  it("mantém a descrição e o valor do lançamento quando a gravação falha", async () => {
    vi.mocked(apiClient.post).mockRejectedValueOnce(new Error("falhou"));
    abrirCaixa();
    await screen.findByText("Conta de teste");
    fireEvent.change(screen.getByTestId("lancamento-conta"), { target: { value: "c1" } });
    fireEvent.change(screen.getByTestId("lancamento-descricao"), {
      target: { value: "Aluguel do mês" },
    });
    fireEvent.change(screen.getByTestId("lancamento-valor"), { target: { value: "900,00" } });
    fireEvent.click(screen.getByTestId("incluir-lancamento"));
    await waitFor(() => expect(showApiError).toHaveBeenCalledTimes(1));
    expect(screen.getByDisplayValue("Aluguel do mês")).toBeTruthy();
    expect(screen.getByDisplayValue("900,00")).toBeTruthy();
  });

  it("encaminha uma obrigação vinculada para o ERP sem permitir baixa ou remoção avulsa", async () => {
    abrirCaixa(async () => [{ ...pendente, vinculado_obrigacao: true }]);
    const link = await screen.findByRole("link", { name: "Obrigações e Impostos" });
    expect(link.getAttribute("href")).toBe("/app/operacoes?aba=obrigacoes");
    expect(screen.queryByTestId("pagar-lanc-1")).toBeNull();
    expect(screen.queryByRole("button", { name: "Remover lançamento" })).toBeNull();
  });

  it.each([
    ["Remover lançamento", "Remover", "delete"],
    ["Pagar", "Confirmar", "patch"],
  ] as const)(
    "solicita confirmação com valor e evita duplicar a ação %s",
    async (acao, botao, metodo) => {
      abrirCaixa();
      const origem = await screen.findByRole("button", { name: acao });
      fireEvent.click(origem);
      const primeira = await screen.findByRole("alertdialog");
      expect(primeira.textContent).toContain("Contabilidade de teste");
      expect(primeira.textContent).toContain("135,00");
      fireEvent.click(within(primeira).getByText("Cancelar"));
      expect(apiClient[metodo]).not.toHaveBeenCalled();
      fireEvent.click(origem);
      const dialogo = await screen.findByRole("alertdialog");
      const confirmar = within(dialogo).getByText(botao);
      fireEvent.click(confirmar);
      fireEvent.click(confirmar);
      await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
      expect(apiClient[metodo]).toHaveBeenCalledTimes(1);
      expect(vi.mocked(apiClient[metodo]).mock.calls[0]?.[0]).toBe(
        "/api/v1/financeiro/lancamentos/lanc-1",
      );
    },
  );
});
