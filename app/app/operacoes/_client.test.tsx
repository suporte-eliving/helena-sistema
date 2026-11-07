import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/api/client", () => ({
  apiClient: { get: vi.fn(), post: vi.fn(), patch: vi.fn(), delete: vi.fn() },
}));
vi.mock("@/components/feedback/ApiErrorToast", () => ({ showApiError: vi.fn() }));
vi.mock("@/hooks/i18n/useT", () => ({ useT: () => (s: string) => s }));

import { ListaDeLancamentos } from "@/app/app/faturamento/_lancamentos";
import { OperacoesClient } from "@/app/app/operacoes/_client";
import { apiClient } from "@/lib/api/client";

describe("OperacoesClient e integração de fornecedores no caixa", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(apiClient.get).mockImplementation(async (url: string) => {
      if (url === "/api/v1/operacoes/resumo") {
        return {
          data: {
            hoje: "2026-11-06",
            atencao: {
              obrigacoes_vencidas: 1,
              obrigacoes_proximos_7d: 2,
              contratos_renovacao: 1,
              ativos_expirando_15d: 0,
              entregas_atrasadas: 1,
              total_alertas: 5,
              itens_criticos: [
                {
                  aba: "obrigacoes",
                  id: "ob-1",
                  titulo: "DAS Simples Nacional",
                  detalhe: "pendente",
                  data_referencia: "2026-11-05",
                  severidade: "critico",
                },
              ],
            },
            contagens: {
              fornecedores_ativos: 1,
              obrigacoes_abertas: 3,
              contratos_ativos: 1,
              ativos_ativos: 0,
              entregas_em_aberto: 1,
              socios_ativos: 2,
              participacao_societaria_pct: 100,
              atos_vigentes: 1,
            },
            fornecedores_opcoes: [{ id: "sup-1", legal_name: "Contabilidade Alfa" }],
            contas_financeiras: [{ id: "acc-1", name: "Conta Principal", currency: "BRL" }],
            planos_saida: [{ id: "pl-1", name: "Impostos sobre Receita" }],
          },
        };
      }
      if (url === "/api/v1/operacoes/fornecedores") {
        return {
          data: [
            {
              id: "sup-1",
              legal_name: "Contabilidade Alfa",
              trade_name: null,
              tax_id: "12.345.678/0001-90",
              category: "Contabilidade",
              email: null,
              phone: null,
              pix_key: "pix@alfa.com.br",
              is_active: true,
            },
          ],
        };
      }
      if (url === "/api/v1/operacoes/obrigacoes") {
        return {
          data: [
            {
              id: "ob-1",
              title: "DAS Simples Nacional",
              obligation_type: "imposto",
              competence_month: "2026-10-01",
              due_date: "2026-11-20",
              amount_cents: 125000,
              currency: "BRL",
              status: "pendente",
              document_code: null,
              supplier_id: "sup-1",
              account_plan_id: "pl-1",
              financial_entry_id: null,
            },
          ],
        };
      }
      if (url === "/api/v1/operacoes/socios") {
        return {
          data: [
            {
              id: "soc-1",
              full_name: "Helena Sirlene",
              partner_role: "socio_administrador",
              tax_id: null,
              equity_percent: 100,
              pro_labore_cents: 500000,
              currency: "BRL",
              voting_rights: true,
              is_active: true,
            },
          ],
        };
      }
      if (url === "/api/v1/operacoes/atos-societarios") {
        return {
          data: [
            {
              id: "ato-1",
              decision_code: "DEC-023",
              act_type: "decisao_executiva",
              title: "Diretrizes Oficiais de Marca e Personagens",
              summary: "Aprovação dos 4 pilares de IA.",
              effective_date: "2026-11-01",
              status: "vigente",
            },
          ],
        };
      }
      return { data: [] };
    });
  });

  it("exibe faixa de atenção imediata, fornecedores, obrigações e governa acesso societário", async () => {
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={qc}>
        <OperacoesClient moedaPadrao="BRL" podeGerenciar={true} podeSocietario={false} />
      </QueryClientProvider>,
    );

    expect(await screen.findByText("Contabilidade Alfa")).toBeTruthy();
    expect(await screen.findByText("5 alerta(s) ativo(s)")).toBeTruthy();

    fireEvent.click(screen.getByTestId("aba-operacoes-obrigacoes"));
    expect(await screen.findByText("Pagar no caixa")).toBeTruthy();

    fireEvent.click(screen.getByTestId("aba-operacoes-societario"));
    expect(await screen.findByText("Helena Sirlene")).toBeTruthy();
    expect(await screen.findByText("DEC-023")).toBeTruthy();
    // Sem podeSocietario (manager), não exibe botão de registrar decisão
    expect(screen.queryByText("Registrar decisão")).toBeNull();
  });

  it("exibe seletor opcional de fornecedor nos lançamentos de saída quando há fornecedores ativos", () => {
    const onCriar = vi.fn();
    render(
      <ListaDeLancamentos
        lancamentos={[
          {
            id: "l-1",
            direction: "out",
            amount_cents: 45000,
            currency: "BRL",
            description: "Honorários contábeis",
            entry_date: "2026-11-06",
            status: "paid",
            origin: "manual",
            supplier_id: "sup-1",
          },
        ]}
        contas={[{ id: "acc-1", name: "Banco Inter" }]}
        fornecedores={[{ id: "sup-1", legal_name: "Contabilidade Alfa" }]}
        moeda="BRL"
        podeLancar={true}
        onCriar={onCriar}
        onPagar={vi.fn()}
        onRemover={vi.fn()}
      />,
    );

    expect(screen.getByTestId("lancamento-fornecedor")).toBeTruthy();
    // Quando muda para entrada ("in"), esconde o seletor de fornecedor
    fireEvent.change(screen.getByTestId("lancamento-direcao"), { target: { value: "in" } });
    expect(screen.queryByTestId("lancamento-fornecedor")).toBeNull();
  });
});

