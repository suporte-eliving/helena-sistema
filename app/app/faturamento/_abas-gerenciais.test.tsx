import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/hooks/auth/AuthProvider", () => import("@/tests/helpers/identidade-aba"));
vi.mock("@/lib/api/client", () => ({
  apiClient: { get: vi.fn(), post: vi.fn(), patch: vi.fn(), delete: vi.fn() },
}));
vi.mock("@/components/feedback/ApiErrorToast", () => ({ showApiError: vi.fn() }));
vi.mock("@/hooks/i18n/useT", () => ({ useT: () => (s: string) => s }));

import { Faturamento } from "@/app/app/faturamento/_client";
import { apiClient } from "@/lib/api/client";

describe("Faturamento — abas gerenciais (DRE, Orçamento e Fluxo Projetado)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(apiClient.get).mockImplementation(async (url: string) => {
      if (url.startsWith("/api/v1/reports/financeiro/dre")) {
        return {
          data: {
            de: "2026-11-01",
            ate: "2026-11-30",
            regime: "competencia",
            por_moeda: {
              BRL: {
                receita_bruta_cents: 100000,
                deducoes_impostos_cents: 10000,
                receita_liquida_cents: 90000,
                custos_variaveis_cents: 20000,
                margem_contribuicao_cents: 70000,
                despesas_pessoal_cents: 5000,
                despesas_comerciais_cents: 15000,
                despesas_fixas_cents: 10000,
                ebitda_cents: 40000,
                resultado_financeiro_cents: -2000,
                impostos_lucro_cents: 0,
                lucro_liquido_cents: 38000,
                investimentos_societario_cents: 0,
                geracao_caixa_liquida_cents: 38000,
                sem_plano_qtd: 2,
                sem_plano_cents: 8500,
                por_plano: [
                  {
                    account_plan_id: "p1",
                    code: "1.01",
                    name: "Vendas recorrentes",
                    dre_group: "receita_bruta",
                    sem_plano: false,
                    quantidade: 2,
                    total_cents: 100000,
                  },
                ],
              },
            },
          },
        };
      }
      if (url.startsWith("/api/v1/reports/financeiro/orcamento")) {
        return {
          data: {
            mes: "2026-11",
            por_moeda: {
              BRL: {
                orcado_entradas_cents: 100000,
                realizado_entradas_cents: 110000,
                pago_entradas_cents: 110000,
                orcado_saidas_cents: 40000,
                realizado_saidas_cents: 35000,
                pago_saidas_cents: 35000,
                sem_plano_qtd: 0,
                sem_plano_cents: 0,
                linhas: [
                  {
                    account_plan_id: "p1",
                    code: "1.01",
                    name: "Vendas recorrentes",
                    direction: "in",
                    dre_group: "receita_bruta",
                    budget_id: "b1",
                    budget_cents: 100000,
                    paid_cents: 110000,
                    pending_cents: 0,
                    realized_cents: 110000,
                    notes: null,
                  },
                ],
              },
            },
          },
        };
      }
      if (url.startsWith("/api/v1/reports/financeiro/fluxo-projetado")) {
        return {
          data: {
            hoje: "2026-11-06",
            ate: "2026-12-06",
            dias: 30,
            por_moeda: {
              BRL: {
                saldo_atual_cents: 250000,
                entradas_previstas_cents: 80000,
                saidas_previstas_cents: 30000,
                saldo_final_projetado_cents: 300000,
                menor_saldo_projetado_cents: 220000,
                data_menor_saldo: "2026-11-15",
                vencidas_receber_cents: 0,
                vencidas_pagar_cents: 0,
                vencidas_qtd: 0,
                contas: [{ id: "c1", name: "Conta Principal", kind: "checking", saldo_atual_cents: 250000 }],
                proximos_eventos: [],
                serie_diaria: [
                  {
                    dia: "2026-11-06",
                    entradas_cents: 80000,
                    saidas_cents: 30000,
                    saldo_projetado_cents: 300000,
                  },
                ],
              },
            },
          },
        };
      }
      if (url.startsWith("/api/v1/financeiro/payment-webhooks")) {
        return {
          data: {
            endpoints: [
              {
                id: "ep1",
                name: "PagSeguro — Checkout",
                gateway_provider: "pagseguro",
                path_token: "ps_token",
                webhook_url: "https://app.exemplo.com/api/v1/webhooks/payment/ps_token",
                account_id: "c1",
                pipeline_id: null,
                won_stage_id: null,
                send_welcome_whatsapp: true,
                welcome_template: null,
                is_active: true,
                has_secret: false,
                events_processed: 3,
                last_event_at: null,
              },
            ],
            recentReceipts: [],
            accounts: [{ id: "c1", name: "Conta Principal", currency: "BRL" }],
            pipelines: [],
            wonStages: [],
          },
        };
      }
      if (url.startsWith("/api/v1/reports/financeiro")) {
        return {
          data: {
            de: "2026-11-01",
            ate: "2026-11-30",
            entradas_cents: 100000,
            saidas_cents: 20000,
            saldo_cents: 80000,
            comandas_finalizadas: 0,
            comandas_estornadas: 0,
            faturado_cents: 0,
            ticket_medio_cents: 0,
            por_forma: [],
            por_profissional: [],
            por_servico: [],
            por_cliente: [],
            por_moeda: {},
          },
        };
      }
      return { data: [] };
    });
  });

  it("classifica só a moeda e o regime da DRE e mantém o período ao voltar", async () => {
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={qc}>
        <Faturamento podeLancar orgIdGateways="empresa-a" moedaDaOrg="EUR" />
      </QueryClientProvider>,
    );
    fireEvent.change(screen.getByTestId("periodo-de"), { target: { value: "2026-11-01" } });
    fireEvent.change(screen.getByTestId("periodo-ate"), { target: { value: "2026-11-30" } });
    fireEvent.click(screen.getByTestId("aba-btn-dre"));
    fireEvent.click(screen.getByTestId("dre-regime-caixa"));
    fireEvent.click(await screen.findByRole("button", { name: "Classificar lançamentos" }));
    const cartao = await screen.findByTestId("recorte-dre");
    expect(cartao).toHaveTextContent("BRL");
    expect(cartao).toHaveTextContent("Caixa");
    expect(apiClient.get).toHaveBeenCalledWith(
      "/api/v1/financeiro/lancamentos?de=2026-11-01&ate=2026-11-30&sem_plano=1&regime=caixa&moeda=BRL",
      { headers: { "X-Org-Da-Aba": "empresa-a" } },
    );
    expect(await screen.findByText("Nenhuma pendência para classificar neste período.")).toBeVisible();
    expect(screen.queryByText("Lançamentos do período")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Voltar à DRE" }));
    expect(screen.getByTestId("periodo-de")).toHaveValue("2026-11-01");
    expect(screen.getByTestId("periodo-ate")).toHaveValue("2026-11-30");
    expect(screen.getByTestId("dre-regime-caixa")).toHaveAttribute("aria-pressed", "true");
    fireEvent.click(await screen.findByRole("button", { name: "Classificar lançamentos" }));
    fireEvent.click(screen.getByRole("button", { name: "Ver todos os lançamentos" }));
    expect(screen.queryByTestId("recorte-dre")).toBeNull();
    expect(await screen.findByText("Lançamentos do período")).toBeVisible();
  });

  it("interrompe a consulta e oculta valores quando uma data é apagada ou invertida", async () => {
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={qc}>
        <Faturamento podeLancar={false} moedaDaOrg="BRL" orgIdGateways="empresa-b" />
      </QueryClientProvider>,
    );
    await screen.findByText("Lançamentos do período");
    vi.mocked(apiClient.get).mockClear();
    fireEvent.change(screen.getByTestId("periodo-ate"), { target: { value: "" } });
    expect(screen.getByRole("alert")).toHaveTextContent("Preencha as duas datas");
    expect(screen.queryByText("Lançamentos do período")).toBeNull();
    fireEvent.click(screen.getByTestId("aba-btn-dre"));
    expect(screen.queryByTestId("aba-dre-gerencial")).toBeNull();
    fireEvent.change(screen.getByTestId("periodo-de"), { target: { value: "2026-11-10" } });
    fireEvent.change(screen.getByTestId("periodo-ate"), { target: { value: "2026-11-01" } });
    expect(screen.getByRole("alert")).toHaveTextContent("A data inicial é depois da final.");
    expect(apiClient.get).not.toHaveBeenCalled();
    fireEvent.change(screen.getByTestId("periodo-ate"), { target: { value: "2026-11-30" } });
    expect(await screen.findByRole("button", { name: "Ver lançamentos sem plano" })).toBeVisible();
    expect(apiClient.get).toHaveBeenCalledWith(
      "/api/v1/reports/financeiro/dre?de=2026-11-10&ate=2026-11-30&regime=competencia",
      { headers: { "X-Org-Da-Aba": "empresa-b" } },
    );
  });

  it("navega entre Visão Geral, DRE Gerencial, Orçamento e Fluxo de Caixa Projetado", async () => {
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={qc}>
        <Faturamento podeLancar={true} acessoGateways="gestao" moedaDaOrg="BRL" />
      </QueryClientProvider>,
    );

    expect(screen.getByTestId("aba-btn-visao-geral")).toBeInTheDocument();
    expect(screen.getByTestId("aba-btn-dre")).toBeInTheDocument();
    expect(screen.getByTestId("aba-btn-orcamento")).toBeInTheDocument();
    expect(screen.getByTestId("aba-btn-fluxo-projetado")).toBeInTheDocument();
    expect(screen.getByTestId("aba-btn-gateways-pagamento")).toBeInTheDocument();

    fireEvent.click(screen.getByTestId("aba-btn-dre"));
    expect(await screen.findByTestId("aba-dre-gerencial")).toBeInTheDocument();
    expect((await screen.findAllByText("EBITDA")).length).toBeGreaterThan(0);

    fireEvent.click(screen.getByTestId("aba-btn-orcamento"));
    expect((await screen.findAllByText(/Vendas recorrentes/i)).length).toBeGreaterThan(0);

    fireEvent.click(screen.getByTestId("aba-btn-fluxo-projetado"));
    expect((await screen.findAllByText(/Conta Principal/i)).length).toBeGreaterThan(0);

    fireEvent.click(screen.getByTestId("aba-btn-gateways-pagamento"));
    expect(await screen.findByTestId("aba-gateways-pagamento")).toBeInTheDocument();
    expect((await screen.findAllByText(/PagSeguro — Checkout/i)).length).toBeGreaterThan(0);
  });

  it("formata datas do Fluxo de Caixa Projetado em DD/MM/AAAA sem expor ISO cru", async () => {
    vi.mocked(apiClient.get).mockImplementation(async (url: string) => {
      if (url.startsWith("/api/v1/reports/financeiro/fluxo-projetado")) {
        return {
          data: {
            hoje: "2026-12-07",
            ate: "2027-01-06",
            dias: 30,
            por_moeda: {
              BRL: {
                saldo_atual_cents: -10000,
                entradas_previstas_cents: 0,
                saidas_previstas_cents: 5000,
                saldo_final_projetado_cents: -15000,
                menor_saldo_projetado_cents: -15000,
                data_menor_saldo: "2026-12-07",
                vencidas_receber_cents: 0,
                vencidas_pagar_cents: 0,
                vencidas_qtd: 0,
                contas: [{ id: "c1", name: "Conta Principal", kind: "checking", saldo_atual_cents: -10000 }],
                proximos_eventos: [
                  {
                    vencimento: "2026-12-15",
                    titulo: "Aluguel mensal",
                    direction: "out",
                    amount_cents: 5000,
                    origem: "recurring_forecast",
                  },
                ],
                serie_diaria: [
                  { dia: "2026-12-07", entradas_cents: 0, saidas_cents: 0, saldo_projetado_cents: -10000 },
                  { dia: "2027-01-06", entradas_cents: 0, saidas_cents: 5000, saldo_projetado_cents: -15000 },
                ],
              },
            },
          },
        };
      }
      return { data: [] };
    });

    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={qc}>
        <Faturamento podeLancar={false} moedaDaOrg="BRL" />
      </QueryClientProvider>,
    );

    fireEvent.click(screen.getByTestId("aba-btn-fluxo-projetado"));
    expect((await screen.findAllByText(/07\/12\/2026/)).length).toBeGreaterThanOrEqual(2);
    expect(screen.getByText(/06\/01\/2027/)).toBeInTheDocument();
    expect(screen.getByText("15/12/2026")).toBeInTheDocument();
    expect(document.body.textContent).not.toContain("2026-12-07");
    expect(document.body.textContent).not.toContain("2026-12-15");
    expect(document.body.textContent).not.toContain("2027-01-06");
  });

  it.each([false, true])("não consulta gateways sem permissão, inclusive com podeLancar=%s", (podeLancar) => {
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={qc}>
        <Faturamento podeLancar={podeLancar} moedaDaOrg="BRL" />
      </QueryClientProvider>,
    );
    expect(screen.queryByTestId("aba-btn-gateways-pagamento")).toBeNull();
    expect(vi.mocked(apiClient.get).mock.calls.some(([url]) => url.includes("payment-webhooks"))).toBe(false);
  });

  it("preserva somente leitura e retira o painel se a permissão deixar de existir", async () => {
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const tela = (leitura: boolean) => (
      <QueryClientProvider client={qc}>
        <Faturamento podeLancar acessoGateways={leitura ? "leitura" : null} moedaDaOrg="BRL" />
      </QueryClientProvider>
    );
    const { rerender } = render(tela(true));
    fireEvent.click(screen.getByTestId("aba-btn-gateways-pagamento"));
    expect(await screen.findByText("PagSeguro — Checkout")).toBeInTheDocument();
    expect(screen.queryByTestId("btn-novo-gateway-pagamento")).toBeNull();
    expect(screen.queryByRole("button", { name: /Pausar gateway|Remover gateway/ })).toBeNull();
    rerender(tela(false));
    expect(screen.queryByTestId("aba-btn-gateways-pagamento")).toBeNull();
    expect(screen.queryByTestId("aba-gateways-pagamento")).toBeNull();
    expect(screen.getByTestId("aba-btn-visao-geral")).toHaveAttribute("aria-pressed", "true");
  });
});
