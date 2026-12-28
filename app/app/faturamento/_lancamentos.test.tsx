import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { ApiError } from "@/lib/api/types";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { contexto } from "@/tests/helpers/identidade-aba";

vi.mock("@/hooks/auth/AuthProvider", () => import("@/tests/helpers/identidade-aba"));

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

function abrirCaixa(listar: () => Promise<Lancamento[]> = async () => [pendente], moeda = "BRL") {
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
      <Faturamento moedaDaOrg={moeda} podeLancar moduloOperacoesAtivo />
    </QueryClientProvider>,
  );
}

async function prepararLancamento(moeda = "BRL") {
  abrirCaixa(undefined, moeda);
  await screen.findByText(moeda === "USD" ? "Conta em dólares" : "Conta de teste");
  fireEvent.change(screen.getByTestId("lancamento-conta"), { target: { value: moeda === "USD" ? "c2" : "c1" } });
  fireEvent.change(screen.getByTestId("lancamento-descricao"), { target: { value: "Aluguel sintético" } });
  fireEvent.change(screen.getByTestId("lancamento-valor"), { target: { value: "125,50" } });
  return screen.getByTestId<HTMLButtonElement>("incluir-lancamento");
}

const reciboDoCaixa = (corpo: unknown, currency = "BRL") => ({
  data: { ...(corpo as object), currency, id: "00000000-0000-4000-8000-000000000001" },
});

describe("Caixa e obrigações", () => {
  beforeEach(() => {
    vi.resetAllMocks();
  });

  it("exibe a lista mesmo sem empresa disponível para gravar", async () => {
    contexto.empresa = 0;
    const botao = await prepararLancamento();
    expect(await screen.findByText("Contabilidade de teste")).toBeTruthy();
    expect(botao.disabled).toBe(true);
    fireEvent.submit(botao.form!);
    expect(apiClient.post).not.toHaveBeenCalled();
  });

  it("avisa se a aba não puder guardar o pedido, sem perder a trava em memória", async () => {
    const falha = vi.fn(() => { throw new Error("Quota atingida"); });
    vi.stubGlobal("sessionStorage", { getItem: () => null, setItem: falha });
    try {
      const botao = await prepararLancamento();
      vi.mocked(apiClient.post).mockRejectedValueOnce(new ApiError(503, "indisponivel", undefined, "local"));
      await act(async () => { fireEvent.click(botao); });
      expect(falha).toHaveBeenCalledWith(expect.stringMatching(/^helena:intencao:/), expect.any(String));
      expect(await screen.findByText(/Não recarregue a página/)).toBeTruthy();
      expect(botao.disabled).toBe(true);
      fireEvent.submit(botao.form!);
      expect(apiClient.post).toHaveBeenCalledTimes(1);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it.each(["BRL", "USD"])("protege do envio duplicado e concilia %s antes de limpar", async (moeda) => {
    const botao = await prepararLancamento(moeda);
    vi.mocked(apiClient.post).mockImplementation(async (_url, corpo) => reciboDoCaixa(corpo, moeda));
    await act(async () => {
      fireEvent.submit(botao.form!);
      fireEvent.submit(botao.form!);
    });
    await waitFor(() => expect(screen.queryByDisplayValue("Aluguel sintético")).toBeNull());
    expect(apiClient.post).toHaveBeenCalledTimes(1);
    expect(apiClient.post).toHaveBeenCalledWith("/api/v1/financeiro/lancamentos",
      expect.objectContaining({ amount_cents: 12550, direction: "out" }),
      expect.objectContaining({ retryOn503: false, idempotencyKey: expect.stringMatching(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i) }));
  });

  it.each(["503", "sem recibo", "moeda divergente", "valor divergente"])(
    "mantém o lançamento e pede conferência antes da repetição em %s",
    async (caso) => {
      const user = userEvent.setup();
      const botao = await prepararLancamento();
      vi.mocked(apiClient.post).mockImplementationOnce(async (_url, corpo) => {
        if (caso === "503") throw new ApiError(503, "service_unavailable", undefined, "local");
        if (caso === "sem recibo") return { data: null };
        if (caso === "moeda divergente") return reciboDoCaixa(corpo, "USD");
        return reciboDoCaixa({ ...(corpo as object), amount_cents: 1 });
      });
      botao.focus();
      await user.keyboard("{Enter}");
      await waitFor(() => expect(apiClient.post).toHaveBeenCalledTimes(1));
      expect((await screen.findByRole("alert")).textContent).toContain("Confira os lançamentos");
      expect(screen.getByDisplayValue("Aluguel sintético")).toBeTruthy();
      expect(screen.getByDisplayValue("125,50")).toBeTruthy();
      expect(botao.disabled).toBe(true);
      fireEvent.submit(botao.form!);
      expect(apiClient.post).toHaveBeenCalledTimes(1);
      expect(document.activeElement).toBe(screen.getByRole("alert"));
      await user.tab();
      expect(document.activeElement).toBe(screen.getByRole("button", { name: "Conferi a lista" }));
      await user.keyboard("{Enter}");
      expect(botao.disabled).toBe(false);
      expect(document.activeElement).toBe(botao);
      expect(apiClient.post).toHaveBeenCalledTimes(1);
    },
  );

  it("permite corrigir uma recusa 422 sem exigir reconciliação", async () => {
    const botao = await prepararLancamento();
    vi.mocked(apiClient.post).mockRejectedValueOnce(new ApiError(422, "validation_failed", undefined, "local"));
    fireEvent.click(botao);
    await waitFor(() => expect(showApiError).toHaveBeenCalledTimes(1));
    expect(screen.queryByText("Conferi a lista")).toBeNull();
    expect(botao.disabled).toBe(false);
    expect(screen.getByDisplayValue("125,50")).toBeTruthy();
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
