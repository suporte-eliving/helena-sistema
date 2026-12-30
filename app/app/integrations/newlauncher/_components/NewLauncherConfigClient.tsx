"use client";

import { useState } from "react";
import { toast } from "sonner";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import { useTagDeIdioma } from "@/hooks/i18n/useLocaleDeData";
import { useT } from "@/hooks/i18n/useT";
import { apiClient } from "@/lib/api/client";
import { copyToClipboard } from "@/lib/clipboard";
import type { NewLauncherSyncConfigPublic } from "@/lib/newlauncher/config";
import type {
  BatchPushMode,
  PushPipelineLeadsResult,
  TestNewLauncherConnectionResult,
} from "@/lib/newlauncher/sync-outbound";
import {
  ArrowsClockwise,
  CheckCircle,
  Copy,
  Info,
  Key,
  PlugsConnected,
  ShieldCheck,
  Warning,
} from "@/lib/ui/icons";

export interface NewLauncherPipelineOption {
  id: string;
  name: string;
  slug: string;
  is_default: boolean;
}

interface NewLauncherConfigClientProps {
  initialConfig: NewLauncherSyncConfigPublic;
  initialWebhookUrl: string | null;
  pipelines: NewLauncherPipelineOption[];
  organizationName: string;
  isAdmin: boolean;
}

interface SaveResponse {
  data: {
    config: NewLauncherSyncConfigPublic;
    webhook_url: string | null;
    generated_secret?: string;
  };
}

interface TestResponse {
  data: TestNewLauncherConnectionResult;
}

interface SyncResponse {
  data: PushPipelineLeadsResult;
}

const PIPELINE_AUTO_VALUE = "__auto__";

export function NewLauncherConfigClient({
  initialConfig,
  initialWebhookUrl,
  pipelines,
  organizationName,
  isAdmin,
}: NewLauncherConfigClientProps) {
  const t = useT();
  const tagIdioma = useTagDeIdioma();
  const [config, setConfig] = useState<NewLauncherSyncConfigPublic>(initialConfig);
  const [webhookUrl, setWebhookUrl] = useState<string | null>(initialWebhookUrl);

  const [enabled, setEnabled] = useState<boolean>(initialConfig.enabled);
  const [baseUrl, setBaseUrl] = useState<string>(initialConfig.base_url ?? "");
  const [tenantSlug, setTenantSlug] = useState<string>(initialConfig.tenant_slug ?? "");
  const [pipelineId, setPipelineId] = useState<string>(
    initialConfig.pipeline_id ?? PIPELINE_AUTO_VALUE,
  );
  const [syncInbound, setSyncInbound] = useState<boolean>(initialConfig.sync_inbound);
  const [syncOutbound, setSyncOutbound] = useState<boolean>(initialConfig.sync_outbound);
  const [autoMoveStage, setAutoMoveStage] = useState<boolean>(initialConfig.auto_move_stage);
  const [completeTasksOnPaid, setCompleteTasksOnPaid] = useState<boolean>(
    initialConfig.complete_tasks_on_paid,
  );
  const [lockTvOnCancel, setLockTvOnCancel] = useState<boolean>(initialConfig.lock_tv_on_cancel);

  const [sharedSecretInput, setSharedSecretInput] = useState<string>("");
  const [generatedSecretOnce, setGeneratedSecretOnce] = useState<string | null>(null);
  const [batchMode, setBatchMode] = useState<BatchPushMode>("only_linked");

  const [saving, setSaving] = useState<boolean>(false);
  const [testing, setTesting] = useState<boolean>(false);
  const [syncing, setSyncing] = useState<boolean>(false);

  const [lastTestResult, setLastTestResult] = useState<TestNewLauncherConnectionResult | null>(
    null,
  );
  const [lastBatchResult, setLastBatchResult] = useState<PushPipelineLeadsResult | null>(null);
  const [batchError, setBatchError] = useState<string | null>(null);
  const busy = saving || syncing || testing;
  const unsaved =
    enabled !== config.enabled ||
    (baseUrl.trim() || null) !== config.base_url ||
    (tenantSlug.trim() || null) !== config.tenant_slug ||
    pipelineId !== (config.pipeline_id ?? PIPELINE_AUTO_VALUE) ||
    syncInbound !== config.sync_inbound ||
    syncOutbound !== config.sync_outbound ||
    autoMoveStage !== config.auto_move_stage ||
    completeTasksOnPaid !== config.complete_tasks_on_paid ||
    lockTvOnCancel !== config.lock_tv_on_cancel ||
    sharedSecretInput.trim() !== "";

  function showAttempt(ok: boolean, error: string | null) {
    setConfig((prev) => ({
      ...prev,
      last_sync_at: new Date().toISOString(),
      last_sync_status: ok ? "ok" : "error",
      last_sync_error: error,
      last_sync_direction: "outbound",
    }));
  }

  async function copyText(text: string, successMessage: string) {
    try {
      if (!(await copyToClipboard(text))) throw new Error("copy_failed");
      toast.success(successMessage);
    } catch {
      toast.error(t("Não foi possível copiar automaticamente."));
    }
  }

  async function saveConfig(extra: { generate_secret?: boolean; regenerate_token?: boolean } = {}) {
    if (!isAdmin || busy) return;
    setSaving(true);
    try {
      const payload: Record<string, unknown> = {
        expected_updated_at: config.updated_at,
        enabled,
        base_url: baseUrl.trim() || null,
        tenant_slug: tenantSlug.trim() || null,
        pipeline_id: pipelineId === PIPELINE_AUTO_VALUE ? null : pipelineId,
        sync_inbound: syncInbound,
        sync_outbound: syncOutbound,
        auto_move_stage: autoMoveStage,
        complete_tasks_on_paid: completeTasksOnPaid,
        lock_tv_on_cancel: lockTvOnCancel,
        ...extra,
      };
      if (sharedSecretInput.trim() && !extra.generate_secret) {
        payload.shared_secret = sharedSecretInput.trim();
      }

      const res = await apiClient.put<SaveResponse>("/api/v1/integrations/newlauncher", payload);
      setConfig(res.data.config);
      setBaseUrl(res.data.config.base_url ?? "");
      setTenantSlug(res.data.config.tenant_slug ?? "");
      setPipelineId(res.data.config.pipeline_id ?? PIPELINE_AUTO_VALUE);
      setLastBatchResult(null);
      setBatchError(null);
      setLastTestResult(null);
      setWebhookUrl(res.data.webhook_url);
      setSharedSecretInput("");

      if (payload.shared_secret) setGeneratedSecretOnce(null);
      if (res.data.generated_secret) {
        setGeneratedSecretOnce(res.data.generated_secret);
        toast.success(
          t("Novo segredo HMAC gerado e salvo. Copie agora — ele não será exibido novamente."),
        );
      } else if (extra.regenerate_token) {
        toast.success(t("Token da URL de webhook regenerado. Atualize a URL no NewLauncher."));
      } else {
        toast.success(t("Configurações do NewLauncher salvas."));
      }
    } catch (err) {
      const conflito = err instanceof Error && "code" in err && err.code === "newlauncher_config_conflict";
      toast.error(
        conflito
          ? t("A configuração mudou. Recarregue a página e tente novamente.")
          : err instanceof Error ? err.message : t("Erro ao salvar configurações."),
      );
    } finally {
      setSaving(false);
    }
  }

  async function handleTestConnection() {
    if (!isAdmin || busy || unsaved) return;
    setTesting(true);
    setLastTestResult(null);
    try {
      const res = await apiClient.post<TestResponse>("/api/v1/integrations/newlauncher/test", {});
      setLastTestResult(res.data);
      showAttempt(res.data.ok, res.data.error ?? null);
      if (res.data.ok) {
        toast.success(
          t(
            "Conexão confirmada em {tempo} ms. O NewLauncher está pronto para receber dados.",
          ).replace("{tempo}", String(res.data.latency_ms)),
        );
      } else {
        toast.error(
          res.data.error ??
            t("Falha na conexão (HTTP {status}).").replace("{status}", String(res.data.status)),
        );
      }
    } catch (err) {
      const message = err instanceof Error ? err.message : t("Falha ao testar conexão.");
      showAttempt(false, message);
      toast.error(message);
    } finally {
      setTesting(false);
    }
  }

  async function handlePushSync() {
    if (!isAdmin || busy || unsaved) return;
    setSyncing(true);
    setLastBatchResult(null);
    setBatchError(null);
    try {
      const res = await apiClient.post<SyncResponse>(
        "/api/v1/integrations/newlauncher/sync",
        { mode: batchMode },
        { retryOn503: false },
      );
      const result = res.data;
      const complete =
        result.ok &&
        result.errors.length === 0 &&
        result.failed === 0 &&
        result.synced === result.selected &&
        !result.reconciliation_failed;
      const problem =
        result.errors[0] ??
        t("O CRM não conseguiu confirmar a sincronização. Confira o resultado antes de reenviar.");
      setLastBatchResult({
        ...result,
        ok: complete,
        errors: !complete && !result.errors.length ? [problem] : result.errors,
      });
      showAttempt(complete, complete ? null : problem);
      if (complete && result.selected === 0) {
        toast.info(t("Nenhum cliente selecionado para envio."));
      } else if (complete) {
        toast.success(
          t("Sincronização concluída. Confirmações recebidas: {confirmados} de {selecionados}.")
            .replace("{confirmados}", String(result.synced))
            .replace("{selecionados}", String(result.selected)),
        );
      } else {
        toast.error(problem);
      }
    } catch (err) {
      const detalhe = err instanceof Error ? err.message : t("Falha na sincronização em lote.");
      const status = err instanceof Error && "status" in err ? err.status : null;
      const message = typeof status === "number" && [400, 401, 403, 404, 409, 422].includes(status)
        ? detalhe
        : `${detalhe} ${t("O CRM não conseguiu confirmar a sincronização. Confira o resultado antes de reenviar.")}`;
      setBatchError(message);
      showAttempt(false, message);
      toast.error(message);
    } finally {
      setSyncing(false);
    }
  }

  const formattedLastSync = config.last_sync_at
    ? new Date(config.last_sync_at).toLocaleString(tagIdioma)
    : t("Nunca executada");

  return (
    <div className="space-y-6">
      {/* Banner de isolamento e separação Launcher/VPN x Serviço de TV */}
      <Card className="border-border bg-surface-elevated">
        <CardContent className="flex items-start gap-3 pt-5 text-sm">
          <Info
            size={20}
            weight="duotone"
            aria-hidden="true"
            className="mt-0.5 shrink-0 text-muted-foreground"
          />
          <div className="space-y-1.5 text-muted-foreground">
            <p className="font-medium text-text">
              {t(
                "Integração exclusiva da organização {organizacao} — Launcher/VPN e serviço de TV geridos juntos no mesmo cliente",
              ).replace("{organizacao}", () => organizationName)}
            </p>
            <p>
              {t(
                "A Launcher/VPN é um serviço auxiliar de controle (aparelhos, bloqueio de tela e baixa PIX), enquanto a assinatura de TV continua sendo o cadastro principal no funil. Se um cliente for removido ou desvinculado no NewLauncher, apenas o vínculo da Launcher é desativado no card — a assinatura de TV permanece intacta e não vai para Cancelado.",
              )}
            </p>
          </div>
        </CardContent>
      </Card>

      {/* Status & Telemetria */}
      <Card>
        <CardHeader className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
          <div className="space-y-1">
            <CardTitle className="flex flex-wrap items-center gap-2 text-base">
              <PlugsConnected size={18} aria-hidden="true" />
              {t("Estado da sincronização")}
              <Badge variant={config.enabled ? "default" : "secondary"}>
                {config.enabled ? t("Ativa") : t("Desativada")}
              </Badge>
              {config.last_sync_status === "ok" ? (
                <Badge variant="secondary">{t("Última atividade: OK")}</Badge>
              ) : config.last_sync_status === "error" ? (
                <Badge variant="destructive">{t("Última atividade: Erro")}</Badge>
              ) : null}
            </CardTitle>
            <CardDescription className="tabular-nums">
              {t("Última atividade:")} {formattedLastSync}
              {config.last_sync_direction
                ? ` · ${t("direção:")} ${config.last_sync_direction === "inbound" ? "NewLauncher → CRM" : "CRM → NewLauncher"}`
                : ""}
            </CardDescription>
          </div>
          <div className="flex items-center gap-2">
            <Label htmlFor="nl-enabled" className="text-sm font-medium text-text">
              {t("Integração ligada")}
            </Label>
            <Switch
              id="nl-enabled"
              checked={enabled}
              onCheckedChange={setEnabled}
              disabled={!isAdmin || busy}
            />
          </div>
        </CardHeader>
        {config.last_sync_error ? (
          <CardContent>
            <div className="flex items-start gap-2 rounded-md border border-border bg-surface-elevated p-3 text-xs text-muted-foreground">
              <Warning size={16} aria-hidden="true" className="mt-0.5 shrink-0 text-text" />
              <span>
                {t("Último erro registrado:")} {t(config.last_sync_error)}
              </span>
            </div>
          </CardContent>
        ) : null}
      </Card>

      {/* Conexão & Segurança HMAC */}
      <Card>
        <CardHeader>
          <CardTitle className="text-base">{t("Conexão e credenciais HMAC")}</CardTitle>
          <CardDescription>
            {t(
              "Informe o endereço do servidor NewLauncher, o slug do tenant e compartilhe o segredo HMAC-SHA256 nos dois sistemas.",
            )}
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-5">
          <div className="grid gap-4 sm:grid-cols-2">
            <div className="space-y-1.5">
              <Label htmlFor="nl-base-url">{t("URL base do NewLauncher")}</Label>
              <Input
                id="nl-base-url"
                type="url"
                placeholder="https://painel.example.com"
                value={baseUrl}
                onChange={(e) => setBaseUrl(e.target.value)}
                disabled={!isAdmin || busy}
              />
            </div>

            <div className="space-y-1.5">
              <Label htmlFor="nl-tenant-slug">{t("Slug do tenant no NewLauncher")}</Label>
              <Input
                id="nl-tenant-slug"
                placeholder="topflix"
                value={tenantSlug}
                onChange={(e) => setTenantSlug(e.target.value)}
                disabled={!isAdmin || busy}
              />
            </div>
          </div>

          <div className="space-y-1.5">
            <Label htmlFor="nl-pipeline">{t("Funil de assinaturas vinculado")}</Label>
            <Select value={pipelineId} onValueChange={setPipelineId} disabled={!isAdmin || busy}>
              <SelectTrigger id="nl-pipeline">
                <SelectValue placeholder={t("Selecione o funil")} />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value={PIPELINE_AUTO_VALUE}>
                  {t("Automático (assinaturas-topflix ou funil padrão)")}
                </SelectItem>
                {pipelines.map((p) => (
                  <SelectItem key={p.id} value={p.id}>
                    {p.name} ({p.slug})
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>

          {isAdmin && (
            <>
              <div className="space-y-1.5">
                <Label htmlFor="nl-webhook-url">
                  {t("URL de webhook deste CRM (colar no NewLauncher)")}
                </Label>
                <div className="flex flex-col gap-2 sm:flex-row">
                  <Input
                    id="nl-webhook-url"
                    readOnly
                    value={webhookUrl ?? t("Salve as configurações uma primeira vez para gerar a URL.")}
                    className="font-mono text-xs"
                  />
                  <div className="flex shrink-0 gap-2">
                    <Button
                      type="button"
                      variant="outline"
                      onClick={() =>
                        webhookUrl &&
                        void copyText(
                          webhookUrl,
                          t("URL de webhook copiado para a área de transferência."),
                        )
                      }
                      disabled={!webhookUrl}
                    >
                      <Copy size={16} aria-hidden="true" />
                      {t("Copiar")}
                    </Button>
                    <Button
                      type="button"
                      variant="outline"
                      className="scroll-mb-24"
                      onClick={() => void saveConfig({ regenerate_token: true })}
                      disabled={!isAdmin || busy}
                    >
                      <ArrowsClockwise size={16} aria-hidden="true" />
                      {t("Regenerar")}
                    </Button>
                  </div>
                </div>
              </div>

              <div className="space-y-2">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <Label htmlFor="nl-shared-secret">{t("Segredo compartilhado HMAC-SHA256")}</Label>
                  {config.has_shared_secret ? (
                    <span className="inline-flex items-center gap-1 text-xs text-muted-foreground tabular-nums">
                      <ShieldCheck size={14} aria-hidden="true" />
                      {t("Configurado (final ****{final})").replace(
                        "{final}",
                        () => config.shared_secret_last4 ?? "",
                      )}
                    </span>
                  ) : (
                    <span className="text-xs text-muted-foreground">{t("Ainda não configurado")}</span>
                  )}
                </div>
                <div className="flex flex-col gap-2 sm:flex-row">
                  <Input
                    id="nl-shared-secret"
                    type="password"
                    autoComplete="new-password"
                    placeholder={
                      config.has_shared_secret
                        ? t("Deixe em branco para manter o segredo atual")
                        : t("Cole o segredo (mín. 16 caracteres) ou clique em Gerar")
                    }
                    value={sharedSecretInput}
                    onChange={(e) => setSharedSecretInput(e.target.value)}
                    disabled={!isAdmin || busy}
                  />
                  <Button
                    type="button"
                    variant="outline"
                    onClick={() => void saveConfig({ generate_secret: true })}
                    disabled={!isAdmin || busy}
                    className="shrink-0 scroll-mb-24"
                  >
                    <Key size={16} aria-hidden="true" />
                    {t("Gerar segredo forte")}
                  </Button>
                </div>

                {generatedSecretOnce ? (
                  <div className="space-y-2 rounded-md border border-border bg-surface-elevated p-3 text-xs">
                    <p className="font-medium text-text">
                      {t(
                        "Novo segredo gerado — copie agora e cole na configuração do NewLauncher (exibido uma única vez):",
                      )}
                    </p>
                    <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
                      <code className="block flex-1 break-all rounded-md border border-border bg-surface px-2.5 py-1.5 font-mono text-xs text-text">
                        {generatedSecretOnce}
                      </code>
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        onClick={() =>
                          void copyText(
                            generatedSecretOnce,
                            t("Segredo HMAC copiado para a área de transferência."),
                          )
                        }
                      >
                        <Copy size={14} aria-hidden="true" />
                        {t("Copiar segredo")}
                      </Button>
                    </div>
                  </div>
                ) : null}
              </div>
            </>
          )}
        </CardContent>
      </Card>

      {/* Regras de comportamento */}
      <Card>
        <CardHeader>
          <CardTitle className="text-base">{t("Regras da sincronização bidirecional")}</CardTitle>
          <CardDescription>
            {t(
              "Controle o que entra e o que sai entre a assinatura de TV e a Launcher/VPN auxiliar.",
            )}
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          <div className="flex items-start justify-between gap-4">
            <div className="space-y-0.5">
              <Label htmlFor="nl-inbound" className="text-sm font-medium text-text">
                {t("Receber atualizações do NewLauncher (entrada)")}
              </Label>
              <p className="text-xs text-muted-foreground">
                {t(
                  "Atualiza vencimentos, baixa PIX, status da TV Box/Fire Stick, tag launcher-ativo e alertas SOS no card do cliente.",
                )}
              </p>
            </div>
            <Switch
              id="nl-inbound"
              checked={syncInbound}
              onCheckedChange={setSyncInbound}
              disabled={!isAdmin || busy}
            />
          </div>

          <div className="flex items-start justify-between gap-4">
            <div className="space-y-0.5">
              <Label htmlFor="nl-outbound" className="text-sm font-medium text-text">
                {t("Enviar alterações do CRM para o NewLauncher (saída)")}
              </Label>
              <p className="text-xs text-muted-foreground">
                {t(
                  "Propaga em tempo real criação, edição, renovação e atualização de telefone/nome do contato com proteção anti-loop.",
                )}
              </p>
            </div>
            <Switch
              id="nl-outbound"
              checked={syncOutbound}
              onCheckedChange={setSyncOutbound}
              disabled={!isAdmin || busy}
            />
          </div>

          <div className="flex items-start justify-between gap-4">
            <div className="space-y-0.5">
              <Label htmlFor="nl-auto-stage" className="text-sm font-medium text-text">
                {t("Mover etapa do funil automaticamente por faixa de vencimento")}
              </Label>
              <p className="text-xs text-muted-foreground">
                {t(
                  "Posiciona o card entre Vencido, Vence hoje–3 dias, 4–7 dias, 8–15 dias e Ativo 16+ dias. Desvincular a Launcher nunca move o card para Cancelado.",
                )}
              </p>
            </div>
            <Switch
              id="nl-auto-stage"
              checked={autoMoveStage}
              onCheckedChange={setAutoMoveStage}
              disabled={!isAdmin || busy}
            />
          </div>

          <div className="flex items-start justify-between gap-4">
            <div className="space-y-0.5">
              <Label htmlFor="nl-complete-tasks" className="text-sm font-medium text-text">
                {t("Concluir tarefas de cobrança ao receber baixa PIX")}
              </Label>
              <p className="text-xs text-muted-foreground">
                {t(
                  "Marca automaticamente como concluídas tarefas pendentes de cobrança/renovação ligadas ao cliente quando o pagamento for confirmado.",
                )}
              </p>
            </div>
            <Switch
              id="nl-complete-tasks"
              checked={completeTasksOnPaid}
              onCheckedChange={setCompleteTasksOnPaid}
              disabled={!isAdmin || busy}
            />
          </div>

          <div className="flex items-start justify-between gap-4 border-t border-border pt-4">
            <div className="space-y-0.5">
              <Label htmlFor="nl-lock-cancel" className="text-sm font-medium text-text">
                {t("Travar TV na Launcher ao cancelar negócio no CRM")}
              </Label>
              <p className="text-xs text-muted-foreground">
                {t(
                  "Desligado por padrão. A Launcher/VPN é um serviço auxiliar; habilite apenas se desejar que cancelar o negócio de TV também solicite bloqueio do aparelho no NewLauncher.",
                )}
              </p>
            </div>
            <Switch
              id="nl-lock-cancel"
              checked={lockTvOnCancel}
              onCheckedChange={setLockTvOnCancel}
              disabled={!isAdmin || busy}
            />
          </div>
        </CardContent>
      </Card>

      {/* Ações e carga em lote */}
      <Card>
        <CardHeader>
          <CardTitle className="text-base">{t("Salvar, testar e sincronizar funil")}</CardTitle>
          <CardDescription>
            {t(
              "Teste a comunicação HMAC ou dispare uma carga em lote do funil selecionado para o NewLauncher.",
            )}
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-5">
          {!isAdmin ? (
            <p className="text-xs text-muted-foreground">
              {t(
                "Somente administradores da organização podem alterar ou disparar a sincronização.",
              )}
            </p>
          ) : null}

          {isAdmin && unsaved ? (
            <p role="status" className="text-sm text-text-muted">
              {t("Salve as alterações antes de testar a conexão ou enviar o funil.")}
            </p>
          ) : null}
          <div className="flex flex-wrap gap-2">
            <Button type="button" onClick={() => void saveConfig()} disabled={!isAdmin || busy}>
              {saving ? t("Salvando...") : t("Salvar configurações")}
            </Button>

            <Button
              type="button"
              variant="outline"
              onClick={() => void handleTestConnection()}
              disabled={!isAdmin || busy || unsaved}
            >
              {testing ? t("Testando...") : t("Testar conexão (ping)")}
            </Button>
          </div>

          {lastTestResult ? (
            <div
              role={lastTestResult.ok ? "status" : "alert"}
              className="flex items-start gap-2 rounded-md border border-border bg-surface-elevated p-3 text-xs tabular-nums"
            >
              {lastTestResult.ok ? (
                <CheckCircle size={16} aria-hidden="true" className="mt-0.5 shrink-0 text-text" />
              ) : (
                <Warning size={16} aria-hidden="true" className="mt-0.5 shrink-0 text-text" />
              )}
              <div>
                <p className="font-medium text-text">
                  {lastTestResult.ok
                    ? t(
                        "Conexão confirmada em {tempo} ms. O NewLauncher está pronto para receber dados.",
                      ).replace("{tempo}", String(lastTestResult.latency_ms))
                    : lastTestResult.status
                      ? t("O teste não confirmou a sincronização (HTTP {status}).").replace(
                          "{status}",
                          String(lastTestResult.status),
                        )
                      : t("O teste não confirmou a conexão.")}
                </p>
                {lastTestResult.error ? (
                  <p className="mt-0.5 text-muted-foreground">{lastTestResult.error}</p>
                ) : null}
              </div>
            </div>
          ) : null}

          <div className="space-y-3 border-t border-border pt-4">
            <div className="space-y-1.5">
              <Label htmlFor="nl-batch-mode">{t("Escopo da sincronização em lote")}</Label>
              <Select
                value={batchMode}
                onValueChange={(v) => setBatchMode(v as BatchPushMode)}
                disabled={!isAdmin || busy}
              >
                <SelectTrigger id="nl-batch-mode">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="only_linked">
                    {t("Somente clientes já vinculados à Launcher/VPN (recomendado)")}
                  </SelectItem>
                  <SelectItem value="all">
                    {t("Todos os clientes de TV do funil selecionado")}
                  </SelectItem>
                </SelectContent>
              </Select>
              <p className="text-xs text-muted-foreground">
                {t(
                  "Escolha “Somente clientes já vinculados” para atualizar apenas quem já usa a Launcher/VPN, ou “Todos os clientes de TV” para enviar o funil inteiro em lotes de 50.",
                )}
              </p>
            </div>

            <Button
              type="button"
              variant="secondary"
              onClick={() => void handlePushSync()}
              disabled={!isAdmin || busy || unsaved}
            >
              <ArrowsClockwise size={16} aria-hidden="true" />
              {syncing ? t("Sincronizando funil...") : t("Sincronizar funil agora")}
            </Button>

            {batchError ? (
              <p role="alert" className="wrap-anywhere text-sm text-[color:var(--color-error-fg)]">
                {batchError}
              </p>
            ) : null}
            {lastBatchResult ? (
              <div
                role={lastBatchResult.ok ? "status" : "alert"}
                className="space-y-1 rounded-md border border-border bg-surface-elevated p-3 text-xs wrap-anywhere tabular-nums"
              >
                {lastBatchResult.selected > 0 ? (
                  <p className="font-medium text-text">
                    {lastBatchResult.mode === "only_linked"
                      ? t("Somente vinculados")
                      : t("Todos do funil")}
                    {" · "}
                    {t(
                      "Sincronizações confirmadas: {confirmados} de {selecionados}. Total no funil: {total}. Lotes: {lotes}.",
                    )
                      .replace("{confirmados}", String(lastBatchResult.synced))
                      .replace("{selecionados}", String(lastBatchResult.selected))
                      .replace("{total}", String(lastBatchResult.total_in_pipeline))
                      .replace("{lotes}", String(lastBatchResult.batches))}
                  </p>
                ) : lastBatchResult.ok ? (
                  <p className="font-medium text-text">
                    {t("Nenhum cliente selecionado para envio.")}
                  </p>
                ) : null}
                {!lastBatchResult.ok ? (
                  <>
                    {lastBatchResult.selected > 0 ? (
                      <p className="font-medium text-[color:var(--color-error-fg)]">
                        {lastBatchResult.failed === 0 &&
                        lastBatchResult.synced === lastBatchResult.selected
                          ? t(
                              "Os totais do lote divergem dos recibos individuais. Confira o resultado antes de reenviar.",
                            )
                          : t(
                              "Sincronização incompleta. Clientes sem confirmação: {quantidade}.",
                            ).replace("{quantidade}", String(lastBatchResult.failed))}
                      </p>
                    ) : null}
                    {lastBatchResult.reconciliation_failed ? (
                      <p>
                        {t(
                          "Aceites do NewLauncher sem confirmação no CRM: {quantidade}. Confira os vínculos no CRM antes de reenviar.",
                        ).replace("{quantidade}", String(lastBatchResult.reconciliation_failed))}
                      </p>
                    ) : null}
                    <ul className="max-h-48 list-disc overflow-auto pl-4 text-text-muted">
                      {lastBatchResult.errors.map((message, index) => (
                        <li key={index}>{message}</li>
                      ))}
                    </ul>
                  </>
                ) : null}
              </div>
            ) : null}
          </div>
        </CardContent>
      </Card>
    </div>
  );
}
