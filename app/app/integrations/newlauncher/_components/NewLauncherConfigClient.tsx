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
import { apiClient } from "@/lib/api/client";
import type { NewLauncherSyncConfigPublic } from "@/lib/newlauncher/config";
import type { BatchPushMode, PushPipelineLeadsResult, TestNewLauncherConnectionResult } from "@/lib/newlauncher/sync-outbound";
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

  async function copyText(text: string, label: string) {
    try {
      await navigator.clipboard.writeText(text);
      toast.success(`${label} copiado para a área de transferência.`);
    } catch {
      toast.error("Não foi possível copiar automaticamente.");
    }
  }

  async function saveConfig(extra: { generate_secret?: boolean; regenerate_token?: boolean } = {}) {
    if (!isAdmin) return;
    setSaving(true);
    try {
      const payload: Record<string, unknown> = {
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
      setWebhookUrl(res.data.webhook_url);
      setSharedSecretInput("");

      if (res.data.generated_secret) {
        setGeneratedSecretOnce(res.data.generated_secret);
        toast.success("Novo segredo HMAC gerado e salvo. Copie agora — ele não será exibido novamente.");
      } else if (extra.regenerate_token) {
        toast.success("Token da URL de webhook regenerado. Atualize a URL no NewLauncher.");
      } else {
        toast.success("Configurações do NewLauncher salvas.");
      }
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Erro ao salvar configurações.");
    } finally {
      setSaving(false);
    }
  }

  async function handleTestConnection() {
    if (!isAdmin) return;
    setTesting(true);
    setLastTestResult(null);
    try {
      const res = await apiClient.post<TestResponse>("/api/v1/integrations/newlauncher/test", {});
      setLastTestResult(res.data);
      if (res.data.ok) {
        toast.success(`Conexão confirmada (${res.data.latency_ms} ms).`);
      } else {
        toast.error(res.data.error ?? `Falha na conexão (HTTP ${res.data.status}).`);
      }
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Falha ao testar conexão.");
    } finally {
      setTesting(false);
    }
  }

  async function handlePushSync() {
    if (!isAdmin) return;
    setSyncing(true);
    setLastBatchResult(null);
    try {
      const res = await apiClient.post<SyncResponse>("/api/v1/integrations/newlauncher/sync", {
        mode: batchMode,
      });
      setLastBatchResult(res.data);
      if (res.data.ok) {
        toast.success(
          `Sincronização concluída: ${res.data.synced} de ${res.data.selected} cliente(s) atualizado(s).`,
        );
      } else {
        toast.error(
          res.data.errors[0] ??
            `Sincronização parcial: ${res.data.synced} ok, ${res.data.failed} com erro.`,
        );
      }
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Falha na sincronização em lote.");
    } finally {
      setSyncing(false);
    }
  }

  const formattedLastSync = config.last_sync_at
    ? new Date(config.last_sync_at).toLocaleString("pt-BR")
    : "Nunca executada";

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
              Integração exclusiva da organização {organizationName} — Launcher/VPN e serviço de TV
              geridos juntos no mesmo cliente
            </p>
            <p>
              A Launcher/VPN é um serviço auxiliar de controle (aparelhos, bloqueio de tela e baixa
              PIX), enquanto a assinatura de TV continua sendo o cadastro principal no funil. Se um
              cliente for removido ou desvinculado no NewLauncher, apenas o vínculo da Launcher é
              desativado no card — a assinatura de TV permanece intacta e não vai para Cancelado.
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
              Estado da sincronização
              <Badge variant={config.enabled ? "default" : "secondary"}>
                {config.enabled ? "Ativa" : "Desativada"}
              </Badge>
              {config.last_sync_status === "ok" ? (
                <Badge variant="secondary">Último envio: OK</Badge>
              ) : config.last_sync_status === "error" ? (
                <Badge variant="destructive">Último envio: Erro</Badge>
              ) : null}
            </CardTitle>
            <CardDescription className="tabular-nums">
              Última atividade: {formattedLastSync}
              {config.last_sync_direction
                ? ` · direção: ${config.last_sync_direction === "inbound" ? "NewLauncher → CRM" : "CRM → NewLauncher"}`
                : ""}
            </CardDescription>
          </div>
          <div className="flex items-center gap-2">
            <Label htmlFor="nl-enabled" className="text-sm font-medium text-text">
              Integração ligada
            </Label>
            <Switch
              id="nl-enabled"
              checked={enabled}
              onCheckedChange={setEnabled}
              disabled={!isAdmin || saving}
            />
          </div>
        </CardHeader>
        {config.last_sync_error ? (
          <CardContent>
            <div className="flex items-start gap-2 rounded-md border border-border bg-surface-elevated p-3 text-xs text-muted-foreground">
              <Warning size={16} aria-hidden="true" className="mt-0.5 shrink-0 text-text" />
              <span>Último erro registrado: {config.last_sync_error}</span>
            </div>
          </CardContent>
        ) : null}
      </Card>

      {/* Conexão & Segurança HMAC */}
      <Card>
        <CardHeader>
          <CardTitle className="text-base">Conexão e credenciais HMAC</CardTitle>
          <CardDescription>
            Informe o endereço do servidor NewLauncher, o slug do tenant e compartilhe o segredo
            HMAC-SHA256 nos dois sistemas.
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-5">
          <div className="grid gap-4 sm:grid-cols-2">
            <div className="space-y-1.5">
              <Label htmlFor="nl-base-url">URL base do NewLauncher</Label>
              <Input
                id="nl-base-url"
                type="url"
                placeholder="https://painel.example.com"
                value={baseUrl}
                onChange={(e) => setBaseUrl(e.target.value)}
                disabled={!isAdmin || saving}
              />
            </div>

            <div className="space-y-1.5">
              <Label htmlFor="nl-tenant-slug">Slug do tenant no NewLauncher</Label>
              <Input
                id="nl-tenant-slug"
                placeholder="topflix"
                value={tenantSlug}
                onChange={(e) => setTenantSlug(e.target.value)}
                disabled={!isAdmin || saving}
              />
            </div>
          </div>

          <div className="space-y-1.5">
            <Label htmlFor="nl-pipeline">Funil de assinaturas vinculado</Label>
            <Select
              value={pipelineId}
              onValueChange={setPipelineId}
              disabled={!isAdmin || saving}
            >
              <SelectTrigger id="nl-pipeline">
                <SelectValue placeholder="Selecione o funil" />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value={PIPELINE_AUTO_VALUE}>
                  Automático (assinaturas-topflix ou funil padrão)
                </SelectItem>
                {pipelines.map((p) => (
                  <SelectItem key={p.id} value={p.id}>
                    {p.name} ({p.slug})
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>

          <div className="space-y-1.5">
            <Label htmlFor="nl-webhook-url">URL de webhook deste CRM (colar no NewLauncher)</Label>
            <div className="flex flex-col gap-2 sm:flex-row">
              <Input
                id="nl-webhook-url"
                readOnly
                value={webhookUrl ?? "Salve as configurações uma primeira vez para gerar a URL."}
                className="font-mono text-xs"
              />
              <div className="flex shrink-0 gap-2">
                <Button
                  type="button"
                  variant="outline"
                  onClick={() => webhookUrl && void copyText(webhookUrl, "URL de webhook")}
                  disabled={!webhookUrl}
                >
                  <Copy size={16} aria-hidden="true" />
                  Copiar
                </Button>
                <Button
                  type="button"
                  variant="outline"
                  onClick={() => void saveConfig({ regenerate_token: true })}
                  disabled={!isAdmin || saving}
                >
                  <ArrowsClockwise size={16} aria-hidden="true" />
                  Regenerar
                </Button>
              </div>
            </div>
          </div>

          <div className="space-y-2">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <Label htmlFor="nl-shared-secret">Segredo compartilhado HMAC-SHA256</Label>
              {config.has_shared_secret ? (
                <span className="inline-flex items-center gap-1 text-xs text-muted-foreground tabular-nums">
                  <ShieldCheck size={14} aria-hidden="true" />
                  Configurado (final ****{config.shared_secret_last4 ?? ""})
                </span>
              ) : (
                <span className="text-xs text-muted-foreground">Ainda não configurado</span>
              )}
            </div>
            <div className="flex flex-col gap-2 sm:flex-row">
              <Input
                id="nl-shared-secret"
                type="password"
                autoComplete="new-password"
                placeholder={
                  config.has_shared_secret
                    ? "Deixe em branco para manter o segredo atual"
                    : "Cole o segredo (mín. 16 caracteres) ou clique em Gerar"
                }
                value={sharedSecretInput}
                onChange={(e) => setSharedSecretInput(e.target.value)}
                disabled={!isAdmin || saving}
              />
              <Button
                type="button"
                variant="outline"
                onClick={() => void saveConfig({ generate_secret: true })}
                disabled={!isAdmin || saving}
                className="shrink-0"
              >
                <Key size={16} aria-hidden="true" />
                Gerar segredo forte
              </Button>
            </div>

            {generatedSecretOnce ? (
              <div className="space-y-2 rounded-md border border-border bg-surface-elevated p-3 text-xs">
                <p className="font-medium text-text">
                  Novo segredo gerado — copie agora e cole na configuração do NewLauncher (exibido
                  uma única vez):
                </p>
                <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
                  <code className="block flex-1 break-all rounded-md border border-border bg-surface px-2.5 py-1.5 font-mono text-xs text-text">
                    {generatedSecretOnce}
                  </code>
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    onClick={() => void copyText(generatedSecretOnce, "Segredo HMAC")}
                  >
                    <Copy size={14} aria-hidden="true" />
                    Copiar segredo
                  </Button>
                </div>
              </div>
            ) : null}
          </div>
        </CardContent>
      </Card>

      {/* Regras de comportamento */}
      <Card>
        <CardHeader>
          <CardTitle className="text-base">Regras da sincronização bidirecional</CardTitle>
          <CardDescription>
            Controle o que entra e o que sai entre a assinatura de TV e a Launcher/VPN auxiliar.
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          <div className="flex items-start justify-between gap-4">
            <div className="space-y-0.5">
              <Label htmlFor="nl-inbound" className="text-sm font-medium text-text">
                Receber atualizações do NewLauncher (entrada)
              </Label>
              <p className="text-xs text-muted-foreground">
                Atualiza vencimentos, baixa PIX, status da TV Box/Fire Stick, tag launcher-ativo e
                alertas SOS no card do cliente.
              </p>
            </div>
            <Switch
              id="nl-inbound"
              checked={syncInbound}
              onCheckedChange={setSyncInbound}
              disabled={!isAdmin || saving}
            />
          </div>

          <div className="flex items-start justify-between gap-4">
            <div className="space-y-0.5">
              <Label htmlFor="nl-outbound" className="text-sm font-medium text-text">
                Enviar alterações do CRM para o NewLauncher (saída)
              </Label>
              <p className="text-xs text-muted-foreground">
                Propaga em tempo real criação, edição, renovação e atualização de telefone/nome do
                contato com proteção anti-loop.
              </p>
            </div>
            <Switch
              id="nl-outbound"
              checked={syncOutbound}
              onCheckedChange={setSyncOutbound}
              disabled={!isAdmin || saving}
            />
          </div>

          <div className="flex items-start justify-between gap-4">
            <div className="space-y-0.5">
              <Label htmlFor="nl-auto-stage" className="text-sm font-medium text-text">
                Mover etapa do funil automaticamente por faixa de vencimento
              </Label>
              <p className="text-xs text-muted-foreground">
                Posiciona o card entre Vencido, Vence hoje–3 dias, 4–7 dias, 8–15 dias e Ativo 16+
                dias. Desvincular a Launcher nunca move o card para Cancelado.
              </p>
            </div>
            <Switch
              id="nl-auto-stage"
              checked={autoMoveStage}
              onCheckedChange={setAutoMoveStage}
              disabled={!isAdmin || saving}
            />
          </div>

          <div className="flex items-start justify-between gap-4">
            <div className="space-y-0.5">
              <Label htmlFor="nl-complete-tasks" className="text-sm font-medium text-text">
                Concluir tarefas de cobrança ao receber baixa PIX
              </Label>
              <p className="text-xs text-muted-foreground">
                Marca automaticamente como concluídas tarefas pendentes de cobrança/renovação ligadas
                ao cliente quando o pagamento for confirmado.
              </p>
            </div>
            <Switch
              id="nl-complete-tasks"
              checked={completeTasksOnPaid}
              onCheckedChange={setCompleteTasksOnPaid}
              disabled={!isAdmin || saving}
            />
          </div>

          <div className="flex items-start justify-between gap-4 border-t border-border pt-4">
            <div className="space-y-0.5">
              <Label htmlFor="nl-lock-cancel" className="text-sm font-medium text-text">
                Travar TV na Launcher ao cancelar negócio no CRM
              </Label>
              <p className="text-xs text-muted-foreground">
                Desligado por padrão. A Launcher/VPN é um serviço auxiliar; habilite apenas se
                desejar que cancelar o negócio de TV também solicite bloqueio do aparelho no
                NewLauncher.
              </p>
            </div>
            <Switch
              id="nl-lock-cancel"
              checked={lockTvOnCancel}
              onCheckedChange={setLockTvOnCancel}
              disabled={!isAdmin || saving}
            />
          </div>
        </CardContent>
      </Card>

      {/* Ações e carga em lote */}
      <Card>
        <CardHeader>
          <CardTitle className="text-base">Salvar, testar e sincronizar funil</CardTitle>
          <CardDescription>
            Teste a comunicação HMAC ou dispare uma carga em lote do funil selecionado para o
            NewLauncher.
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-5">
          {!isAdmin ? (
            <p className="text-xs text-muted-foreground">
              Somente administradores da organização podem alterar ou disparar a sincronização.
            </p>
          ) : null}

          <div className="flex flex-wrap gap-2">
            <Button type="button" onClick={() => void saveConfig()} disabled={!isAdmin || saving}>
              {saving ? "Salvando..." : "Salvar configurações"}
            </Button>

            <Button
              type="button"
              variant="outline"
              onClick={() => void handleTestConnection()}
              disabled={!isAdmin || testing || saving}
            >
              {testing ? "Testando..." : "Testar conexão (ping)"}
            </Button>
          </div>

          {lastTestResult ? (
            <div className="flex items-start gap-2 rounded-md border border-border bg-surface-elevated p-3 text-xs tabular-nums">
              {lastTestResult.ok ? (
                <CheckCircle size={16} aria-hidden="true" className="mt-0.5 shrink-0 text-text" />
              ) : (
                <Warning size={16} aria-hidden="true" className="mt-0.5 shrink-0 text-text" />
              )}
              <div>
                <p className="font-medium text-text">
                  {lastTestResult.ok
                    ? `Ping aprovado (HTTP ${lastTestResult.status} em ${lastTestResult.latency_ms} ms)`
                    : `Falha no ping (HTTP ${lastTestResult.status} em ${lastTestResult.latency_ms} ms)`}
                </p>
                {lastTestResult.error ? (
                  <p className="mt-0.5 text-muted-foreground">{lastTestResult.error}</p>
                ) : null}
              </div>
            </div>
          ) : null}

          <div className="space-y-3 border-t border-border pt-4">
            <div className="space-y-1.5">
              <Label htmlFor="nl-batch-mode">Escopo da sincronização em lote</Label>
              <Select
                value={batchMode}
                onValueChange={(v) => setBatchMode(v as BatchPushMode)}
                disabled={!isAdmin || syncing}
              >
                <SelectTrigger id="nl-batch-mode">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="only_linked">
                    Somente clientes já vinculados à Launcher/VPN (recomendado)
                  </SelectItem>
                  <SelectItem value="all">
                    Todos os clientes de TV do funil selecionado
                  </SelectItem>
                </SelectContent>
              </Select>
              <p className="text-xs text-muted-foreground">
                Escolha &ldquo;Somente clientes já vinculados&rdquo; para atualizar apenas quem já
                usa a Launcher/VPN, ou &ldquo;Todos os clientes de TV&rdquo; para enviar o funil
                inteiro em lotes de 50.
              </p>
            </div>

            <Button
              type="button"
              variant="secondary"
              onClick={() => void handlePushSync()}
              disabled={!isAdmin || syncing || saving}
            >
              <ArrowsClockwise size={16} aria-hidden="true" />
              {syncing ? "Sincronizando funil..." : "Sincronizar funil agora"}
            </Button>

            {lastBatchResult ? (
              <div className="space-y-1 rounded-md border border-border bg-surface-elevated p-3 text-xs tabular-nums">
                <p className="font-medium text-text">
                  Resultado ({lastBatchResult.mode === "only_linked" ? "somente vinculados" : "todos do funil"}):{" "}
                  {lastBatchResult.synced} sincronizado(s) de {lastBatchResult.selected}{" "}
                  selecionado(s) ({lastBatchResult.total_in_pipeline} no funil,{" "}
                  {lastBatchResult.batches} lote(s)).
                </p>
                {lastBatchResult.failed > 0 ? (
                  <p className="text-muted-foreground">
                    Falhas: {lastBatchResult.failed} — {lastBatchResult.errors.join(" | ")}
                  </p>
                ) : null}
              </div>
            ) : null}
          </div>
        </CardContent>
      </Card>
    </div>
  );
}
