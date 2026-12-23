"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";

import { showApiError } from "@/components/feedback/ApiErrorToast";
import { useT } from "@/hooks/i18n/useT";
import { apiClient } from "@/lib/api/client";
import { formatCents } from "@/lib/money";
import { Check, Copy, Plus, Receipt, Trash, WebhooksLogo } from "@/lib/ui/icons";

type GatewayProvider = "pagseguro" | "asaas" | "stripe" | "mercadopago" | "generic";

interface PaymentWebhookEndpointItem {
  id: string;
  name: string;
  gateway_provider: GatewayProvider;
  path_token: string;
  webhook_url: string;
  account_id: string;
  pipeline_id: string | null;
  won_stage_id: string | null;
  send_welcome_whatsapp: boolean;
  welcome_template: string | null;
  is_active: boolean;
  has_secret: boolean;
  events_processed: number;
  last_event_at: string | null;
}

interface PaymentWebhookReceiptItem {
  id: string;
  endpoint_id: string;
  gateway_provider: string;
  external_charge_id: string;
  amount_cents: number;
  currency: string;
  welcome_sent: boolean;
  processed_at: string;
}

interface FinancialAccountItem {
  id: string;
  name: string;
  currency: string;
}

interface PipelineOption {
  id: string;
  name: string;
  is_default: boolean;
}

interface WonStageOption {
  id: string;
  pipeline_id: string;
  name: string;
}

interface PaymentWebhooksPayload {
  endpoints: PaymentWebhookEndpointItem[];
  recentReceipts: PaymentWebhookReceiptItem[];
  accounts: FinancialAccountItem[];
  pipelines: PipelineOption[];
  wonStages: WonStageOption[];
}

const GATEWAY_LABELS: Record<GatewayProvider, string> = {
  pagseguro: "PagSeguro / PagBank",
  asaas: "Asaas",
  stripe: "Stripe",
  mercadopago: "Mercado Pago",
  generic: "Webhook JSON",
};

export function AbaGatewaysPagamento({
  moedaDaOrg,
  podeGerir,
}: {
  moedaDaOrg: string;
  podeGerir: boolean;
}) {
  const t = useT();
  const qc = useQueryClient();
  const [copiadoId, setCopiadoId] = useState<string | null>(null);
  const [criando, setCriando] = useState(false);
  const [nome, setNome] = useState("");
  const [gateway, setGateway] = useState<GatewayProvider>("pagseguro");
  const [contaId, setContaId] = useState("");
  const [pipelineId, setPipelineId] = useState("");
  const [segredo, setSegredo] = useState("");
  const [enviarBoasVindas, setEnviarBoasVindas] = useState(true);
  const [templateBoasVindas, setTemplateBoasVindas] = useState("");

  const consulta = useQuery({
    queryKey: ["financeiro", "payment-webhooks"],
    queryFn: async () =>
      (await apiClient.get<{ data: PaymentWebhooksPayload }>("/api/v1/financeiro/payment-webhooks"))
        .data,
  });

  const recarregar = () => {
    void qc.invalidateQueries({ queryKey: ["financeiro", "payment-webhooks"] });
    void qc.invalidateQueries({ queryKey: ["lancamentos"] });
    void qc.invalidateQueries({ queryKey: ["relatorio", "financeiro"] });
  };

  const salvar = useMutation({
    mutationFn: (corpo: Record<string, unknown>) =>
      apiClient.post("/api/v1/financeiro/payment-webhooks", corpo),
    onSuccess: () => {
      setCriando(false);
      setNome("");
      setSegredo("");
      recarregar();
    },
    onError: showApiError,
  });

  const alternarAtivo = useMutation({
    mutationFn: (ep: PaymentWebhookEndpointItem) =>
      apiClient.post("/api/v1/financeiro/payment-webhooks", {
        id: ep.id,
        name: ep.name,
        gatewayProvider: ep.gateway_provider,
        accountId: ep.account_id,
        pipelineId: ep.pipeline_id,
        wonStageId: ep.won_stage_id,
        sendWelcomeWhatsapp: ep.send_welcome_whatsapp,
        welcomeTemplate: ep.welcome_template,
        isActive: !ep.is_active,
      }),
    onSuccess: recarregar,
    onError: showApiError,
  });

  const excluir = useMutation({
    mutationFn: (id: string) =>
      apiClient.delete(`/api/v1/financeiro/payment-webhooks?id=${encodeURIComponent(id)}`),
    onSuccess: recarregar,
    onError: showApiError,
  });

  const dados = consulta.data;
  const contas = dados?.accounts ?? [];
  const pipelines = dados?.pipelines ?? [];
  const wonStages = dados?.wonStages ?? [];
  const endpoints = dados?.endpoints ?? [];
  const recibos = dados?.recentReceipts ?? [];

  const contaSelecionada = contaId || contas[0]?.id || "";
  const pipelineSelecionado =
    pipelineId || pipelines.find((p) => p.is_default)?.id || pipelines[0]?.id || "";
  const etapaGanhaAutomatica =
    wonStages.find((s) => s.pipeline_id === pipelineSelecionado)?.id ?? null;

  const copiarUrl = async (id: string, url: string) => {
    try {
      await navigator.clipboard.writeText(url);
      setCopiadoId(id);
      setTimeout(() => setCopiadoId((atual) => (atual === id ? null : atual)), 2200);
    } catch {
      // Ambientes sem permissão de área de transferência mantêm o campo selecionável.
    }
  };

  return (
    <div className="flex flex-col gap-5" data-testid="aba-gateways-pagamento">
      <section className="rounded-lg border border-border bg-surface p-5 shadow-xs">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="flex flex-col gap-1">
            <div className="flex items-center gap-2">
              <WebhooksLogo size={18} className="text-accent" aria-hidden />
              <h2 className="text-base font-semibold tracking-tight text-text">
                {t("Gateways de Pagamento")}
              </h2>
            </div>
            <p className="max-w-2xl text-sm text-text-muted">
              {t(
                "Receba confirmações automáticas de pagamento para conciliar no caixa, ganhar o negócio no funil e disparar boas-vindas ao cliente.",
              )}
            </p>
          </div>
          {podeGerir ? (
            <button
              type="button"
              data-testid="btn-novo-gateway-pagamento"
              onClick={() => setCriando((v) => !v)}
              className="inline-flex items-center gap-1.5 rounded-md bg-accent px-3.5 py-2 text-xs font-semibold text-accent-foreground shadow-xs transition-[opacity,transform] duration-150 ease-out hover:opacity-90 active:scale-[0.98] focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring max-md:min-h-11"
            >
              <Plus size={14} aria-hidden />
              {t("Adicionar gateway de pagamento")}
            </button>
          ) : null}
        </div>

        {criando && podeGerir ? (
          <form
            data-testid="form-novo-gateway-pagamento"
            onSubmit={(e) => {
              e.preventDefault();
              if (!contaSelecionada) return;
              salvar.mutate({
                name: nome.trim() || GATEWAY_LABELS[gateway],
                gatewayProvider: gateway,
                accountId: contaSelecionada,
                pipelineId: pipelineSelecionado || null,
                wonStageId: etapaGanhaAutomatica,
                secret: segredo.trim() || undefined,
                sendWelcomeWhatsapp: enviarBoasVindas,
                welcomeTemplate: templateBoasVindas.trim() || null,
                isActive: true,
              });
            }}
            className="mt-5 grid max-w-4xl gap-3.5 border-t border-border pt-5 md:grid-cols-2"
          >
            <label className="flex flex-col gap-1 text-xs font-medium text-text-muted">
              {t("Identificação do webhook")}
              <input
                type="text"
                value={nome}
                onChange={(e) => setNome(e.target.value)}
                placeholder={GATEWAY_LABELS[gateway]}
                className="rounded-md border border-border bg-surface-elevated/60 px-3 py-2 text-sm text-text transition-colors focus-visible:border-accent focus-visible:bg-surface focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring max-md:min-h-11"
              />
            </label>

            <label className="flex flex-col gap-1 text-xs font-medium text-text-muted">
              {t("Provedor de pagamento")}
              <select
                value={gateway}
                onChange={(e) => setGateway(e.target.value as GatewayProvider)}
                className="rounded-md border border-border bg-surface-elevated/60 px-3 py-2 text-sm text-text transition-colors focus-visible:border-accent focus-visible:bg-surface focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring max-md:min-h-11"
              >
                <option value="pagseguro">PagSeguro / PagBank</option>
                <option value="asaas">Asaas</option>
                <option value="stripe">Stripe</option>
                <option value="mercadopago">Mercado Pago</option>
                <option value="generic">{t("Outro checkout (JSON)")}</option>
              </select>
            </label>

            <label className="flex flex-col gap-1 text-xs font-medium text-text-muted">
              {t("Conta de recebimento")}
              <select
                value={contaSelecionada}
                onChange={(e) => setContaId(e.target.value)}
                required
                className="rounded-md border border-border bg-surface-elevated/60 px-3 py-2 text-sm text-text transition-colors focus-visible:border-accent focus-visible:bg-surface focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring max-md:min-h-11"
              >
                {contas.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name} ({c.currency})
                  </option>
                ))}
              </select>
            </label>

            <label className="flex flex-col gap-1 text-xs font-medium text-text-muted">
              {t("Chave de assinatura do gateway (opcional)")}
              <input
                type="password"
                value={segredo}
                onChange={(e) => setSegredo(e.target.value)}
                placeholder="••••••••••••"
                className="rounded-md border border-border bg-surface-elevated/60 px-3 py-2 text-sm text-text transition-colors focus-visible:border-accent focus-visible:bg-surface focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring max-md:min-h-11"
              />
            </label>

            {pipelines.length > 0 ? (
              <label className="flex flex-col gap-1 text-xs font-medium text-text-muted">
                {t("Funil comercial para baixa automática")}
                <select
                  value={pipelineSelecionado}
                  onChange={(e) => setPipelineId(e.target.value)}
                  className="rounded-md border border-border bg-surface-elevated/60 px-3 py-2 text-sm text-text transition-colors focus-visible:border-accent focus-visible:bg-surface focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring max-md:min-h-11"
                >
                  {pipelines.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.name}
                    </option>
                  ))}
                </select>
              </label>
            ) : null}

            <label className="flex items-center gap-2 self-end py-2 text-xs font-medium text-text">
              <input
                type="checkbox"
                checked={enviarBoasVindas}
                onChange={(e) => setEnviarBoasVindas(e.target.checked)}
                className="h-4 w-4 rounded-sm border-border accent-accent"
              />
              {t("Disparar mensagem automática de boas-vindas ao confirmar pagamento")}
            </label>

            {enviarBoasVindas ? (
              <label className="flex flex-col gap-1 text-xs font-medium text-text-muted md:col-span-2">
                {t("Texto opcional de boas-vindas ({{nome}}, {{valor}})")}
                <input
                  type="text"
                  value={templateBoasVindas}
                  onChange={(e) => setTemplateBoasVindas(e.target.value)}
                  placeholder={t(
                    "Olá {{nome}}! Recebemos a confirmação do seu pagamento de {{valor}}. Seja bem-vindo(a)!",
                  )}
                  className="rounded-md border border-border bg-surface-elevated/60 px-3 py-2 text-sm text-text transition-colors focus-visible:border-accent focus-visible:bg-surface focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring max-md:min-h-11"
                />
              </label>
            ) : null}

            <div className="flex items-center justify-end gap-2 md:col-span-2">
              <button
                type="button"
                onClick={() => setCriando(false)}
                className="rounded-md border border-border bg-surface px-3.5 py-2 text-xs font-medium text-text-muted transition-[color,background-color,transform] duration-150 ease-out hover:bg-surface-elevated hover:text-text active:scale-[0.98] focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring max-md:min-h-11"
              >
                {t("Fechar painel")}
              </button>
              <button
                type="submit"
                disabled={salvar.isPending || contas.length === 0}
                className="rounded-md bg-accent px-4 py-2 text-xs font-semibold text-accent-foreground shadow-xs transition-[opacity,transform] duration-150 ease-out hover:opacity-90 active:scale-[0.98] focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50 max-md:min-h-11"
              >
                {t("Criar endpoint de pagamento")}
              </button>
            </div>
          </form>
        ) : null}

        <div className="mt-5 border-t border-border/70 pt-4">
          {endpoints.length === 0 ? (
            <p className="rounded-lg border border-dashed border-border px-4 py-6 text-center text-sm text-text-muted">
              {t("Nenhum gateway de pagamento conectado ainda.")}
            </p>
          ) : (
            <div className="divide-y divide-border/70">
              {endpoints.map((ep) => (
                <div
                  key={ep.id}
                  data-testid={`payment-webhook-card-${ep.id}`}
                  className="flex flex-col gap-3 py-4 first:pt-0 last:pb-0"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex flex-wrap items-baseline gap-2.5">
                      <span className="text-sm font-semibold text-text">{ep.name}</span>
                      <span className="text-xs text-text-muted">
                        {GATEWAY_LABELS[ep.gateway_provider] ?? ep.gateway_provider}
                      </span>
                      <span
                        className={`rounded-md px-2 py-0.5 text-xs font-medium ${
                          ep.is_active
                            ? "bg-[color:var(--color-success-bg)] text-[color:var(--color-success-fg)]"
                            : "bg-surface-elevated text-text-muted"
                        }`}
                      >
                        {ep.is_active ? t("Recebimento ativo") : t("Recebimento pausado")}
                      </span>
                    </div>

                    <div className="flex items-center gap-2">
                      <span className="text-xs text-text-muted tabular-nums">
                        {ep.events_processed} {t("pagamentos conciliados")}
                      </span>
                      {podeGerir ? (
                        <>
                          <button
                            type="button"
                            onClick={() => alternarAtivo.mutate(ep)}
                            className="rounded-md border border-border bg-surface px-2.5 py-1.5 text-xs font-medium text-text-muted transition-[color,background-color,transform] duration-150 ease-out hover:bg-surface-elevated hover:text-text active:scale-[0.98] focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring max-md:min-h-11"
                          >
                            {ep.is_active ? t("Pausar gateway") : t("Reativar gateway")}
                          </button>
                          <button
                            type="button"
                            aria-label={t("Remover gateway de pagamento")}
                            onClick={() => excluir.mutate(ep.id)}
                            className="inline-flex items-center justify-center rounded-md border border-border bg-surface p-1.5 text-text-muted transition-[color,background-color,transform] duration-150 ease-out hover:bg-surface-elevated hover:text-[color:var(--color-error-fg)] active:scale-[0.98] focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring max-md:min-h-11 max-md:min-w-11"
                          >
                            <Trash size={14} aria-hidden />
                          </button>
                        </>
                      ) : null}
                    </div>
                  </div>

                  <div className="flex flex-wrap items-center gap-2">
                    <input
                      type="text"
                      readOnly
                      aria-label={t("URL do webhook de pagamento")}
                      value={ep.webhook_url}
                      onFocus={(e) => e.currentTarget.select()}
                      className="min-w-0 flex-1 rounded-md border border-border bg-surface-elevated/60 px-3 py-1.5 font-mono text-xs text-text focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring"
                    />
                    <button
                      type="button"
                      onClick={() => void copiarUrl(ep.id, ep.webhook_url)}
                      className="inline-flex items-center gap-1.5 rounded-md border border-border bg-surface px-3 py-1.5 text-xs font-medium text-text transition-[color,background-color,transform] duration-150 ease-out hover:bg-surface-elevated active:scale-[0.98] focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring max-md:min-h-11"
                    >
                      {copiadoId === ep.id ? (
                        <>
                          <Check size={14} className="text-[color:var(--color-success-fg)]" aria-hidden />
                          {t("URL copiada")}
                        </>
                      ) : (
                        <>
                          <Copy size={14} aria-hidden />
                          {t("Copiar URL do webhook")}
                        </>
                      )}
                    </button>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      </section>

      <section className="rounded-lg border border-border bg-surface p-5 shadow-xs">
        <div className="mb-3 flex items-center gap-2">
          <Receipt size={17} className="text-accent" aria-hidden />
          <h3 className="text-sm font-semibold tracking-tight text-text">
            {t("Últimas conciliações automáticas")}
          </h3>
        </div>
        {recibos.length === 0 ? (
          <p className="text-sm text-text-muted">
            {t("Assim que o primeiro pagamento confirmado chegar no webhook, ele aparecerá aqui.")}
          </p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-sm">
              <thead>
                <tr className="border-b border-border text-xs font-medium text-text-muted">
                  <th scope="col" className="pb-2.5 pr-4">
                    {t("Provedor de pagamento")}
                  </th>
                  <th scope="col" className="pb-2.5 pr-4">
                    {t("Transação externa")}
                  </th>
                  <th scope="col" className="pb-2.5 pr-4 text-right">
                    {t("Valor conciliado")}
                  </th>
                  <th scope="col" className="pb-2.5 text-right">
                    {t("Boas-vindas")}
                  </th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border/60">
                {recibos.map((rec) => (
                  <tr
                    key={rec.id}
                    className="transition-colors hover:bg-surface-elevated/40"
                  >
                    <td className="py-2.5 pr-4 font-medium text-text">{rec.gateway_provider}</td>
                    <td className="py-2.5 pr-4 font-mono text-xs text-text-muted">
                      {rec.external_charge_id}
                    </td>
                    <td className="py-2.5 pr-4 text-right font-semibold text-text tabular-nums">
                      {formatCents(rec.amount_cents, rec.currency || moedaDaOrg)}
                    </td>
                    <td className="py-2.5 text-right text-xs text-text-muted">
                      {rec.welcome_sent ? t("Enviada") : t("Apenas conciliação")}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </div>
  );
}
