"use client";

import { useRouter } from "next/navigation";
import { useMemo, useRef, useState } from "react";

import {
  saveDestinationGrantAction,
  saveProviderConnectionAction,
  syncProviderConnectionAction,
} from "@/app/app/marketing/actions";
import type {
  MarketingAccountsWorkspaceData,
  MarketingWorkspaceContext,
} from "@/app/app/marketing/_lib/types";
import { formatMarketingDateTime } from "@/components/marketing/date-format";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { useTagDeIdioma } from "@/hooks/i18n/useLocaleDeData";
import { useT } from "@/hooks/i18n/useT";
import {
  MARKETING_PROVIDERS,
  getNetworkLabel,
  getProviderTitle,
  type CapabilityMatrixEntry,
  type CapabilityTestStatus,
  type ConnectionLifecycleState,
  type DiscoveredRemoteDestination,
  type MarketingContentFormat,
  type MarketingOperation,
  type MarketingProviderId,
  type SafeProviderConnection,
} from "@/lib/channels/marketing/contracts";
import {
  ArrowsClockwise,
  Buildings,
  Check,
  CheckCircle,
  CircleNotch,
  Clock,
  Eye,
  EyeSlash,
  Funnel,
  Globe,
  Info,
  Key,
  Lock,
  MagnifyingGlass,
  PencilSimple,
  Plugs,
  PlugsConnected,
  Plus,
  ShieldCheck,
  Sparkle,
  Warning,
  WarningOctagon,
  X,
} from "@/lib/ui/icons";
import { cn } from "@/lib/utils";

const LIFECYCLE_LABELS = {
  key_saved: "Chave salva",
  credential_validated: "Credencial validada",
  account_connected: "Conta conectada",
  publish_verified: "Publicação homologada",
  invalid: "Credencial inválida",
  disabled: "Desativada",
} as const;

const LIFECYCLE_STEPS: readonly {
  state: "key_saved" | "credential_validated" | "account_connected" | "publish_verified";
  stepNumber: number;
  title: "Chave salva" | "Credencial validada" | "Conta conectada" | "Publicação homologada";
  desc:
    | "Credencial cifrada em repouso na instalação."
    | "Autenticação aceita pela API do conector."
    | "Páginas, perfis ou canais sincronizados."
    | "Envio real confirmado e reconciliado.";
}[] = [
  {
    state: "key_saved",
    stepNumber: 1,
    title: "Chave salva",
    desc: "Credencial cifrada em repouso na instalação.",
  },
  {
    state: "credential_validated",
    stepNumber: 2,
    title: "Credencial validada",
    desc: "Autenticação aceita pela API do conector.",
  },
  {
    state: "account_connected",
    stepNumber: 3,
    title: "Conta conectada",
    desc: "Páginas, perfis ou canais sincronizados.",
  },
  {
    state: "publish_verified",
    stepNumber: 4,
    title: "Publicação homologada",
    desc: "Envio real confirmado e reconciliado.",
  },
] as const;

const CONTENT_FORMAT_LABELS: Record<
  MarketingContentFormat,
  | "Texto"
  | "Link"
  | "Imagem única"
  | "Carrossel"
  | "Vídeo"
  | "Vídeo curto / Reel"
  | "Story"
  | "Documento PDF"
> = {
  text: "Texto",
  link: "Link",
  single_image: "Imagem única",
  carousel: "Carrossel",
  video: "Vídeo",
  reel_short: "Vídeo curto / Reel",
  story: "Story",
  document_pdf: "Documento PDF",
} as const;

const OPERATION_LABELS: Record<
  MarketingOperation,
  | "Descoberta de contas"
  | "Publicação imediata"
  | "Fila agendada"
  | "Webhooks de entrega"
  | "Métricas por postagem"
  | "Métricas da conta"
  | "Comentários"
  | "Mensagens diretas"
  | "Avaliações"
> = {
  discover_accounts: "Descoberta de contas",
  publish_immediate: "Publicação imediata",
  schedule_queue: "Fila agendada",
  webhooks: "Webhooks de entrega",
  metrics_post: "Métricas por postagem",
  metrics_account: "Métricas da conta",
  comments: "Comentários",
  dms: "Mensagens diretas",
  reviews: "Avaliações",
} as const;

const VERIFICATION_STATUS_LABELS: Record<
  CapabilityTestStatus,
  | "Homologado em suíte automatizada"
  | "Homologado em conta real"
  | "Aguardando credencial ao vivo"
  | "Não suportado pelo conector"
> = {
  verified_automated: "Homologado em suíte automatizada",
  verified_live: "Homologado em conta real",
  awaiting_live_credential: "Aguardando credencial ao vivo",
  unsupported_by_provider: "Não suportado pelo conector",
} as const;

const MIN_ROLE_LABELS = {
  agent: "Atendente (agent)",
  manager: "Gestor (manager)",
  admin: "Administrador (admin)",
} as const;

interface DestinationGrantDraft {
  enabled: boolean;
  minRole: "agent" | "manager" | "admin";
  brandId: string;
  isPreferredProvider: boolean;
  nativeTargetOverride: string;
  dirty: boolean;
}

interface UnifiedOrgDestination extends DiscoveredRemoteDestination {
  hasExplicitGrant: boolean;
  grantId: string | null;
  grantEnabled: boolean;
  isPreferredProvider: boolean;
  minRole: "agent" | "manager" | "admin";
  brandId: string | null;
  nativeTargetOverride: string | null;
  connectionEnabled: boolean;
  effectiveLifecycleState: ConnectionLifecycleState;
  duplicateIdentityWarning: string | null;
}

function resolveLifecycleRank(state: ConnectionLifecycleState): number {
  if (state === "publish_verified") return 4;
  if (state === "account_connected") return 3;
  if (state === "credential_validated") return 2;
  if (state === "key_saved") return 1;
  return 0;
}

function getLifecycleBadgeClasses(state: ConnectionLifecycleState): string {
  switch (state) {
    case "publish_verified":
      return "border-emerald-500/40 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300";
    case "account_connected":
      return "border-sky-500/40 bg-sky-500/10 text-sky-700 dark:text-sky-300";
    case "credential_validated":
      return "border-indigo-500/40 bg-indigo-500/10 text-indigo-700 dark:text-indigo-300";
    case "key_saved":
      return "border-amber-500/40 bg-amber-500/10 text-amber-700 dark:text-amber-300";
    case "invalid":
      return "border-destructive/50 bg-destructive/10 text-destructive";
    case "disabled":
      return "border-border bg-muted text-muted-foreground";
  }
}

function getVerificationBadgeClasses(status: CapabilityTestStatus): string {
  switch (status) {
    case "verified_live":
      return "border-emerald-500/40 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300";
    case "verified_automated":
      return "border-sky-500/40 bg-sky-500/10 text-sky-700 dark:text-sky-300";
    case "awaiting_live_credential":
      return "border-amber-500/40 bg-amber-500/10 text-amber-700 dark:text-amber-300";
    case "unsupported_by_provider":
      return "border-border bg-muted text-muted-foreground";
  }
}

interface AccountProps {
  ctx: MarketingWorkspaceContext;
  data: MarketingAccountsWorkspaceData;
}

export function MarketingAccountsView(props: AccountProps) {
  // A troca de empresa descarta inclusive a credencial que ainda estava em edição.
  return <ContasDaEmpresa key={props.ctx.activeOrg.id} {...props} />;
}

function ContasDaEmpresa({ ctx, data }: AccountProps) {
  const t = useT();
  const router = useRouter();
  const localeTag = useTagDeIdioma();
  const tz = ctx.activeOrg.timezone;

  const defaultProviderId: MarketingProviderId =
    data.providerCatalog[0]?.id ?? MARKETING_PROVIDERS[0];

  const { connections, remoteDestinations, authorizedDestinations } = data;
  const emAndamento = useRef(false);

  // Estado do formulário de conexão contratante (suporta múltiplas contas por provedor)
  const [showConnectionForm, setShowConnectionForm] = useState<boolean>(
    data.connections.length === 0 && ctx.canManageConnections,
  );
  const [editingConnectionId, setEditingConnectionId] = useState<string | null>(null);
  const [formProvider, setFormProvider] = useState<MarketingProviderId>(defaultProviderId);
  const [formLabel, setFormLabel] = useState<string>("");
  const [formApiKey, setFormApiKey] = useState<string>("");
  const [showApiKey, setShowApiKey] = useState<boolean>(false);
  const [formScopeMode, setFormScopeMode] = useState<"all" | "selected">("selected");
  const [formAllowedOrgIds, setFormAllowedOrgIds] = useState<string[]>([ctx.activeOrg.id]);
  const [formValidateNow, setFormValidateNow] = useState<boolean>(true);

  // Rascunhos de autorização granular por destino
  const [grantDrafts, setGrantDrafts] = useState<Record<string, DestinationGrantDraft>>({});

  // Filtros de destinos remotos / autorizados
  const [destSearch, setDestSearch] = useState<string>("");
  const [destProviderFilter, setDestProviderFilter] = useState<string>("all");
  const [destNetworkFilter, setDestNetworkFilter] = useState<string>("all");
  const [destStatusFilter, setDestStatusFilter] = useState<
    "all" | "authorized" | "blocked" | "needs_reconnection" | "duplicated"
  >("all");

  // Filtros da Matriz Verificável de Capacidades
  const [matrixProviderFilter, setMatrixProviderFilter] = useState<string>("all");
  const [matrixNetworkFilter, setMatrixNetworkFilter] = useState<string>("all");
  const [matrixStatusFilter, setMatrixStatusFilter] = useState<string>("all");

  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<{ kind: "success" | "error"; message: string } | null>(
    null,
  );

  // A tela recebe do servidor o conjunto atual, inclusive quando ficou vazio.
  // Não acumule concessões revogadas através de uma segunda requisição.
  const connectionsByProvider = useMemo(() => {
    const map = new Map<string, SafeProviderConnection[]>();
    for (const p of data.providerCatalog) {
      map.set(p.id, []);
    }
    for (const c of connections) {
      const list = map.get(c.providerId) ?? [];
      list.push(c);
      map.set(c.providerId, list);
    }
    return map;
  }, [connections, data.providerCatalog]);

  const connMap = useMemo(() => new Map(connections.map((c) => [c.id, c])), [connections]);

  const publishedConnIds = useMemo(() => {
    const set = new Set<string>();
    for (const d of remoteDestinations) {
      if (d.publishVerifiedAt) set.add(d.connectionId);
    }
    for (const d of authorizedDestinations) {
      if (d.publishVerifiedAt) set.add(d.connectionId);
    }
    return set;
  }, [remoteDestinations, authorizedDestinations]);

  // Calcula identidades duplicadas ao vivo sobre as conexões/destinos atuais
  const liveDuplicateIdentities = useMemo(() => {
    const byIdentity = new Map<
      string,
      {
        canonicalIdentityKey: string;
        networkLabel: string;
        providers: Set<string>;
        entries: Array<{
          destinationId: string;
          displayName: string;
          providerTitle: string;
          connectionLabel: string;
        }>;
      }
    >();

    const sourceList =
      remoteDestinations.length > 0 ? remoteDestinations : authorizedDestinations;

    for (const d of sourceList) {
      if (!d.canonicalIdentityKey) continue;
      const prev = byIdentity.get(d.canonicalIdentityKey) ?? {
        canonicalIdentityKey: d.canonicalIdentityKey,
        networkLabel: d.networkLabel,
        providers: new Set<string>(),
        entries: [],
      };
      prev.providers.add(d.providerId);
      if (!prev.entries.some((e) => e.destinationId === d.id)) {
        prev.entries.push({
          destinationId: d.id,
          displayName: d.displayName,
          providerTitle: d.providerTitle,
          connectionLabel: d.connectionLabel,
        });
      }
      byIdentity.set(d.canonicalIdentityKey, prev);
    }

    const computed = Array.from(byIdentity.values())
      .filter((item) => item.providers.size > 1 || item.entries.length > 1)
      .map(({ canonicalIdentityKey, networkLabel, entries }) => ({
        canonicalIdentityKey,
        networkLabel,
        entries,
      }));

    return computed.length > 0 ? computed : data.duplicateIdentities;
  }, [remoteDestinations, authorizedDestinations, data.duplicateIdentities]);

  const duplicateKeySet = useMemo(
    () => new Set(liveDuplicateIdentities.map((d) => d.canonicalIdentityKey)),
    [liveDuplicateIdentities],
  );

  // Consolida destinos elegíveis para a empresa ativa com seus respectivos grants
  const orgDestinations = useMemo<UnifiedOrgDestination[]>(() => {
    const authById = new Map(authorizedDestinations.map((a) => [a.id, a]));
    const unified = new Map<string, UnifiedOrgDestination>();

    for (const rem of remoteDestinations) {
      const conn = connMap.get(rem.connectionId);
      const eligible =
        !conn ||
        conn.scopeMode === "all" ||
        conn.allowedOrganizationIds.includes(ctx.activeOrg.id);
      if (!eligible) continue;

      const auth = authById.get(rem.id);
      const rawConnState: ConnectionLifecycleState =
        auth?.connectionState ?? conn?.connectionState ?? "account_connected";
      const effectiveLifecycleState: ConnectionLifecycleState =
        rawConnState === "invalid" || rawConnState === "disabled"
          ? rawConnState
          : rem.publishVerifiedAt || auth?.publishVerifiedAt || rawConnState === "publish_verified"
            ? "publish_verified"
            : rawConnState;

      const dupWarning =
        auth?.duplicateIdentityWarning ??
        (rem.canonicalIdentityKey && duplicateKeySet.has(rem.canonicalIdentityKey)
          ? "Esta mesma conta social aparece conectada em mais de uma rota/provedor. Defina um conector preferencial e mantenha apenas uma rota ativa no envio."
          : null);

      unified.set(rem.id, {
        ...rem,
        hasExplicitGrant: Boolean(auth && auth.grantId !== rem.id),
        grantId: auth?.grantId ?? null,
        grantEnabled: auth ? auth.grantEnabled : false,
        isPreferredProvider: auth?.isPreferredProvider ?? false,
        minRole: auth?.minRole ?? "manager",
        brandId: auth?.brandId ?? null,
        nativeTargetOverride: auth?.nativeTargetOverride ?? null,
        connectionEnabled: auth?.connectionEnabled ?? conn?.enabled ?? true,
        effectiveLifecycleState,
        duplicateIdentityWarning: dupWarning,
      });
    }

    for (const auth of authorizedDestinations) {
      if (unified.has(auth.id)) continue;
      const effectiveLifecycleState: ConnectionLifecycleState =
        auth.connectionState === "invalid" || auth.connectionState === "disabled"
          ? auth.connectionState
          : auth.publishVerifiedAt || auth.connectionState === "publish_verified"
            ? "publish_verified"
            : auth.connectionState;

      unified.set(auth.id, {
        ...auth,
        hasExplicitGrant: auth.grantId !== auth.id,
        grantId: auth.grantId,
        effectiveLifecycleState,
      });
    }

    return Array.from(unified.values()).sort((a, b) =>
      a.displayName.localeCompare(b.displayName, "pt-BR"),
    );
  }, [remoteDestinations, authorizedDestinations, connMap, ctx.activeOrg.id, duplicateKeySet]);

  function getDraftForDestination(dest: UnifiedOrgDestination): DestinationGrantDraft {
    const existing = grantDrafts[dest.id];
    if (existing) return existing;
    return {
      enabled: dest.grantEnabled,
      minRole: dest.minRole,
      brandId: dest.brandId ?? "",
      isPreferredProvider: dest.isPreferredProvider,
      nativeTargetOverride: dest.nativeTargetOverride ?? "",
      dirty: false,
    };
  }

  function updateDraft(dest: UnifiedOrgDestination, patch: Partial<DestinationGrantDraft>) {
    setGrantDrafts((prev) => {
      const current = prev[dest.id] ?? {
        enabled: dest.grantEnabled,
        minRole: dest.minRole,
        brandId: dest.brandId ?? "",
        isPreferredProvider: dest.isPreferredProvider,
        nativeTargetOverride: dest.nativeTargetOverride ?? "",
        dirty: false,
      };
      return {
        ...prev,
        [dest.id]: {
          ...current,
          ...patch,
          dirty: true,
        },
      };
    });
  }

  const filteredDestinations = useMemo(() => {
    const q = destSearch.trim().toLowerCase();
    return orgDestinations.filter((d) => {
      if (destProviderFilter !== "all" && d.providerId !== destProviderFilter) return false;
      if (destNetworkFilter !== "all" && d.network !== destNetworkFilter) return false;

      const draft = grantDrafts[d.id];
      const enabledNow = draft ? draft.enabled : d.grantEnabled;
      const needsReconn =
        d.missingScopes.length > 0 ||
        d.healthStatus === "error" ||
        d.healthStatus === "warning" ||
        d.remoteStatus !== "ACTIVE" ||
        d.effectiveLifecycleState === "invalid";

      if (destStatusFilter === "authorized" && !enabledNow) return false;
      if (destStatusFilter === "blocked" && enabledNow) return false;
      if (destStatusFilter === "needs_reconnection" && !needsReconn) return false;
      if (destStatusFilter === "duplicated" && !d.duplicateIdentityWarning) return false;

      if (q) {
        const hay = [
          d.displayName,
          d.handle ?? "",
          d.nativePlatformId ?? "",
          d.remoteDestinationId,
          d.networkLabel,
          d.providerTitle,
          d.connectionLabel,
        ]
          .join(" ")
          .toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [
    orgDestinations,
    destProviderFilter,
    destNetworkFilter,
    destStatusFilter,
    destSearch,
    grantDrafts,
  ]);

  const availableMatrixNetworks = useMemo(() => {
    const set = new Set<string>();
    for (const row of data.capabilityMatrix) {
      set.add(row.network);
    }
    return Array.from(set);
  }, [data.capabilityMatrix]);

  const filteredCapabilityMatrix = useMemo<CapabilityMatrixEntry[]>(() => {
    return data.capabilityMatrix.filter((entry) => {
      if (matrixProviderFilter !== "all" && entry.providerId !== matrixProviderFilter) return false;
      if (matrixNetworkFilter !== "all" && entry.network !== matrixNetworkFilter) return false;
      if (matrixStatusFilter !== "all" && entry.verificationStatus !== matrixStatusFilter) {
        return false;
      }
      return true;
    });
  }, [data.capabilityMatrix, matrixProviderFilter, matrixNetworkFilter, matrixStatusFilter]);

  function openNewConnectionForm(providerId?: MarketingProviderId) {
    const chosen = providerId ?? defaultProviderId;
    const existingCount = (connectionsByProvider.get(chosen) ?? []).length;
    const providerTitle = getProviderTitle(chosen);
    setEditingConnectionId(null);
    setFormProvider(chosen);
    setFormLabel(
      existingCount === 0
        ? `${providerTitle} — ${ctx.activeOrg.displayName}`
        : `${providerTitle} #${existingCount + 1} — ${ctx.activeOrg.displayName}`,
    );
    setFormApiKey("");
    setShowApiKey(false);
    setFormScopeMode("selected");
    setFormAllowedOrgIds([ctx.activeOrg.id]);
    setFormValidateNow(true);
    setShowConnectionForm(true);
    setFeedback(null);
  }

  function openEditConnectionForm(conn: SafeProviderConnection) {
    setEditingConnectionId(conn.id);
    setFormProvider(conn.providerId);
    setFormLabel(conn.label);
    setFormApiKey("");
    setShowApiKey(false);
    setFormScopeMode(conn.scopeMode);
    setFormAllowedOrgIds(
      conn.allowedOrganizationIds.length > 0 ? conn.allowedOrganizationIds : [ctx.activeOrg.id],
    );
    setFormValidateNow(true);
    setShowConnectionForm(true);
    setFeedback(null);
  }

  function toggleAllowedOrg(orgId: string) {
    setFormAllowedOrgIds((prev) =>
      prev.includes(orgId) ? prev.filter((id) => id !== orgId) : [...prev, orgId],
    );
  }

  async function handleSaveConnection(e: React.FormEvent) {
    e.preventDefault();
    if (!ctx.canManageConnections) return;

    const cleanLabel = formLabel.trim();
    const cleanKey = formApiKey.trim();

    if (cleanLabel.length < 2) {
      setFeedback({
        kind: "error",
        message: t("Informe um nome com pelo menos 2 caracteres para identificar a conexão."),
      });
      return;
    }

    if (!editingConnectionId && cleanKey.length < 8) {
      setFeedback({
        kind: "error",
        message: t("Informe uma chave de API válida para cadastrar a conexão."),
      });
      return;
    }

    const allowedIds =
      formScopeMode === "all"
        ? []
        : Array.from(new Set([ctx.activeOrg.id, ...formAllowedOrgIds]));

    if (!ctx.canManageConnections || emAndamento.current) return;
    emAndamento.current = true;
    setBusyKey("save-connection");
    setFeedback(null);
    try {
      const actionRes = await saveProviderConnectionAction({
        orgIdDaAba: ctx.activeOrg.id,
        connectionId: editingConnectionId ?? undefined,
        provider: formProvider,
        label: cleanLabel,
        apiKey: cleanKey || undefined,
        scopeMode: formScopeMode,
        allowedOrganizationIds: allowedIds,
        validateNow: formValidateNow,
      });

      if (!actionRes.ok) {
        setFeedback({ kind: "error", message: actionRes.error });
        return;
      }

      setShowConnectionForm(false);
      setEditingConnectionId(null);
      setFormApiKey("");
      router.refresh();
      setFeedback({
        kind: "success",
        message: `${t("Conexão salva com sucesso.")} ${actionRes.data.discoveredCount} ${t("destino(s) remoto(s) sincronizado(s).")}`,
      });
    } catch {
      setFeedback({
        kind: "error",
        message: t("Não foi possível confirmar a operação. Confira o resultado antes de repetir."),
      });
    } finally {
      emAndamento.current = false;
      setBusyKey(null);
    }
  }

  async function handleSyncConnection(connectionId: string) {
    if (!ctx.canManageConnections || emAndamento.current) return;
    emAndamento.current = true;
    setBusyKey(`sync:${connectionId}`);
    setFeedback(null);
    try {
      const actionRes = await syncProviderConnectionAction({
        orgIdDaAba: ctx.activeOrg.id, connectionId,
      });
      if (!actionRes.ok) {
        setFeedback({ kind: "error", message: actionRes.error });
        return;
      }

      router.refresh();
      setFeedback({
        kind: "success",
        message: `${t("Sincronização concluída:")} ${actionRes.data.discoveredCount} ${t("conta(s)/canal(is) verificado(s).")}`,
      });
    } catch {
      setFeedback({
        kind: "error",
        message: t("Não foi possível confirmar a operação. Confira o resultado antes de repetir."),
      });
    } finally {
      emAndamento.current = false;
      setBusyKey(null);
    }
  }

  async function handleSaveDestinationGrant(dest: UnifiedOrgDestination) {
    const draft = getDraftForDestination(dest);
    if (
      draft.enabled &&
      dest.capabilities?.requiresExplicitTargetChat &&
      !draft.nativeTargetOverride.trim()
    ) {
      setFeedback({
        kind: "error",
        message: t(
          "Este destino exige informar o @canal ou ID numérico explícito antes de autorizar o uso.",
        ),
      });
      return;
    }

    if (!ctx.canManageConnections || emAndamento.current) return;
    emAndamento.current = true;
    setBusyKey(`grant:${dest.id}`);
    setFeedback(null);
    try {
      const actionRes = await saveDestinationGrantAction({
        orgIdDaAba: ctx.activeOrg.id,
        remoteDestinationUuid: dest.id,
        brandId: draft.brandId || null,
        enabled: draft.enabled,
        isPreferredProvider: draft.isPreferredProvider,
        minRole: draft.minRole,
        nativeTargetOverride: draft.nativeTargetOverride.trim() || null,
      });

      if (!actionRes.ok) {
        setFeedback({ kind: "error", message: actionRes.error });
        return;
      }

      setGrantDrafts((prev) => {
        const copy = { ...prev };
        delete copy[dest.id];
        return copy;
      });

      router.refresh();
      setFeedback({
        kind: "success",
        message: `${t("Autorização de destino salva para")} ${dest.displayName}.`,
      });
    } catch {
      setFeedback({
        kind: "error",
        message: t("Não foi possível confirmar a operação. Confira o resultado antes de repetir."),
      });
    } finally {
      emAndamento.current = false;
      setBusyKey(null);
    }
  }

  return (
    <div className="mx-auto flex w-full max-w-7xl min-w-0 flex-col gap-6">
      {/* Cabeçalho principal */}
      <header className="flex flex-wrap items-start justify-between gap-4">
        <div className="min-w-0">
          <h1 className="text-2xl font-semibold tracking-tight text-foreground">
            {t("Contas sociais, conectores e permissões por destino")}
          </h1>
          <p className="mt-1 max-w-3xl text-sm text-muted-foreground">
            {t(
              "Cadastre múltiplas conexões contratantes por provedor, escolha quais empresas podem enxergá-las e autorize individualmente cada página, perfil ou canal com papel mínimo e marca padrão.",
            )}
          </p>
        </div>

        {ctx.canManageConnections && (
          <Button
            type="button"
            size="sm"
            onClick={() => openNewConnectionForm()}
            className="shrink-0"
          >
            <Plus size={16} aria-hidden />
            <span>{t("Nova conexão contratante")}</span>
          </Button>
        )}
      </header>

      {/* Feedback de operação */}
      {feedback && (
        <div
          role={feedback.kind === "error" ? "alert" : "status"}
          className={cn(
            "flex items-center justify-between gap-3 rounded-xl border px-4 py-3 text-sm",
            feedback.kind === "error"
              ? "border-destructive/50 bg-destructive/10 text-destructive"
              : "border-emerald-500/40 bg-emerald-500/10 text-emerald-800 dark:text-emerald-200",
          )}
        >
          <div className="flex min-w-0 items-center gap-2">
            {feedback.kind === "error" ? (
              <WarningOctagon size={18} className="shrink-0" aria-hidden />
            ) : (
              <CheckCircle size={18} className="shrink-0" aria-hidden />
            )}
            <span className="break-words">{feedback.message}</span>
          </div>
          <button
            type="button"
            onClick={() => setFeedback(null)}
            aria-label={t("Fechar aviso")}
            className="rounded-md p-1 hover:bg-black/5 focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-hidden"
          >
            <X size={15} aria-hidden />
          </button>
        </div>
      )}

      {/* Aviso de permissão quando usuário é Gestor (não Admin) */}
      {!ctx.canManageConnections && (
        <section className="flex items-start gap-3 rounded-xl border bg-muted/30 p-4 text-xs text-muted-foreground">
          <Lock size={18} className="mt-0.5 shrink-0 text-foreground" aria-hidden />
          <div className="space-y-1">
            <p className="font-semibold text-foreground">
              {t("Credenciais contratantes protegidas por perfil Administrador")}
            </p>
            <p>
              {t(
                "Você pode sincronizar contas conectadas, inspecionar escopos e configurar as autorizações por destino desta empresa. Para cadastrar ou trocar chaves de API, solicite a um Administrador.",
              )}
            </p>
          </div>
        </section>
      )}

      {/* Régua explícita dos 4 estágios de verificação de identidade e publicação */}
      <section
        aria-label={t("Estágios de homologação de conta")}
        className="rounded-xl border bg-card p-4"
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <ShieldCheck size={18} className="text-primary" aria-hidden />
            <h2 className="text-sm font-semibold text-foreground">
              {t("Ciclo verificável de conexão e homologação")}
            </h2>
          </div>
          <span className="text-xs text-muted-foreground">
            {t("Empresa ativa:")}{" "}
            <strong className="font-medium text-foreground">{ctx.activeOrg.displayName}</strong>
          </span>
        </div>

        <ol className="mt-3 grid grid-cols-1 gap-2.5 sm:grid-cols-2 lg:grid-cols-4">
          {LIFECYCLE_STEPS.map((step) => (
            <li
              key={step.state}
              className="flex items-start gap-2.5 rounded-lg border bg-background/60 p-3"
            >
              <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full border bg-muted font-mono text-xs font-semibold text-foreground">
                {step.stepNumber}
              </span>
              <div className="min-w-0">
                <p className="text-xs font-semibold text-foreground">{t(step.title)}</p>
                <p className="mt-0.5 text-[11px] leading-relaxed text-muted-foreground">
                  {t(step.desc)}
                </p>
              </div>
            </li>
          ))}
        </ol>
      </section>

      {/* Alerta proeminente de destinos duplicados entre os dois provedores */}
      {liveDuplicateIdentities.length > 0 && (
        <section
          role="region"
          aria-label={t("Alerta de destinos duplicados entre conectores")}
          className="rounded-xl border border-amber-500/50 bg-amber-500/10 p-4"
        >
          <div className="flex items-start gap-2.5">
            <Warning
              size={20}
              weight="fill"
              className="mt-0.5 shrink-0 text-amber-600 dark:text-amber-400"
              aria-hidden
            />
            <div className="min-w-0 flex-1">
              <h2 className="text-sm font-semibold text-foreground">
                {t("Atenção: mesma identidade social detectada em múltiplos conectores")}
              </h2>
              <p className="mt-1 text-xs text-muted-foreground">
                {t(
                  "As contas abaixo foram descobertas em mais de uma conexão ou provedor simultaneamente. Marque apenas um conector como preferencial por destino para impedir publicações em duplicidade.",
                )}
              </p>

              <ul className="mt-3 space-y-2">
                {liveDuplicateIdentities.map((dup) => (
                  <li
                    key={dup.canonicalIdentityKey}
                    className="rounded-lg border border-amber-500/30 bg-card px-3 py-2.5 text-xs"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="font-semibold text-foreground">
                        {dup.networkLabel} ·{" "}
                        <code className="font-mono text-[11px] text-muted-foreground">
                          {dup.canonicalIdentityKey}
                        </code>
                      </span>
                      <Badge variant="outline" className="text-[11px]">
                        {dup.entries.length} {t("rotas detectadas")}
                      </Badge>
                    </div>
                    <div className="mt-1.5 flex flex-wrap gap-1.5">
                      {dup.entries.map((entry) => (
                        <span
                          key={`${dup.canonicalIdentityKey}:${entry.destinationId}`}
                          className="inline-flex items-center gap-1 rounded-md border bg-muted/50 px-2 py-0.5 text-[11px] text-foreground"
                        >
                          <strong>{entry.providerTitle}</strong>
                          <span className="text-muted-foreground">({entry.connectionLabel})</span>
                          <span>→ {entry.displayName}</span>
                        </span>
                      ))}
                    </div>
                  </li>
                ))}
              </ul>
            </div>
          </div>
        </section>
      )}

      {/* Catálogo de Provedores + Múltiplas Conexões Contratantes */}
      <section aria-label={t("Provedores e conexões contratantes")} className="space-y-4">
        <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
          {data.providerCatalog.map((provider) => {
            const list = connectionsByProvider.get(provider.id) ?? [];
            return (
              <div
                key={provider.id}
                className="flex flex-col justify-between rounded-xl border bg-card p-5"
              >
                <div>
                  <div className="flex flex-wrap items-start justify-between gap-2">
                    <div className="flex items-center gap-2">
                      <PlugsConnected size={20} className="text-primary" aria-hidden />
                      <h2 className="text-base font-semibold text-foreground">{provider.title}</h2>
                      <Badge variant="secondary" className="text-[11px]">
                        {provider.roleLabel}
                      </Badge>
                    </div>
                    <Badge variant="outline" className="font-mono text-[11px]">
                      {list.length} {t("conexão(ões)")}
                    </Badge>
                  </div>

                  <p className="mt-2 text-xs leading-relaxed text-muted-foreground">
                    {provider.summary}
                  </p>

                  {provider.supportsMultipleAccounts && (
                    <p className="mt-2 inline-flex items-center gap-1.5 text-[11px] font-medium text-emerald-700 dark:text-emerald-300">
                      <Check size={13} aria-hidden />
                      <span>
                        {t(
                          "Suporta 2, 3 ou mais contas contratantes independentes na mesma instalação",
                        )}
                      </span>
                    </p>
                  )}
                </div>

                <div className="mt-4 flex flex-wrap items-center justify-between gap-2 border-t pt-3">
                  <span className="text-xs text-muted-foreground">
                    {list.reduce((acc, c) => acc + c.discoveredDestinationsCount, 0)}{" "}
                    {t("destino(s) descoberto(s) neste conector")}
                  </span>
                  {ctx.canManageConnections && (
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      onClick={() => openNewConnectionForm(provider.id)}
                    >
                      <Plus size={14} aria-hidden />
                      <span>
                        {list.length === 0
                          ? t("Conectar primeira conta")
                          : t("Adicionar outra conexão")}
                      </span>
                    </Button>
                  )}
                </div>
              </div>
            );
          })}
        </div>

        {/* Formulário de cadastro / edição de conexão */}
        {showConnectionForm && ctx.canManageConnections && (
          <form
            onSubmit={handleSaveConnection}
            className="rounded-xl border border-primary/30 bg-card p-5 shadow-xs"
          >
            <div className="flex flex-wrap items-center justify-between gap-2 border-b pb-3">
              <div className="flex items-center gap-2">
                <Key size={18} className="text-primary" aria-hidden />
                <h3 className="text-base font-semibold text-foreground">
                  {editingConnectionId
                    ? t("Editar conexão contratante")
                    : t("Cadastrar conexão contratante de provedor")}
                </h3>
              </div>
              <Button
                type="button"
                size="sm"
                variant="ghost"
                onClick={() => {
                  setShowConnectionForm(false);
                  setEditingConnectionId(null);
                }}
              >
                <X size={15} aria-hidden />
                <span>{t("Cancelar")}</span>
              </Button>
            </div>

            <div className="mt-4 grid grid-cols-1 gap-4 md:grid-cols-2">
              <div className="space-y-1.5">
                <Label htmlFor="conn-provider">{t("Conector / Provedor social")}</Label>
                <select
                  id="conn-provider"
                  value={formProvider}
                  disabled={Boolean(editingConnectionId)}
                  onChange={(e) => setFormProvider(e.target.value as MarketingProviderId)}
                  className="flex h-9 w-full rounded-md border border-input bg-background px-3 text-sm text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-hidden disabled:opacity-60"
                >
                  {data.providerCatalog.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.title} ({p.roleLabel})
                    </option>
                  ))}
                </select>
              </div>

              <div className="space-y-1.5">
                <Label htmlFor="conn-label">{t("Nome da conexão contratante")}</Label>
                <Input
                  id="conn-label"
                  value={formLabel}
                  onChange={(e) => setFormLabel(e.target.value)}
                  placeholder={t("Ex.: Conta Agência Matriz, Operação Clínica Sul...")}
                  maxLength={90}
                  required
                />
              </div>

              <div className="space-y-1.5 md:col-span-2">
                <Label htmlFor="conn-apikey">
                  {editingConnectionId
                    ? t("Nova chave de API (deixe em branco para manter a chave atual cifrada)")
                    : t("Chave de API do conector")}
                </Label>
                <div className="flex items-center gap-2">
                  <Input
                    id="conn-apikey"
                    type={showApiKey ? "text" : "password"}
                    value={formApiKey}
                    onChange={(e) => setFormApiKey(e.target.value)}
                    placeholder={
                      editingConnectionId
                        ? t("Chave preservada com segurança — preencha apenas se desejar substituir")
                        : t("Cole a chave de API emitida no painel do conector")
                    }
                    autoComplete="off"
                    className="font-mono text-xs"
                  />
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    onClick={() => setShowApiKey((v) => !v)}
                    aria-label={showApiKey ? t("Ocultar chave") : t("Mostrar chave")}
                  >
                    {showApiKey ? <EyeSlash size={16} aria-hidden /> : <Eye size={16} aria-hidden />}
                  </Button>
                </div>
                <p className="text-[11px] text-muted-foreground">
                  {t(
                    "A chave nunca retorna ao navegador após salva: permanece cifrada em repouso e apenas os 4 dígitos finais ficam visíveis para auditoria.",
                  )}
                </p>
              </div>

              <div className="space-y-2 md:col-span-2">
                <Label>{t("Escopo de empresas autorizadas nesta conexão")}</Label>
                <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                  <button
                    type="button"
                    onClick={() => setFormScopeMode("selected")}
                    className={cn(
                      "flex flex-col items-start rounded-lg border p-3 text-left text-xs transition-colors focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-hidden",
                      formScopeMode === "selected"
                        ? "border-primary bg-primary/5"
                        : "bg-background hover:bg-muted/40",
                    )}
                  >
                    <span className="font-semibold text-foreground">
                      {t("Somente empresas selecionadas")}
                    </span>
                    <span className="mt-0.5 text-muted-foreground">
                      {t(
                        "Recomendado para multi-empresa: isola as páginas desta chave apenas nas empresas marcadas.",
                      )}
                    </span>
                  </button>

                  <button
                    type="button"
                    onClick={() => setFormScopeMode("all")}
                    className={cn(
                      "flex flex-col items-start rounded-lg border p-3 text-left text-xs transition-colors focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-hidden",
                      formScopeMode === "all"
                        ? "border-primary bg-primary/5"
                        : "bg-background hover:bg-muted/40",
                    )}
                  >
                    <span className="font-semibold text-foreground">{t("Todas as empresas")}</span>
                    <span className="mt-0.5 text-muted-foreground">
                      {t(
                        "Disponibiliza a descoberta de destinos para todas as empresas ativas da instalação.",
                      )}
                    </span>
                  </button>
                </div>

                {formScopeMode === "selected" && (
                  <div className="mt-2 rounded-lg border bg-muted/20 p-3">
                    <p className="text-xs font-medium text-foreground">
                      {t("Selecione quais empresas podem utilizar esta conexão:")}
                    </p>
                    <div className="mt-2 grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-3">
                      {ctx.eligibleOrgs.map((org) => {
                        const isActiveOrg = org.id === ctx.activeOrg.id;
                        const checked = isActiveOrg || formAllowedOrgIds.includes(org.id);
                        return (
                          <label
                            key={org.id}
                            className="flex cursor-pointer items-center gap-2 rounded-md border bg-card px-2.5 py-2 text-xs"
                          >
                            <input
                              type="checkbox"
                              checked={checked}
                              disabled={isActiveOrg}
                              onChange={() => toggleAllowedOrg(org.id)}
                              className="h-4 w-4 rounded-md border-input accent-primary focus-visible:ring-2 focus-visible:ring-ring"
                            />
                            <span className="min-w-0 truncate font-medium text-foreground">
                              {org.displayName}
                            </span>
                            {isActiveOrg && (
                              <Badge variant="secondary" className="ml-auto shrink-0 text-[10px]">
                                {t("Ativa")}
                              </Badge>
                            )}
                          </label>
                        );
                      })}
                    </div>
                  </div>
                )}
              </div>
            </div>

            <div className="mt-4 flex flex-wrap items-center justify-between gap-3 border-t pt-4">
              <label className="flex cursor-pointer items-center gap-2 text-xs text-foreground">
                <Switch
                  checked={formValidateNow}
                  onCheckedChange={(checked) => setFormValidateNow(Boolean(checked))}
                />
                <span>{t("Validar credencial e sincronizar contas remotas imediatamente")}</span>
              </label>

              <Button type="submit" size="sm" disabled={busyKey === "save-connection"}>
                {busyKey === "save-connection" ? (
                  <CircleNotch size={15} className="animate-spin" aria-hidden />
                ) : (
                  <Check size={15} aria-hidden />
                )}
                <span>
                  {editingConnectionId ? t("Salvar alterações da conexão") : t("Salvar conexão")}
                </span>
              </Button>
            </div>
          </form>
        )}

        {/* Lista de conexões cadastradas */}
        <div className="rounded-xl border bg-card p-5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <Plugs size={18} className="text-primary" aria-hidden />
              <h3 className="text-base font-semibold text-foreground">
                {t("Conexões contratantes registradas")}
              </h3>
            </div>
            <span className="text-xs text-muted-foreground">
              {connections.length} {t("conexão(ões) no total")}
            </span>
          </div>

          {connections.length === 0 ? (
            <div className="mt-4 rounded-lg border border-dashed p-6 text-center">
              <p className="text-sm font-medium text-foreground">
                {t("Nenhuma conexão de provedor cadastrada ainda")}
              </p>
              <p className="mt-1 text-xs text-muted-foreground">
                {t(
                  "Adicione uma chave de API em qualquer um dos conectores acima para descobrir páginas, perfis e canais.",
                )}
              </p>
            </div>
          ) : (
            <ul className="mt-4 divide-y">
              {connections.map((conn) => {
                const effectiveState: ConnectionLifecycleState =
                  conn.connectionState === "invalid" || conn.connectionState === "disabled"
                    ? conn.connectionState
                    : publishedConnIds.has(conn.id) || conn.connectionState === "publish_verified"
                      ? "publish_verified"
                      : conn.connectionState;
                const rank = resolveLifecycleRank(effectiveState);
                const appliesToActiveOrg =
                  conn.scopeMode === "all" ||
                  conn.allowedOrganizationIds.includes(ctx.activeOrg.id);
                const syncing = busyKey === `sync:${conn.id}`;

                return (
                  <li key={conn.id} className="flex flex-col gap-3 py-4 first:pt-0 last:pb-0">
                    <div className="flex flex-wrap items-start justify-between gap-3">
                      <div className="min-w-0 space-y-1">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="text-sm font-semibold text-foreground">{conn.label}</span>
                          <Badge variant="secondary" className="text-[11px]">
                            {conn.providerTitle}
                          </Badge>
                          <Badge
                            variant="outline"
                            className={cn("text-[11px]", getLifecycleBadgeClasses(effectiveState))}
                          >
                            {t(LIFECYCLE_LABELS[effectiveState])}
                          </Badge>
                          <span className="font-mono text-xs text-muted-foreground">
                            ••••{conn.keyLast4 || "••••"}
                          </span>
                        </div>

                        <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground">
                          <span className="inline-flex items-center gap-1">
                            <Buildings size={13} aria-hidden />
                            {conn.scopeMode === "all"
                              ? t("Escopo: Todas as empresas")
                              : `${t("Escopo: Somente empresas selecionadas")} (${conn.allowedOrganizationIds.length})`}
                          </span>
                          <span>·</span>
                          <span>
                            {conn.discoveredDestinationsCount} {t("conta(s)/canal(is) remoto(s)")}
                          </span>
                          <span>·</span>
                          <span className="inline-flex items-center gap-1">
                            <Clock size={13} aria-hidden />
                            {t("Última sincronização:")}{" "}
                            {formatMarketingDateTime(conn.lastSyncedAt, localeTag, tz)}
                          </span>
                          {!appliesToActiveOrg && (
                            <Badge variant="outline" className="text-[10px]">
                              {t("Fora do escopo da empresa ativa")}
                            </Badge>
                          )}
                        </div>
                      </div>

                      <div className="flex flex-wrap items-center gap-2">
                        <Button
                          type="button"
                          size="sm"
                          variant="outline"
                          disabled={syncing}
                          onClick={() => handleSyncConnection(conn.id)}
                        >
                          {syncing ? (
                            <CircleNotch size={14} className="animate-spin" aria-hidden />
                          ) : (
                            <ArrowsClockwise size={14} aria-hidden />
                          )}
                          <span>{t("Sincronizar contas remotas")}</span>
                        </Button>

                        {ctx.canManageConnections && (
                          <Button
                            type="button"
                            size="sm"
                            variant="ghost"
                            onClick={() => openEditConnectionForm(conn)}
                          >
                            <PencilSimple size={14} aria-hidden />
                            <span>{t("Editar")}</span>
                          </Button>
                        )}
                      </div>
                    </div>

                    {/* Mini indicador visual dos 4 estágios na própria conexão */}
                    <div className="grid grid-cols-2 gap-1.5 sm:grid-cols-4">
                      {LIFECYCLE_STEPS.map((st) => {
                        const reached = rank >= st.stepNumber;
                        return (
                          <div
                            key={`${conn.id}:${st.state}`}
                            className={cn(
                              "flex items-center gap-1.5 rounded-md border px-2.5 py-1 text-[11px]",
                              reached
                                ? "border-emerald-500/30 bg-emerald-500/5 text-foreground"
                                : "border-border/60 bg-muted/20 text-muted-foreground",
                            )}
                          >
                            {reached ? (
                              <CheckCircle
                                size={13}
                                weight="fill"
                                className="shrink-0 text-emerald-600"
                                aria-hidden
                              />
                            ) : (
                              <span className="h-2 w-2 shrink-0 rounded-full bg-muted-foreground/40" />
                            )}
                            <span className="truncate">{t(st.title)}</span>
                          </div>
                        );
                      })}
                    </div>

                    {conn.lastError && (
                      <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-destructive/40 bg-destructive/5 px-3 py-2 text-xs text-destructive">
                        <span>
                          <strong>{t("Diagnóstico da credencial:")}</strong> {conn.lastError}
                        </span>
                        {ctx.canManageConnections && (
                          <button
                            type="button"
                            onClick={() => openEditConnectionForm(conn)}
                            className="font-medium underline hover:no-underline focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-hidden"
                          >
                            {t("Atualizar chave de API")}
                          </button>
                        )}
                      </div>
                    )}
                  </li>
                );
              })}
            </ul>
          )}
        </div>
      </section>

      {/* Autorização Granular por Destino (Página / Perfil / Canal) para a Empresa Ativa */}
      <section
        aria-label={t("Autorização granular por destino na empresa ativa")}
        className="rounded-xl border bg-card p-5"
      >
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0">
            <div className="flex items-center gap-2">
              <Globe size={18} className="text-primary" aria-hidden />
              <h2 className="text-base font-semibold text-foreground">
                {t("Identidades verificadas e autorização por destino")}
              </h2>
            </div>
            <p className="mt-1 text-xs text-muted-foreground">
              {t(
                "Defina exatamente qual página, canal ou perfil pertence à empresa ativa, qual papel mínimo pode operar, a marca padrão e qual conector é preferencial.",
              )}
            </p>
          </div>
          <Badge variant="outline" className="text-xs">
            {orgDestinations.filter((d) => (grantDrafts[d.id]?.enabled ?? d.grantEnabled)).length}{" "}
            {t("autorizado(s) para")} {ctx.activeOrg.displayName}
          </Badge>
        </div>

        {/* Barra de filtros dos destinos */}
        <div className="mt-4 grid grid-cols-1 gap-2.5 sm:grid-cols-2 lg:grid-cols-4">
          <div className="relative">
            <MagnifyingGlass
              size={15}
              className="pointer-events-none absolute top-1/2 left-3 -translate-y-1/2 text-muted-foreground"
              aria-hidden
            />
            <Input
              value={destSearch}
              onChange={(e) => setDestSearch(e.target.value)}
              placeholder={t("Buscar página, @handle ou ID...")}
              aria-label={t("Buscar destino social")}
              className="pl-8 text-xs"
            />
          </div>

          <select
            value={destProviderFilter}
            onChange={(e) => setDestProviderFilter(e.target.value)}
            aria-label={t("Filtrar destinos por provedor")}
            className="flex h-9 w-full rounded-md border border-input bg-background px-3 text-xs text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-hidden"
          >
            <option value="all">{t("Todos os provedores")}</option>
            {data.providerCatalog.map((p) => (
              <option key={p.id} value={p.id}>
                {p.title}
              </option>
            ))}
          </select>

          <select
            value={destNetworkFilter}
            onChange={(e) => setDestNetworkFilter(e.target.value)}
            aria-label={t("Filtrar destinos por rede")}
            className="flex h-9 w-full rounded-md border border-input bg-background px-3 text-xs text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-hidden"
          >
            <option value="all">{t("Todas as redes")}</option>
            {availableMatrixNetworks.map((net) => (
              <option key={net} value={net}>
                {getNetworkLabel(net)}
              </option>
            ))}
          </select>

          <select
            value={destStatusFilter}
            onChange={(e) =>
              setDestStatusFilter(e.target.value as typeof destStatusFilter)
            }
            aria-label={t("Filtrar destinos por situação")}
            className="flex h-9 w-full rounded-md border border-input bg-background px-3 text-xs text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-hidden"
          >
            <option value="all">{t("Todos os destinos elegíveis")}</option>
            <option value="authorized">{t("Autorizados nesta empresa")}</option>
            <option value="blocked">{t("Não autorizados nesta empresa")}</option>
            <option value="needs_reconnection">{t("Com escopo pendente / reconexão")}</option>
            <option value="duplicated">{t("Com identidade duplicada")}</option>
          </select>
        </div>

        {filteredDestinations.length === 0 ? (
          <div className="mt-4 rounded-lg border border-dashed p-6 text-center">
            <p className="text-sm font-medium text-foreground">
              {orgDestinations.length === 0
                ? t("Nenhum destino remoto sincronizado para o escopo desta empresa")
                : t("Nenhum destino corresponde aos filtros selecionados")}
            </p>
            <p className="mt-1 text-xs text-muted-foreground">
              {orgDestinations.length === 0
                ? t(
                    "Conecte uma chave de API acima ou clique em Sincronizar contas remotas para listar páginas, perfis e canais.",
                  )
                : t("Limpe a busca ou ajuste os filtros acima para visualizar todos os destinos.")}
            </p>
          </div>
        ) : (
          <div className="mt-4 space-y-3">
            {filteredDestinations.map((dest) => {
              const draft = getDraftForDestination(dest);
              const savingThis = busyKey === `grant:${dest.id}`;
              const needsScopeReconnection =
                dest.missingScopes.length > 0 ||
                dest.healthStatus === "warning" ||
                dest.healthStatus === "error" ||
                dest.remoteStatus !== "ACTIVE" ||
                dest.effectiveLifecycleState === "invalid";
              const requiresExplicitTarget = Boolean(
                dest.capabilities?.requiresExplicitTargetChat,
              );

              return (
                <article
                  key={dest.id}
                  className={cn(
                    "rounded-xl border p-4 transition-colors",
                    draft.enabled ? "bg-background" : "bg-muted/20",
                  )}
                >
                  {/* Linha superior: Identidade verificada + Estado explícito */}
                  <div className="flex flex-wrap items-start justify-between gap-3">
                    <div className="min-w-0 space-y-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <Badge variant="default" className="text-[11px]">
                          {dest.networkLabel}
                        </Badge>
                        <Badge variant="secondary" className="text-[11px]">
                          {dest.providerTitle}
                        </Badge>
                        <span className="text-sm font-semibold text-foreground">
                          {dest.displayName}
                        </span>
                        {dest.handle && (
                          <span className="font-mono text-xs text-muted-foreground">
                            {dest.handle.startsWith("@") ? dest.handle : `@${dest.handle}`}
                          </span>
                        )}
                      </div>

                      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground">
                        <span>
                          {t("Conexão:")} <strong className="text-foreground">{dest.connectionLabel}</strong>
                        </span>
                        <span>·</span>
                        <span>
                          {t("Tipo:")}{" "}
                          {dest.capabilities?.accountTypeLabel ?? dest.accountType}
                        </span>
                        <span>·</span>
                        <span>
                          {t("Empresa autorizada:")}{" "}
                          <strong className="text-foreground">
                            {draft.enabled
                              ? ctx.activeOrg.displayName
                              : t("Não autorizado nesta empresa")}
                          </strong>
                        </span>
                        <span>·</span>
                        <span>
                          {t("Última sincronização:")}{" "}
                          {formatMarketingDateTime(dest.syncedAt, localeTag, tz)}
                        </span>
                      </div>

                      <div className="flex flex-wrap items-center gap-2 text-[11px] text-muted-foreground">
                        <span className="font-mono">
                          ID: {dest.nativePlatformId ?? dest.remoteDestinationId}
                        </span>
                        {dest.canonicalIdentityKey && (
                          <span className="rounded-md bg-muted px-1.5 py-0.5 font-mono">
                            {dest.canonicalIdentityKey}
                          </span>
                        )}
                        {dest.publishVerifiedAt && (
                          <span className="text-emerald-700 dark:text-emerald-300">
                            {t("Homologada em")}{" "}
                            {formatMarketingDateTime(dest.publishVerifiedAt, localeTag, tz)}
                          </span>
                        )}
                      </div>
                    </div>

                    <div className="flex flex-wrap items-center gap-2">
                      <Badge
                        variant="outline"
                        className={cn(
                          "text-[11px]",
                          getLifecycleBadgeClasses(dest.effectiveLifecycleState),
                        )}
                      >
                        {t(LIFECYCLE_LABELS[dest.effectiveLifecycleState])}
                      </Badge>
                      {draft.isPreferredProvider && (
                        <Badge variant="secondary" className="text-[11px]">
                          <Sparkle size={12} className="mr-1" aria-hidden />
                          {t("Conector preferencial")}
                        </Badge>
                      )}
                    </div>
                  </div>

                  {/* Alerta individual de duplicidade */}
                  {dest.duplicateIdentityWarning && (
                    <div className="mt-3 flex items-start gap-2 rounded-lg border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-xs text-amber-900 dark:text-amber-200">
                      <Warning size={15} weight="fill" className="mt-0.5 shrink-0" aria-hidden />
                      <span>{dest.duplicateIdentityWarning}</span>
                    </div>
                  )}

                  {/* Orientação clara de reconexão quando faltar escopo ou saúde degradada */}
                  {needsScopeReconnection && (
                    <div className="mt-3 rounded-lg border border-amber-500/50 bg-amber-500/5 p-3 text-xs">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <p className="font-semibold text-foreground">
                          {dest.missingScopes.length > 0
                            ? t("Permissões / escopos pendentes detectados nesta conta")
                            : t("Esta conta requer revalidação ou reconexão no conector")}
                        </p>
                        <Button
                          type="button"
                          size="sm"
                          variant="outline"
                          className="h-7 text-xs"
                          disabled={busyKey === `sync:${dest.connectionId}`}
                          onClick={() => handleSyncConnection(dest.connectionId)}
                        >
                          <ArrowsClockwise size={13} aria-hidden />
                          <span>{t("Revalidar após reconectar")}</span>
                        </Button>
                      </div>

                      {dest.missingScopes.length > 0 && (
                        <div className="mt-2 flex flex-wrap items-center gap-1.5">
                          <span className="text-muted-foreground">{t("Escopos em falta:")}</span>
                          {dest.missingScopes.map((sc) => (
                            <code
                              key={sc}
                              className="rounded-md border border-destructive/40 bg-destructive/10 px-1.5 py-0.5 font-mono text-[11px] text-destructive"
                            >
                              {sc}
                            </code>
                          ))}
                        </div>
                      )}

                      <p className="mt-2 text-muted-foreground">
                        {t(
                          "Como resolver: 1) Abra o painel do conector desta conexão e refaça o vínculo OAuth da conta marcando todas as permissões listadas acima; 2) Volte a esta tela e clique em Revalidar após reconectar.",
                        )}
                      </p>
                    </div>
                  )}

                  {/* Escopos concedidos */}
                  {dest.grantedScopes.length > 0 && (
                    <div className="mt-3 flex flex-wrap items-center gap-1.5 text-[11px]">
                      <span className="text-muted-foreground">{t("Escopos ativos:")}</span>
                      {dest.grantedScopes.map((sc) => (
                        <code
                          key={sc}
                          className="rounded-md border bg-muted/40 px-1.5 py-0.5 font-mono text-[10px] text-foreground"
                        >
                          {sc}
                        </code>
                      ))}
                    </div>
                  )}

                  {/* Controles granulares de permissão na empresa ativa */}
                  <div className="mt-4 grid grid-cols-1 gap-3 border-t pt-3 sm:grid-cols-2 lg:grid-cols-5">
                    <label className="flex cursor-pointer items-center gap-2.5 rounded-lg border bg-card px-3 py-2 text-xs">
                      <Switch
                        checked={draft.enabled}
                        onCheckedChange={(checked) =>
                          updateDraft(dest, { enabled: Boolean(checked) })
                        }
                      />
                      <span className="font-medium text-foreground">
                        {draft.enabled ? t("Autorizado na empresa") : t("Bloqueado na empresa")}
                      </span>
                    </label>

                    <div className="space-y-1">
                      <Label htmlFor={`role-${dest.id}`} className="text-[11px] text-muted-foreground">
                        {t("Papel mínimo que opera")}
                      </Label>
                      <select
                        id={`role-${dest.id}`}
                        value={draft.minRole}
                        onChange={(e) =>
                          updateDraft(dest, {
                            minRole: e.target.value as "agent" | "manager" | "admin",
                          })
                        }
                        className="flex h-8 w-full rounded-md border border-input bg-background px-2.5 text-xs text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-hidden"
                      >
                        <option value="agent">{t(MIN_ROLE_LABELS.agent)}</option>
                        <option value="manager">{t(MIN_ROLE_LABELS.manager)}</option>
                        <option value="admin">{t(MIN_ROLE_LABELS.admin)}</option>
                      </select>
                    </div>

                    <div className="space-y-1">
                      <Label htmlFor={`brand-${dest.id}`} className="text-[11px] text-muted-foreground">
                        {t("Marca / Unidade padrão")}
                      </Label>
                      <select
                        id={`brand-${dest.id}`}
                        value={draft.brandId}
                        onChange={(e) => updateDraft(dest, { brandId: e.target.value })}
                        className="flex h-8 w-full rounded-md border border-input bg-background px-2.5 text-xs text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-hidden"
                      >
                        <option value="">{t("Sem marca fixa (todas)")}</option>
                        {ctx.brands.map((b) => (
                          <option key={b.id} value={b.id}>
                            {b.name}
                          </option>
                        ))}
                      </select>
                    </div>

                    <label className="flex cursor-pointer items-center gap-2.5 rounded-lg border bg-card px-3 py-2 text-xs">
                      <Switch
                        checked={draft.isPreferredProvider}
                        onCheckedChange={(checked) =>
                          updateDraft(dest, { isPreferredProvider: Boolean(checked) })
                        }
                      />
                      <span className="font-medium text-foreground">
                        {t("Conector preferencial")}
                      </span>
                    </label>

                    <div className="flex items-end justify-end">
                      <Button
                        type="button"
                        size="sm"
                        variant={draft.dirty ? "default" : "outline"}
                        disabled={savingThis}
                        onClick={() => handleSaveDestinationGrant(dest)}
                        className="w-full lg:w-auto"
                      >
                        {savingThis ? (
                          <CircleNotch size={14} className="animate-spin" aria-hidden />
                        ) : (
                          <Check size={14} aria-hidden />
                        )}
                        <span>{t("Salvar autorização")}</span>
                      </Button>
                    </div>

                    {(requiresExplicitTarget || draft.nativeTargetOverride.length > 0) && (
                      <div className="space-y-1 sm:col-span-2 lg:col-span-5">
                        <Label
                          htmlFor={`target-${dest.id}`}
                          className="text-[11px] text-muted-foreground"
                        >
                          {requiresExplicitTarget
                            ? t("Canal ou grupo de destino obrigatório (@canal ou -100...)")
                            : t("Identificador nativo explícito (opcional)")}
                        </Label>
                        <Input
                          id={`target-${dest.id}`}
                          value={draft.nativeTargetOverride}
                          onChange={(e) =>
                            updateDraft(dest, { nativeTargetOverride: e.target.value })
                          }
                          placeholder={t("Ex.: @meucanaloficial ou -1001234567890")}
                          className="h-8 font-mono text-xs"
                        />
                      </div>
                    )}
                  </div>
                </article>
              );
            })}
          </div>
        )}
      </section>

      {/* Matriz Verificável de Capacidades */}
      <section
        aria-label={t("Matriz verificável de capacidades por conector e rede")}
        className="rounded-xl border bg-card p-5"
      >
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0">
            <div className="flex items-center gap-2">
              <Funnel size={18} className="text-primary" aria-hidden />
              <h2 className="text-base font-semibold text-foreground">
                {t("Matriz verificável de capacidades")}
              </h2>
            </div>
            <p className="mt-1 max-w-3xl text-xs text-muted-foreground">
              {t(
                "Contrato auditável por provedor, rede e tipo de conta: formatos aceitos, limites de caracteres e mídias, operações suportadas, escopos exigidos e situação real de homologação.",
              )}
            </p>
          </div>
          <Badge variant="outline" className="font-mono text-xs">
            {filteredCapabilityMatrix.length} / {data.capabilityMatrix.length} {t("perfis técnicos")}
          </Badge>
        </div>

        {/* Filtros da matriz */}
        <div className="mt-4 grid grid-cols-1 gap-2.5 sm:grid-cols-3">
          <select
            value={matrixProviderFilter}
            onChange={(e) => setMatrixProviderFilter(e.target.value)}
            aria-label={t("Filtrar matriz por provedor")}
            className="flex h-9 w-full rounded-md border border-input bg-background px-3 text-xs text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-hidden"
          >
            <option value="all">{t("Todos os provedores")}</option>
            {data.providerCatalog.map((p) => (
              <option key={p.id} value={p.id}>
                {p.title}
              </option>
            ))}
          </select>

          <select
            value={matrixNetworkFilter}
            onChange={(e) => setMatrixNetworkFilter(e.target.value)}
            aria-label={t("Filtrar matriz por rede")}
            className="flex h-9 w-full rounded-md border border-input bg-background px-3 text-xs text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-hidden"
          >
            <option value="all">{t("Todas as redes")}</option>
            {availableMatrixNetworks.map((net) => (
              <option key={net} value={net}>
                {getNetworkLabel(net)}
              </option>
            ))}
          </select>

          <select
            value={matrixStatusFilter}
            onChange={(e) => setMatrixStatusFilter(e.target.value)}
            aria-label={t("Filtrar matriz por situação do teste")}
            className="flex h-9 w-full rounded-md border border-input bg-background px-3 text-xs text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-hidden"
          >
            <option value="all">{t("Todas as situações de teste")}</option>
            <option value="verified_live">{t(VERIFICATION_STATUS_LABELS.verified_live)}</option>
            <option value="verified_automated">
              {t(VERIFICATION_STATUS_LABELS.verified_automated)}
            </option>
            <option value="awaiting_live_credential">
              {t(VERIFICATION_STATUS_LABELS.awaiting_live_credential)}
            </option>
            <option value="unsupported_by_provider">
              {t(VERIFICATION_STATUS_LABELS.unsupported_by_provider)}
            </option>
          </select>
        </div>

        {/* Visão Desktop (lg+): Tabela responsiva sem overflow horizontal */}
        <div className="mt-4 hidden lg:block">
          <table className="w-full table-fixed border-collapse text-left text-xs">
            <thead>
              <tr className="border-b text-[11px] font-semibold text-muted-foreground">
                <th className="w-[16%] py-2.5 pr-3">{t("Provedor × Rede × Conta")}</th>
                <th className="w-[22%] px-3 py-2.5">{t("Formatos e limites")}</th>
                <th className="w-[22%] px-3 py-2.5">{t("Operações suportadas")}</th>
                <th className="w-[20%] px-3 py-2.5">{t("Escopos exigidos")}</th>
                <th className="w-[20%] py-2.5 pl-3">{t("Situação do teste e notas")}</th>
              </tr>
            </thead>
            <tbody className="divide-y align-top">
              {filteredCapabilityMatrix.map((entry) => (
                <tr key={entry.key} className="hover:bg-muted/20">
                  <td className="py-3 pr-3">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <Badge variant="secondary" className="text-[10px]">
                        {entry.providerTitle}
                      </Badge>
                      <span className="font-semibold text-foreground">{entry.networkLabel}</span>
                    </div>
                    <p className="mt-1 break-words text-[11px] text-muted-foreground">
                      {entry.accountTypeLabel}
                    </p>
                  </td>

                  <td className="px-3 py-3">
                    <div className="flex flex-wrap gap-1">
                      {entry.supportedFormats.map((fmt) => (
                        <Badge key={fmt} variant="outline" className="text-[10px]">
                          {t(CONTENT_FORMAT_LABELS[fmt])}
                        </Badge>
                      ))}
                    </div>
                    <p className="mt-1.5 text-[11px] text-muted-foreground">
                      {t("Texto máx.:")} {entry.maxTextChars} · {t("Mídias máx.:")}{" "}
                      {entry.maxMediaItems}
                      {entry.requiresMedia ? ` · ${t("Exige mídia")}` : ""}
                      {entry.requiresVideo ? ` · ${t("Exige vídeo")}` : ""}
                      {entry.requiresTitle ? ` · ${t("Exige título")}` : ""}
                      {entry.requiresExplicitTargetChat ? ` · ${t("Exige @canal/ID")}` : ""}
                    </p>
                  </td>

                  <td className="px-3 py-3">
                    <div className="flex flex-wrap gap-1">
                      {entry.supportedOperations.map((op) => (
                        <span
                          key={op}
                          className="rounded-md bg-muted px-1.5 py-0.5 text-[10px] text-foreground"
                        >
                          {t(OPERATION_LABELS[op])}
                        </span>
                      ))}
                    </div>
                  </td>

                  <td className="px-3 py-3">
                    <div className="flex flex-wrap gap-1">
                      {entry.requiredPermissions.map((perm) => (
                        <code
                          key={perm}
                          className="break-all rounded-md border bg-background px-1.5 py-0.5 font-mono text-[10px] text-foreground"
                        >
                          {perm}
                        </code>
                      ))}
                    </div>
                  </td>

                  <td className="py-3 pl-3">
                    <Badge
                      variant="outline"
                      className={cn(
                        "whitespace-normal text-[10px]",
                        getVerificationBadgeClasses(entry.verificationStatus),
                      )}
                    >
                      {t(VERIFICATION_STATUS_LABELS[entry.verificationStatus])}
                    </Badge>
                    <p className="mt-1.5 break-words text-[11px] leading-relaxed text-muted-foreground">
                      {entry.notes}
                    </p>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>

        {/* Visão Mobile e Tablet (< lg): Cartões empilhados sem rolagem horizontal */}
        <div className="mt-4 space-y-3 lg:hidden">
          {filteredCapabilityMatrix.map((entry) => (
            <article key={entry.key} className="space-y-2.5 rounded-lg border bg-background p-3.5 text-xs">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex flex-wrap items-center gap-1.5">
                  <Badge variant="secondary" className="text-[10px]">
                    {entry.providerTitle}
                  </Badge>
                  <span className="font-semibold text-foreground">{entry.networkLabel}</span>
                  <span className="text-muted-foreground">· {entry.accountTypeLabel}</span>
                </div>
                <Badge
                  variant="outline"
                  className={cn(
                    "text-[10px]",
                    getVerificationBadgeClasses(entry.verificationStatus),
                  )}
                >
                  {t(VERIFICATION_STATUS_LABELS[entry.verificationStatus])}
                </Badge>
              </div>

              <div>
                <p className="text-[11px] font-medium text-muted-foreground">{t("Formatos:")}</p>
                <div className="mt-1 flex flex-wrap gap-1">
                  {entry.supportedFormats.map((fmt) => (
                    <Badge key={fmt} variant="outline" className="text-[10px]">
                      {t(CONTENT_FORMAT_LABELS[fmt])}
                    </Badge>
                  ))}
                </div>
                <p className="mt-1 text-[11px] text-muted-foreground">
                  {t("Texto máx.:")} {entry.maxTextChars} · {t("Mídias máx.:")} {entry.maxMediaItems}
                  {entry.requiresMedia ? ` · ${t("Exige mídia")}` : ""}
                  {entry.requiresVideo ? ` · ${t("Exige vídeo")}` : ""}
                  {entry.requiresTitle ? ` · ${t("Exige título")}` : ""}
                  {entry.requiresExplicitTargetChat ? ` · ${t("Exige @canal/ID")}` : ""}
                </p>
              </div>

              <div>
                <p className="text-[11px] font-medium text-muted-foreground">{t("Operações:")}</p>
                <div className="mt-1 flex flex-wrap gap-1">
                  {entry.supportedOperations.map((op) => (
                    <span
                      key={op}
                      className="rounded-md bg-muted px-1.5 py-0.5 text-[10px] text-foreground"
                    >
                      {t(OPERATION_LABELS[op])}
                    </span>
                  ))}
                </div>
              </div>

              <div>
                <p className="text-[11px] font-medium text-muted-foreground">{t("Escopos:")}</p>
                <div className="mt-1 flex flex-wrap gap-1">
                  {entry.requiredPermissions.map((perm) => (
                    <code
                      key={perm}
                      className="break-all rounded-md border bg-muted/40 px-1.5 py-0.5 font-mono text-[10px] text-foreground"
                    >
                      {perm}
                    </code>
                  ))}
                </div>
              </div>

              <div className="flex items-start gap-1.5 border-t pt-2 text-[11px] text-muted-foreground">
                <Info size={14} className="mt-0.5 shrink-0" aria-hidden />
                <span className="break-words">{entry.notes}</span>
              </div>
            </article>
          ))}
        </div>
      </section>
    </div>
  );
}
