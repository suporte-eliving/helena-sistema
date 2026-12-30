import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { formatCents } from "@/lib/money";

import { AbaGatewaysPagamento } from "./_gateways-pagamento";

const h = vi.hoisted(() => ({ get: vi.fn(), post: vi.fn(), patch: vi.fn(), excluir: vi.fn() }));
vi.mock("@/lib/api/client", () => ({ apiClient: { get: h.get, post: h.post, patch: h.patch, delete: h.excluir } }));
vi.mock("@/lib/clipboard", () => ({ copyToClipboard: vi.fn() }));
vi.mock("@/hooks/i18n/useT", () => ({ useT: () => (s: string) => s }));
vi.mock("@/components/feedback/ApiErrorToast", () => ({ showApiError: vi.fn() }));
vi.mock("sonner", () => ({ toast: { error: vi.fn() } }));

const conta = "11111111-1111-4111-8111-111111111111";
const plano = "22222222-2222-4222-8222-222222222222";
const recibo = { gateway_provider: "generic", amount_cents: 9900, currency: "USD", welcome_sent: false };
const org = "33333333-3333-4333-8333-333333333333";
const versao = "2026-10-10T12:00:00.123Z";
const dados = {
  endpoints: [{
    id: "teste", updated_at: versao, name: "Teste local", gateway_provider: "generic", is_active: true,
    account_id: conta, account_plan_id: plano, welcome_template: null,
    webhook_url: "https://exemplo.invalid/local", events_processed: 1,
  }],
  accounts: [{ id: conta, name: "Conta de teste", currency: "USD" }],
  recentReceipts: [
    { ...recibo, id: "1", external_charge_id: "em análise", financial_entry_id: null },
    { ...recibo, id: "2", external_charge_id: "anterior", financial_entry_id: "entrada" },
    { ...recibo, id: "3", external_charge_id: "comprovada", financial_entry_id: "outra", welcome_sent: true },
  ],
  pipelines: [],
  wonStages: [],
};

function abrir(podeGerir = true) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={client}>
      <AbaGatewaysPagamento moedaDaOrg="BRL" podeGerir={podeGerir} orgId={org} />
    </QueryClientProvider>,
  );
  return userEvent.setup();
}

beforeEach(() => {
  h.excluir.mockReset().mockResolvedValue({ data: { deleted: true, id: "teste" } });
  h.patch.mockReset().mockResolvedValue({ data: { id: "teste", is_active: false } });
  h.get.mockReset().mockResolvedValue({ data: dados });
  h.post.mockReset().mockResolvedValue({ data: {} });
});

describe("Gateways de pagamento", () => {
  it("mantém a reserva visível sem anunciar conciliação nem envio", async () => {
    abrir();
    const linha = await screen.findByRole("row", { name: /em análise/i });
    expect(within(linha).getByText("Aguardando conferência no caixa")).toBeInTheDocument();
    expect(within(linha).getByText("Sem confirmação")).toBeInTheDocument();
    expect(within(linha).queryByText(/Enviada|Apenas conciliação/)).toBeNull();
    expect(screen.getByRole("row", { name: /anterior/ })).toHaveTextContent("Envio não confirmado");
    expect(screen.getByRole("row", { name: /comprovada/ })).toHaveTextContent("Enviada");
    expect(h.post).not.toHaveBeenCalled();
  });

  it("distingue aviso do CRM e reserva sem misturar moedas nem oferecer uma nova baixa", async () => {
    h.get.mockResolvedValueOnce({ data: {
      ...dados,
      recentReceipts: dados.recentReceipts.map((rec) => rec.id === "3"
        ? rec : { ...rec, crm_status: "conferir" }),
    } });
    abrir(false);
    const linha = await screen.findByRole("row", { name: /anterior/ });
    expect(linha).toHaveTextContent("O vínculo com o CRM não foi confirmado no recebimento. Confira o negócio sem lançar outra entrada.");
    expect(linha).toHaveTextContent(formatCents(9900, "USD").replace(/\s/g, " "));
    expect(linha).not.toHaveTextContent("Aguardando conferência no caixa");
    expect(within(linha).queryByRole("button")).toBeNull();
    expect(screen.getByRole("row", { name: /em análise/ })).toHaveTextContent("Aguardando conferência no caixa");
    expect(screen.getAllByText(/O vínculo com o CRM/)).toHaveLength(1);
    expect(screen.queryByRole("button", { name: "Pausar gateway" })).toBeNull();
    expect(h.get).toHaveBeenCalledWith("/api/v1/financeiro/payment-webhooks", {
      headers: { "X-Org-Da-Aba": org },
    });
    expect(h.post).not.toHaveBeenCalled();
    expect(h.patch).not.toHaveBeenCalled();
  });

  it("permite reler os avisos sem esconder recibos nem repetir uma escrita", async () => {
    h.get.mockResolvedValueOnce({ data: { ...dados, crmReviewUnavailable: true } });
    const user = abrir();
    const aviso = await screen.findByRole("alert");
    expect(aviso).toHaveTextContent("Não foi possível consultar os avisos de vínculo com o CRM.");
    expect(screen.getByRole("row", { name: /comprovada/ })).toHaveTextContent("Enviada");
    await user.click(within(aviso).getByRole("button", { name: "Tentar novamente" }));
    await waitFor(() => expect(screen.queryByRole("alert")).toBeNull());
    expect(h.get).toHaveBeenCalledTimes(2);
    expect(screen.queryByText(/O vínculo com o CRM/)).toBeNull();
    expect(h.post).not.toHaveBeenCalled();
    expect(h.patch).not.toHaveBeenCalled();
    expect(h.excluir).not.toHaveBeenCalled();
  });

  it("informa a moeda da conta e envia string vazia válida quando o texto opcional é omitido", async () => {
    const user = abrir();
    await screen.findByText("Teste local");
    await user.click(screen.getByTestId("btn-novo-gateway-pagamento"));
    await user.selectOptions(screen.getByLabelText(/Provedor de pagamento/), "generic");
    expect(screen.getByRole("status")).toHaveTextContent(/Se omitir a moeda.*USD/);
    await user.click(screen.getByRole("button", { name: "Criar endpoint de pagamento" }));
    await waitFor(() => expect(h.post).toHaveBeenCalledWith(
      "/api/v1/financeiro/payment-webhooks",
      expect.objectContaining({ accountId: conta, gatewayProvider: "generic", welcomeTemplate: "" }),
      { retryOn503: false, headers: { "X-Org-Da-Aba": org } },
    ));
  });

  it("preserva a classificação financeira ao pausar", async () => {
    const user = abrir();
    await user.click(await screen.findByRole("button", { name: "Pausar gateway" }));
    await waitFor(() => expect(h.patch).toHaveBeenCalledWith(
      "/api/v1/financeiro/payment-webhooks",
      { id: "teste", isActive: false, updatedAt: versao },
      { retryOn503: false, headers: { "X-Org-Da-Aba": org } },
    ));
    // Nenhum campo editável da outra aba é regravado em uma pausa.
    expect(h.post).not.toHaveBeenCalled();
    expect(h.get).toHaveBeenCalledWith("/api/v1/financeiro/payment-webhooks", { headers: { "X-Org-Da-Aba": org } });
    expect(h.patch.mock.calls[0]?.[1]).not.toHaveProperty("accountPlanId");
    expect(h.patch.mock.calls[0]?.[1]).not.toHaveProperty("welcomeTemplate");
    expect(dados.endpoints[0]?.account_plan_id).toBe(plano);
  });

  it("permite recuperar a lista após erro sem indicar ausência", async () => {
    h.get.mockRejectedValueOnce(new Error("Falha simulada"));
    const user = abrir();
    await screen.findByRole("alert");
    expect(screen.queryByText("Nenhum gateway de pagamento conectado ainda.")).toBeNull();
    await user.click(screen.getByRole("button", { name: "Tentar novamente" }));
    await screen.findByText("Aguardando conferência no caixa");
    expect(h.post).not.toHaveBeenCalled();
  });
});

describe("configuração e desligamento seguro", () => {
  it("orienta cadastrar uma conta sem confundir com erro nem com uma lista vazia de gateways", async () => {
    h.get.mockResolvedValue({ data: { ...dados, accounts: [] } });
    const user = abrir();
    expect(await screen.findByText(/Ative uma conta de recebimento/)).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Contas e categorias" })).toHaveAttribute("href", "/app/settings/tenant/financeiro");
    expect(screen.getByTestId("btn-novo-gateway-pagamento")).toBeDisabled();
    expect(screen.queryByText(/Nenhum gateway/)).toBeNull();
    await user.click(screen.getByRole("button", { name: "Pausar gateway" }));
    await waitFor(() => expect(h.patch).toHaveBeenCalledTimes(1));
  });

  it("a conta incompatível não permite reativar ou cadastrar, mesmo enviando o formulário pelo teclado", async () => {
    h.get.mockResolvedValue({
      data: { ...dados, endpoints: [{ ...dados.endpoints[0], gateway_provider: "asaas", is_active: false }] },
    });
    const user = abrir();
    expect(await screen.findByRole("button", { name: "Reativar gateway" })).toBeDisabled();
    await user.click(screen.getByTestId("btn-novo-gateway-pagamento"));
    await user.selectOptions(screen.getByLabelText(/Provedor de pagamento/), "asaas");
    expect(screen.getByText(/Este provedor exige uma conta ativa em BRL/)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Criar endpoint de pagamento" })).toBeDisabled();
    fireEvent.submit(screen.getByTestId("form-novo-gateway-pagamento"));
    expect(h.post).not.toHaveBeenCalled();
    expect(h.patch).not.toHaveBeenCalled();
  });

  it("não troca de conta no formulário se a escolhida desaparecer em uma nova leitura", async () => {
    const user = abrir();
    await screen.findByText("Teste local");
    await user.click(screen.getByTestId("btn-novo-gateway-pagamento"));
    await user.selectOptions(screen.getByLabelText(/Provedor de pagamento/), "generic");
    expect(screen.getByRole("button", { name: "Criar endpoint de pagamento" })).toBeEnabled();
    h.get.mockResolvedValue({ data: { ...dados, accounts: [{ id: "outra", name: "Outra", currency: "BRL" }] } });
    await user.click(screen.getByRole("button", { name: "Pausar gateway" }));
    await waitFor(() => expect(screen.getByRole("button", { name: "Criar endpoint de pagamento" })).toBeDisabled());
    expect(screen.getByLabelText(/Conta de recebimento/)).toHaveValue("");
    expect(h.post).not.toHaveBeenCalled();
  });

  it("identifica o gateway e permite cancelar sem emitir DELETE", async () => {
    const user = abrir();
    await user.click(await screen.findByRole("button", { name: "Remover gateway de pagamento" }));
    const dialogo = await screen.findByRole("alertdialog");
    expect(dialogo).toHaveTextContent("Teste local");
    expect(dialogo).toHaveTextContent(/recibos anteriores/);
    expect(h.excluir).not.toHaveBeenCalled();
    await user.click(within(dialogo).getByRole("button", { name: "Cancelar" }));
    expect(h.excluir).not.toHaveBeenCalled();
  });

  it("bloqueia uma segunda exclusão enquanto o recibo do mesmo ID não chega", async () => {
    let concluir!: (valor: unknown) => void;
    h.excluir.mockReturnValueOnce(new Promise((resolve) => { concluir = resolve; }));
    const user = abrir();
    await user.click(await screen.findByRole("button", { name: "Remover gateway de pagamento" }));
    const dialogo = await screen.findByRole("alertdialog");
    const botao = within(dialogo).getByRole("button", { name: "Remover" });
    fireEvent.click(botao);
    fireEvent.click(botao);
    expect(botao).toBeDisabled();
    expect(h.excluir).toHaveBeenCalledTimes(1);
    expect(h.excluir).toHaveBeenCalledWith(
      "/api/v1/financeiro/payment-webhooks?id=teste", undefined,
      { retryOn503: false, headers: { "X-Org-Da-Aba": org } },
    );
    await act(async () => concluir({ data: { id: "teste", deleted: true } }));
    await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
  });

  it("não toma resposta incompleta por sucesso e exige nova ação após a releitura", async () => {
    h.excluir.mockResolvedValueOnce({ data: { deleted: true, id: "outro" } });
    const user = abrir();
    await user.click(await screen.findByRole("button", { name: "Remover gateway de pagamento" }));
    const dialogo = await screen.findByRole("alertdialog");
    await user.click(within(dialogo).getByRole("button", { name: "Remover" }));
    expect(await within(dialogo).findByRole("alert")).toHaveTextContent(/Remoção não confirmada/);
    expect(h.excluir).toHaveBeenCalledTimes(1);
    expect(h.get).toHaveBeenCalledTimes(2);
    await user.click(within(dialogo).getByRole("button", { name: "Remover" }));
    await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
    expect(h.excluir).toHaveBeenCalledTimes(2);
  });
});
