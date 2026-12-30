import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/hooks/auth/AuthProvider", () => import("@/tests/helpers/identidade-aba"));
vi.mock("@/lib/api/client", () => ({
  apiClient: { get: vi.fn(), post: vi.fn(), patch: vi.fn(), delete: vi.fn() },
}));
vi.mock("@/components/feedback/ApiErrorToast", () => ({ showApiError: vi.fn() }));
vi.mock("@/hooks/i18n/useT", () => ({ useT: () => (s: string) => s }));

import { ListaDeLancamentos } from "@/app/app/faturamento/_lancamentos";
import { OperacoesClient } from "@/app/app/operacoes/_client";
import { showApiError } from "@/components/feedback/ApiErrorToast";
import { apiClient } from "@/lib/api/client";

function abrirOperacoes() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={qc}>
      <OperacoesClient moedaPadrao="BRL" podeGerenciar={true} podeSocietario={false} />
    </QueryClientProvider>,
  );
  return qc;
}

describe("OperacoesClient e integração de fornecedores no caixa", () => {
  beforeEach(() => {
    vi.resetAllMocks();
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
    abrirOperacoes();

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

  it("mantém uma única ação por fornecedor no cartão móvel e na tabela", async () => {
    abrirOperacoes();
    const tabela = await screen.findByRole("table", { name: "Fornecedores" });
    const contato = within(tabela).getByText("Contabilidade Alfa");
    const linha = contato.closest("tr")!;
    expect(linha.classList.contains("max-md:grid")).toBe(true);
    expect(within(tabela).getByRole("columnheader", { name: "CNPJ / CPF" })).toBeTruthy();
    expect(within(linha).getByText("12.345.678/0001-90")).toBeTruthy();
    expect(
      within(linha).getByText("pix@alfa.com.br").classList.contains("max-md:wrap-anywhere"),
    ).toBe(true);
    const acao = within(linha).getByRole("button", { name: "Remover" });
    expect(acao.getAttribute("aria-describedby")).toBe(contato.id);
    expect(acao.classList.contains("max-md:min-h-11")).toBe(true);
  });

  it("abre a aba de obrigações ao receber o atalho do caixa", async () => {
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={qc}>
        <OperacoesClient
          abaInicial="obrigacoes"
          moedaPadrao="BRL"
          podeGerenciar
          podeSocietario={false}
        />
      </QueryClientProvider>,
    );
    expect(await screen.findByText("Pagar no caixa")).toBeTruthy();
    expect(screen.getByTestId("aba-operacoes-obrigacoes").getAttribute("aria-pressed")).toBe(
      "true",
    );
  });

  it("distingue carregamento, erro e sucesso do resumo sem exibir um falso sinal verde", async () => {
    vi.mocked(apiClient.get).mockRejectedValueOnce(new Error("resumo indisponível"));
    abrirOperacoes();
    expect(screen.getAllByRole("status")).toHaveLength(2);
    expect(screen.queryByText("Operação em dia")).toBeNull();
    const aviso = await screen.findByRole("alert");
    expect(aviso.textContent).toContain("Faixa de Atenção Imediata");
    expect(screen.queryByText("Operação em dia")).toBeNull();
    expect(await screen.findByText("Contabilidade Alfa")).toBeTruthy();
    fireEvent.click(within(aviso).getByText("Tentar novamente"));
    expect(await screen.findByText("5 alerta(s) ativo(s)")).toBeTruthy();
  });

  it("permite recuperar a lista sem confundir falha com ausência de fornecedores", async () => {
    const get = vi.mocked(apiClient.get);
    const responder = get.getMockImplementation()!;
    get.mockImplementationOnce(responder).mockRejectedValueOnce(new Error("lista indisponível"));
    abrirOperacoes();
    const aviso = await screen.findByRole("alert");
    expect(aviso.textContent).toContain("Fornecedores");
    expect(screen.queryByText("Nenhum fornecedor cadastrado.")).toBeNull();
    fireEvent.click(within(aviso).getByText("Tentar novamente"));
    expect(await screen.findByText("Contabilidade Alfa")).toBeTruthy();
  });

  it("preserva o rascunho quando o cadastro falha e limpa apenas após sucesso", async () => {
    vi.mocked(apiClient.post).mockRejectedValueOnce(new Error("cadastro recusado"));
    abrirOperacoes();
    const nome = await screen.findByLabelText("Razão social / Nome");
    fireEvent.change(nome, { target: { value: "Fornecedor de teste" } });
    fireEvent.click(screen.getByText("Salvar fornecedor"));
    await waitFor(() => expect(showApiError).toHaveBeenCalledTimes(1));
    expect(screen.getByDisplayValue("Fornecedor de teste")).toBe(nome);
    fireEvent.click(screen.getByText("Salvar fornecedor"));
    await waitFor(() => expect((nome as HTMLInputElement).value).toBe(""));
    expect(apiClient.post).toHaveBeenCalledTimes(2);
  });

  it("identifica o registro na confirmação e só remove uma vez após consentimento", async () => {
    let concluir!: () => void;
    vi.mocked(apiClient.delete).mockReturnValueOnce(
      new Promise<void>((resolve) => {
        concluir = resolve;
      }),
    );
    abrirOperacoes();
    const remover = await screen.findByRole("button", { name: "Remover" });
    fireEvent.click(remover);
    const primeiro = await screen.findByRole("alertdialog");
    expect(primeiro.textContent).toContain("Contabilidade Alfa");
    fireEvent.click(within(primeiro).getByText("Cancelar"));
    expect(apiClient.delete).not.toHaveBeenCalled();
    fireEvent.click(remover);
    const dialogo = await screen.findByRole("alertdialog");
    const confirmar = within(dialogo).getByText("Remover");
    fireEvent.click(confirmar);
    fireEvent.click(confirmar);
    expect(apiClient.delete).toHaveBeenCalledTimes(1);
    expect(apiClient.delete).toHaveBeenCalledWith("/api/v1/operacoes/fornecedores/sup-1");
    concluir();
    await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
  });

  it.each([
    ["Provisionar", false],
    ["Pagar no caixa", true],
  ] as const)("confirma valor e conta ao escolher %s e atualiza o caixa", async (acao, pagar) => {
    const qc = abrirOperacoes();
    const invalidar = vi.spyOn(qc, "invalidateQueries");
    fireEvent.click(screen.getByTestId("aba-operacoes-obrigacoes"));
    fireEvent.click(await screen.findByRole("button", { name: acao }));
    const dialogo = await screen.findByRole("alertdialog");
    expect(dialogo.textContent).toContain("DAS Simples Nacional");
    expect(dialogo.textContent).toContain("1.250,00");
    expect(dialogo.textContent).toContain("Conta Principal");
    expect(apiClient.post).not.toHaveBeenCalled();
    const confirmar = within(dialogo).getByText("Confirmar");
    fireEvent.click(confirmar);
    fireEvent.click(confirmar);
    expect(apiClient.post).toHaveBeenCalledTimes(1);
    expect(apiClient.post).toHaveBeenCalledWith("/api/v1/operacoes/obrigacoes/ob-1/lancar", {
      account_id: "acc-1",
      pagar_agora: pagar,
    });
    await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
    expect(invalidar).toHaveBeenCalledWith({ queryKey: ["lancamentos"] });
    expect(invalidar).toHaveBeenCalledWith({ queryKey: ["relatorio", "fluxo-projetado"] });
  });

  it("impede movimentação de outra moeda e remoção de obrigações já vinculadas ao caixa", async () => {
    const qc = abrirOperacoes();
    fireEvent.click(screen.getByTestId("aba-operacoes-obrigacoes"));
    await screen.findByText("Pagar no caixa");
    const chave = ["operacoes", "obrigacoes"];
    const itens = qc.getQueryData<Record<string, unknown>[]>(chave)!;
    qc.setQueryData(chave, [
      { ...itens[0], currency: "USD", financial_entry_id: "lan-1" },
      { ...itens[0], id: "ob-2", currency: "USD", status: "provisionada" },
    ]);
    expect(await screen.findAllByText("Selecione uma conta na moeda da obrigação.")).toHaveLength(
      2,
    );
    expect(screen.queryByText("Provisionar")).toBeNull();
    expect(screen.queryByText("Pagar no caixa")).toBeNull();
    expect(screen.queryByText("Remover")).toBeNull();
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
        contas={[{ id: "acc-1", name: "Banco Inter", currency: "BRL", is_active: true }]}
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
