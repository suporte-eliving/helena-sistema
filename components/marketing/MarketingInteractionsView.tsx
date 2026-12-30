"use client";
import { randomId } from "@/lib/random-id";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import {
  saveMarketingSavedReplyAction,
  updateSocialInteractionAction,
} from "@/app/app/marketing/actions";
import type {
  MarketingInteractionRecord,
  MarketingSavedReplyRecord,
  MarketingTeamMember,
  MarketingWorkspaceContext,
} from "@/app/app/marketing/_lib/types";
import { formatMarketingDateTime } from "@/components/marketing/date-format";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import { useTagDeIdioma } from "@/hooks/i18n/useLocaleDeData";
import { useT } from "@/hooks/i18n/useT";
import { useTelefoneExemplo } from "@/hooks/contacts/useTelefoneExemplo";
import {
  MARKETING_NETWORKS,
  getNetworkLabel,
  getProviderTitle,
} from "@/lib/channels/marketing/contracts";
import {
  ArrowBendUpLeft,
  ArrowRight,
  ArrowSquareOut,
  ArrowsClockwise,
  ChatsCircle,
  CheckCircle,
  CircleNotch,
  Clock,
  FileText,
  Funnel,
  Inbox,
  Kanban,
  MagnifyingGlass,
  Note,
  PaperPlaneTilt,
  Plus,
  Tag,
  UserCircle,
  Users,
  Warning,
  X,
} from "@/lib/ui/icons";
import { cn } from "@/lib/utils";
import { checkDirectReplySupport } from "@/lib/channels/marketing/reply-capabilities";
import type { InboxSyncKind } from "@/lib/channels/marketing/inbox-sync";

interface InboxSyncAccount {
  grantId: string;
  label: string;
  kinds: InboxSyncKind[];
}

const INTERACTION_TYPE_LABELS = {
  comment: "Comentário",
  mention: "Menção",
  review: "Avaliação",
  dm: "Mensagem direta",
} as const;

const INTERACTION_STATUS_LABELS = {
  unresolved: "Não resolvida",
  in_progress: "Em atendimento",
  resolved: "Resolvida",
} as const;

interface PipelineOption {
  id: string;
  name: string;
  is_default?: boolean;
}

interface StageOption {
  id: string;
  name: string;
  is_won: boolean;
  is_lost: boolean;
}

interface ApiInteractionRow {
  id?: string;
  organization_id?: string;
  post_id?: string | null;
  contact_id?: string | null;
  conversation_id?: string | null;
  provider?: string;
  provider_title?: string;
  network?: string;
  interaction_kind?: string;
  external_interaction_id?: string;
  author_name?: string | null;
  author_handle?: string | null;
  rating?: number | null;
  body?: string;
  resolution_status?: string;
  assignee_user_id?: string | null;
  tags?: unknown[];
  internal_notes?: unknown;
  reply_window_expires_at?: string | null;
  last_replied_at?: string | null;
  last_reply_text?: string | null;
  occurred_at?: string;
  linked_contact?: { id?: string; name?: string | null } | null;
}

function formatInternalNotes(raw: unknown): string {
  if (typeof raw === "string") return raw;
  if (Array.isArray(raw)) {
    return raw
      .map((entry) => {
        if (typeof entry === "string") return entry;
        if (entry && typeof entry === "object" && "body" in entry) {
          const rec = entry as { body?: unknown; created_at?: unknown };
          return typeof rec.body === "string" ? rec.body : "";
        }
        return "";
      })
      .filter((txt) => txt.trim().length > 0)
      .join("\n\n");
  }
  return "";
}

function mapApiRowToRecord(
  row: ApiInteractionRow,
  memberMap: Map<string, string>,
  fallbackOrgId: string,
): MarketingInteractionRecord {
  const kindRaw = String(row.interaction_kind ?? "");
  const interactionType: MarketingInteractionRecord["interactionType"] =
    kindRaw === "comment" || kindRaw === "dm" || kindRaw === "review" ? kindRaw : "mention";

  const statusRaw = String(row.resolution_status ?? "unresolved");
  const status: MarketingInteractionRecord["status"] =
    statusRaw === "in_progress" || statusRaw === "resolved" ? statusRaw : "unresolved";

  const assigneeUserId = typeof row.assignee_user_id === "string" ? row.assignee_user_id : null;
  const contactId = typeof row.contact_id === "string" ? row.contact_id : null;

  return {
    id: String(row.id ?? ""),
    organizationId: String(row.organization_id ?? fallbackOrgId),
    brandId: null,
    postId: typeof row.post_id === "string" ? row.post_id : null,
    postTitle: null,
    provider: row.provider_title ?? getProviderTitle(String(row.provider ?? "")),
    platform: String(row.network ?? ""),
    interactionType,
    externalId: String(row.external_interaction_id ?? ""),
    authorName: typeof row.author_name === "string" ? row.author_name : null,
    authorHandle: typeof row.author_handle === "string" ? row.author_handle : null,
    rating: typeof row.rating === "number" ? row.rating : null,
    body: String(row.body ?? ""),
    status,
    assigneeUserId,
    assigneeName: assigneeUserId ? (memberMap.get(assigneeUserId) ?? null) : null,
    contactId,
    contactName:
      row.linked_contact && typeof row.linked_contact.name === "string"
        ? row.linked_contact.name
        : null,
    conversationId: typeof row.conversation_id === "string" ? row.conversation_id : null,
    tags: Array.isArray(row.tags) ? row.tags.map(String) : [],
    internalNotes: formatInternalNotes(row.internal_notes),
    replyWindowExpiresAt:
      typeof row.reply_window_expires_at === "string" ? row.reply_window_expires_at : null,
    repliedText: typeof row.last_reply_text === "string" ? row.last_reply_text : null,
    repliedAt: typeof row.last_replied_at === "string" ? row.last_replied_at : null,
    occurredAt: String(row.occurred_at ?? new Date().toISOString()),
  };
}

export interface MarketingInteractionsViewProps {
  ctx: MarketingWorkspaceContext;
  initialData: {
    interactions: MarketingInteractionRecord[];
    savedReplies: MarketingSavedReplyRecord[];
    members: MarketingTeamMember[];
    crmContacts: Array<{ id: string; label: string }>;
  };
  initialFilters?: {
    tipo?: string;
    rede?: string;
    status?: string;
  };
}

export function MarketingInteractionsView({
  ctx,
  initialData,
  initialFilters,
}: MarketingInteractionsViewProps) {
  const t = useT();
  const router = useRouter();
  const localeTag = useTagDeIdioma();
  const telefoneExemplo = useTelefoneExemplo();
  const tz = ctx.activeOrg.timezone;
  const replyInputRef = useRef<HTMLTextAreaElement | null>(null);

  const [interactionsOverride, setInteractionsOverride] = useState<{
    base: MarketingInteractionRecord[];
    list: MarketingInteractionRecord[];
  } | null>(null);
  const interactions = useMemo(
    () =>
      interactionsOverride && interactionsOverride.base === initialData.interactions
        ? interactionsOverride.list
        : initialData.interactions,
    [interactionsOverride, initialData.interactions],
  );
  const setInteractions = useCallback(
    (
      updater:
        | MarketingInteractionRecord[]
        | ((prev: MarketingInteractionRecord[]) => MarketingInteractionRecord[]),
    ) => {
      setInteractionsOverride((prev) => {
        const current =
          prev && prev.base === initialData.interactions ? prev.list : initialData.interactions;
        const next = typeof updater === "function" ? updater(current) : updater;
        return { base: initialData.interactions, list: next };
      });
    },
    [initialData.interactions],
  );

  const [savedRepliesOverride, setSavedRepliesOverride] = useState<{
    base: MarketingSavedReplyRecord[];
    list: MarketingSavedReplyRecord[];
  } | null>(null);
  const savedReplies = useMemo(
    () =>
      savedRepliesOverride && savedRepliesOverride.base === initialData.savedReplies
        ? savedRepliesOverride.list
        : initialData.savedReplies,
    [savedRepliesOverride, initialData.savedReplies],
  );
  const setSavedReplies = useCallback(
    (
      updater:
        | MarketingSavedReplyRecord[]
        | ((prev: MarketingSavedReplyRecord[]) => MarketingSavedReplyRecord[]),
    ) => {
      setSavedRepliesOverride((prev) => {
        const current =
          prev && prev.base === initialData.savedReplies ? prev.list : initialData.savedReplies;
        const next = typeof updater === "function" ? updater(current) : updater;
        return { base: initialData.savedReplies, list: next };
      });
    },
    [initialData.savedReplies],
  );

  const [crmContacts, setCrmContacts] = useState<Array<{ id: string; label: string }>>(
    initialData.crmContacts,
  );

  const [typeFilter, setTypeFilter] = useState<string>(initialFilters?.tipo ?? "all");
  const [networkFilter, setNetworkFilter] = useState<string>(initialFilters?.rede ?? "all");
  const [statusFilter, setStatusFilter] = useState<string>(initialFilters?.status ?? "all");
  const [assigneeFilter, setAssigneeFilter] = useState<string>("all");
  const [searchTerm, setSearchTerm] = useState<string>("");

  const firstItem = initialData.interactions[0] ?? null;
  const [selectedId, setSelectedId] = useState<string | null>(firstItem?.id ?? null);
  const [replyText, setReplyText] = useState<string>("");
  const [markResolvedOnReply, setMarkResolvedOnReply] = useState<boolean>(true);
  const [tagDraft, setTagDraft] = useState<string>("");
  const [noteDraftsById, setNoteDraftsById] = useState<Record<string, string>>({});

  // Formulário de nova resposta salva
  const [showSavedReplyForm, setShowSavedReplyForm] = useState<boolean>(false);
  const [savedReplyTitle, setSavedReplyTitle] = useState<string>("");
  const [savedReplyShortcut, setSavedReplyShortcut] = useState<string>("");
  const [savedReplyPlatform, setSavedReplyPlatform] = useState<string>("");
  const [savedReplyBody, setSavedReplyBody] = useState<string>("");
  const [replyLibrarySearch, setReplyLibrarySearch] = useState<string>("");

  // Conversão / vínculo CRM + Inbox
  const [showCrmConverter, setShowCrmConverter] = useState<boolean>(false);
  const [crmMode, setCrmMode] = useState<"create" | "existing">("create");
  const [existingContactId, setExistingContactId] = useState<string>(
    firstItem?.contactId ?? "",
  );
  const [newContactName, setNewContactName] = useState<string>(
    firstItem ? firstItem.authorName || firstItem.authorHandle || "Contato social" : "",
  );
  const [newContactPhone, setNewContactPhone] = useState<string>("");
  const [newContactEmail, setNewContactEmail] = useState<string>("");
  const [alsoCreateDeal, setAlsoCreateDeal] = useState<boolean>(true);
  const [alsoOpenInbox, setAlsoOpenInbox] = useState<boolean>(false);
  const [pipelines, setPipelines] = useState<PipelineOption[]>([]);
  const [selectedPipelineId, setSelectedPipelineId] = useState<string>("");
  const [stages, setStages] = useState<StageOption[]>([]);
  const [selectedStageId, setSelectedStageId] = useState<string>("");
  const [dealTitle, setDealTitle] = useState<string>(
    firstItem
      ? (firstItem.postTitle
          ? `${firstItem.authorName || firstItem.authorHandle || "Interação"} — ${firstItem.postTitle}`
          : `Oportunidade social — ${firstItem.authorName || firstItem.authorHandle || getNetworkLabel(firstItem.platform)}`
        ).slice(0, 180)
      : "",
  );
  const [createdDealLinksById, setCreatedDealLinksById] = useState<Record<string, string>>({});

  const [syncAccounts, setSyncAccounts] = useState<InboxSyncAccount[] | null>(null);
  const [syncGrantId, setSyncGrantId] = useState("");
  const [syncKind, setSyncKind] = useState<InboxSyncKind | "">("");
  const [syncBusy, setSyncBusy] = useState(false);
  const [syncStatus, setSyncStatus] = useState<{
    error?: string;
    result?: { received: number; added: number; partial: boolean };
  } | null>(null);
  const canSyncInbox = ctx.canManageConnections && !ctx.consolidatedMode;
  const syncAccount = syncAccounts?.find((account) => account.grantId === syncGrantId);

  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<{ kind: "success" | "error"; message: string } | null>(
    null,
  );
  const [nowMs, setNowMs] = useState<number>(() => Date.now());

  const memberMap = useMemo(
    () => new Map(initialData.members.map((m) => [m.userId, m.fullName])),
    [initialData.members],
  );

  useEffect(() => {
    const timer = window.setInterval(() => setNowMs(Date.now()), 60_000);
    return () => window.clearInterval(timer);
  }, []);

  // Sincronização inicial complementar com a API de interações caso o SSR tenha retornado vazio
  useEffect(() => {
    if (initialData.interactions.length > 0) return;
    let active = true;
    (async () => {
      try {
        const res = await fetch(
          "/api/v1/marketing/interactions?page=1&page_size=100&include_saved_replies=true",
        );
        if (!res.ok || !active) return;
        const json = (await res.json()) as {
          data?: {
            interactions?: ApiInteractionRow[];
            savedReplies?: Array<{
              id?: string;
              title?: string;
              body?: string;
              networks?: string[];
            }>;
          };
        };
        const apiItems = json.data?.interactions ?? [];
        if (active && apiItems.length > 0) {
          const mapped = apiItems.map((r) => mapApiRowToRecord(r, memberMap, ctx.activeOrg.id));
          setInteractions(mapped);
          setSelectedId((prev) => prev ?? mapped[0]?.id ?? null);
        }
        const apiReplies = json.data?.savedReplies;
        if (active && Array.isArray(apiReplies) && apiReplies.length > 0) {
          setSavedReplies((prev) =>
            prev.length > 0
              ? prev
              : apiReplies.map((sr) => ({
                  id: String(sr.id ?? ""),
                  brandId: null,
                  title: String(sr.title ?? ""),
                  shortcut: null,
                  platform:
                    Array.isArray(sr.networks) && sr.networks[0] ? String(sr.networks[0]) : null,
                  body: String(sr.body ?? ""),
                })),
          );
        }
      } catch {
        // Mantém estado inicial resiliente
      }
    })();
    return () => {
      active = false;
    };
  }, [
    ctx.activeOrg.id,
    initialData.interactions.length,
    memberMap,
    setInteractions,
    setSavedReplies,
  ]);

  // Carrega funis quando o operador abre o conversor de oportunidade CRM
  useEffect(() => {
    if (!showCrmConverter || pipelines.length > 0) return;
    let active = true;
    (async () => {
      try {
        const res = await fetch("/api/v1/pipelines");
        if (!res.ok || !active) return;
        const json = (await res.json()) as { data?: PipelineOption[] };
        const list = json.data ?? [];
        if (active && list.length > 0) {
          setPipelines(list);
          const def = list.find((p) => p.is_default) ?? list[0];
          if (def) setSelectedPipelineId(def.id);
        }
      } catch {
        // Silencioso caso não haja funis
      }
    })();
    return () => {
      active = false;
    };
  }, [showCrmConverter, pipelines.length]);

  useEffect(() => {
    if (!selectedPipelineId) return;
    let active = true;
    (async () => {
      try {
        const res = await fetch(`/api/v1/pipelines/${selectedPipelineId}/stages`);
        if (!res.ok || !active) return;
        const json = (await res.json()) as { data?: StageOption[] };
        const list = (json.data ?? []).filter((s) => !s.is_won && !s.is_lost);
        if (active) {
          setStages(list);
          setSelectedStageId(list[0]?.id ?? "");
        }
      } catch {
        if (active) setStages([]);
      }
    })();
    return () => {
      active = false;
    };
  }, [selectedPipelineId]);

  const filteredInteractions = useMemo(() => {
    const q = searchTerm.trim().toLowerCase();
    return interactions.filter((item) => {
      if (typeFilter !== "all" && item.interactionType !== typeFilter) return false;
      if (networkFilter !== "all" && item.platform !== networkFilter) return false;
      if (statusFilter !== "all" && item.status !== statusFilter) return false;
      if (assigneeFilter === "unassigned" && item.assigneeUserId) return false;
      if (
        assigneeFilter !== "all" &&
        assigneeFilter !== "unassigned" &&
        item.assigneeUserId !== assigneeFilter
      ) {
        return false;
      }
      if (q) {
        const hay = [
          item.authorName ?? "",
          item.authorHandle ?? "",
          item.body,
          item.postTitle ?? "",
          ...item.tags,
        ]
          .join(" ")
          .toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [interactions, typeFilter, networkFilter, statusFilter, assigneeFilter, searchTerm]);

  const selected = useMemo(
    () =>
      filteredInteractions.find((i) => i.id === selectedId) ??
      interactions.find((i) => i.id === selectedId) ??
      filteredInteractions[0] ??
      null,
    [filteredInteractions, interactions, selectedId],
  );

  const noteDraft = selected ? (noteDraftsById[selected.id] ?? selected.internalNotes ?? "") : "";
  const setNoteDraft = (value: string) => {
    if (!selected) return;
    setNoteDraftsById((prev) => ({ ...prev, [selected.id]: value }));
  };
  const createdDealLink = selected ? (createdDealLinksById[selected.id] ?? null) : null;

  function syncCrmDefaultsForInteraction(item: MarketingInteractionRecord) {
    setNewContactName(item.authorName || item.authorHandle || "Contato social");
    setDealTitle(
      item.postTitle
        ? `${item.authorName || item.authorHandle || "Interação"} — ${item.postTitle}`.slice(
            0,
            180,
          )
        : `Oportunidade social — ${item.authorName || item.authorHandle || getNetworkLabel(item.platform)}`.slice(
            0,
            180,
          ),
    );
    setExistingContactId(item.contactId ?? "");
  }

  function handleSelectInteraction(item: MarketingInteractionRecord) {
    setSelectedId(item.id);
    syncCrmDefaultsForInteraction(item);
  }

  const counters = useMemo(() => {
    let unresolved = 0;
    let inProgress = 0;
    let resolved = 0;
    let expiredWindows = 0;
    for (const item of interactions) {
      if (item.status === "unresolved") unresolved += 1;
      else if (item.status === "in_progress") inProgress += 1;
      else if (item.status === "resolved") resolved += 1;

      if (
        item.status !== "resolved" &&
        item.replyWindowExpiresAt &&
        Date.parse(item.replyWindowExpiresAt) <= nowMs
      ) {
        expiredWindows += 1;
      }
    }
    return { unresolved, inProgress, resolved, expiredWindows };
  }, [interactions, nowMs]);

  const availableNetworks = useMemo(() => {
    const seen = new Set<string>(MARKETING_NETWORKS);
    for (const i of interactions) {
      if (i.platform) seen.add(i.platform);
    }
    return Array.from(seen);
  }, [interactions]);

  const filteredSavedReplies = useMemo(() => {
    const q = replyLibrarySearch.trim().toLowerCase();
    return savedReplies.filter((r) => {
      if (selected && r.platform && r.platform !== selected.platform) return false;
      if (!q) return true;
      return (
        r.title.toLowerCase().includes(q) ||
        r.body.toLowerCase().includes(q) ||
        (r.shortcut ?? "").toLowerCase().includes(q)
      );
    });
  }, [savedReplies, replyLibrarySearch, selected]);

  const selectedWindowExpired = useMemo(() => {
    if (!selected?.replyWindowExpiresAt) return false;
    const ms = Date.parse(selected.replyWindowExpiresAt);
    return Number.isFinite(ms) && ms <= nowMs;
  }, [selected, nowMs]);

  const selectedDirectSupport = useMemo(() => {
    if (!selected) return { supported: false, requiredOp: null };
    return checkDirectReplySupport(selected.provider, selected.platform, selected.interactionType);
  }, [selected]);

  async function openInboxSync() {
    if (syncBusy) return;
    if (syncAccounts) {
      setSyncAccounts(null);
      setSyncStatus(null);
      return;
    }
    setSyncBusy(true);
    setSyncStatus(null);
    try {
      const params = new URLSearchParams({ organization_id: ctx.activeOrg.id });
      const response = await fetch(`/api/v1/marketing/interactions/sync?${params}`, { cache: "no-store" });
      const payload = await response.json() as { data?: { accounts: InboxSyncAccount[] }; error?: { message?: string } };
      if (!response.ok || !Array.isArray(payload.data?.accounts)) {
        setSyncStatus({ error: payload.error?.message ?? t("Não foi possível carregar as contas da caixa social.") });
        return;
      }
      setSyncAccounts(payload.data.accounts);
      setSyncGrantId("");
      setSyncKind("");
    } catch {
      setSyncStatus({ error: t("Não foi possível carregar as contas da caixa social.") });
    } finally {
      setSyncBusy(false);
    }
  }

  async function syncProviderInbox() {
    if (!syncAccount || !syncKind || syncBusy) return;
    setSyncBusy(true);
    setSyncStatus(null);
    try {
      const response = await fetch("/api/v1/marketing/interactions/sync", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ organization_id: ctx.activeOrg.id, grant_id: syncAccount.grantId, kind: syncKind }),
      });
      const payload = await response.json() as {
        data?: { received: number; added: number; partial: boolean };
        error?: { message?: string };
      };
      if (!response.ok || !payload.data) {
        setSyncStatus({ error: payload.error?.message ?? t("Não foi possível sincronizar a caixa social.") });
        return;
      }
      setSyncStatus({ result: payload.data });
      router.refresh();
    } catch {
      setSyncStatus({ error: t("Não foi possível sincronizar a caixa social.") });
    } finally {
      setSyncBusy(false);
    }
  }

  async function refreshFromApi() {
    if (ctx.consolidatedMode) {
      router.refresh();
      return;
    }
    setBusyAction("refresh");
    setFeedback(null);
    try {
      const res = await fetch(
        "/api/v1/marketing/interactions?page=1&page_size=100&include_saved_replies=true",
      );
      if (res.ok) {
        const json = (await res.json()) as {
          data?: { interactions?: ApiInteractionRow[] };
        };
        if (Array.isArray(json.data?.interactions) && json.data.interactions.length > 0) {
          setInteractions(
            json.data.interactions.map((r) => mapApiRowToRecord(r, memberMap, ctx.activeOrg.id)),
          );
        }
      }
      router.refresh();
    } finally {
      setBusyAction(null);
    }
  }

  async function persistInteractionPatch(
    interactionId: string,
    patch: {
      status?: "unresolved" | "in_progress" | "resolved";
      assigneeUserId?: string | null;
      contactId?: string | null;
      conversationId?: string | null;
      tags?: string[];
      internalNotes?: string;
    },
  ): Promise<{ ok: boolean; error?: string }> {
    const actionRes = await updateSocialInteractionAction({
      interactionId,
      status: patch.status,
      assigneeUserId: patch.assigneeUserId,
      contactId: patch.contactId,
      tags: patch.tags,
      internalNotes: patch.internalNotes,
    });

    if (actionRes.ok && patch.conversationId === undefined) {
      return { ok: true };
    }

    const apiRes = await fetch("/api/v1/marketing/interactions", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        interaction_id: interactionId,
        resolution_status: patch.status,
        assignee_user_id: patch.assigneeUserId,
        contact_id: patch.contactId,
        conversation_id: patch.conversationId,
        tags: patch.tags,
        ...(patch.internalNotes && patch.internalNotes.trim().length > 0
          ? { internal_note: patch.internalNotes.trim() }
          : {}),
      }),
    });

    if (!apiRes.ok && !actionRes.ok) {
      const errJson = (await apiRes.json().catch(() => null)) as {
        error?: { message?: string };
      } | null;
      return {
        ok: false,
        error: errJson?.error?.message ?? actionRes.error,
      };
    }

    return { ok: true };
  }

  async function handleStatusChange(nextStatus: "unresolved" | "in_progress" | "resolved") {
    if (!selected) return;
    setBusyAction("status");
    setFeedback(null);
    try {
      const res = await persistInteractionPatch(selected.id, { status: nextStatus });
      if (!res.ok) {
        setFeedback({
          kind: "error",
          message: res.error ?? t("Não foi possível atualizar o status da interação."),
        });
        return;
      }
      setInteractions((prev) =>
        prev.map((item) => (item.id === selected.id ? { ...item, status: nextStatus } : item)),
      );
      setFeedback({ kind: "success", message: t("Status da interação atualizado.") });
    } finally {
      setBusyAction(null);
    }
  }

  async function handleAssigneeChange(nextUserId: string) {
    if (!selected) return;
    const normalized = nextUserId ? nextUserId : null;
    setBusyAction("assignee");
    setFeedback(null);
    try {
      const res = await persistInteractionPatch(selected.id, { assigneeUserId: normalized });
      if (!res.ok) {
        setFeedback({
          kind: "error",
          message: res.error ?? t("Não foi possível atribuir o membro da equipe."),
        });
        return;
      }
      const nextName = normalized ? (memberMap.get(normalized) ?? null) : null;
      setInteractions((prev) =>
        prev.map((item) =>
          item.id === selected.id
            ? { ...item, assigneeUserId: normalized, assigneeName: nextName }
            : item,
        ),
      );
      setFeedback({ kind: "success", message: t("Responsável atualizado com sucesso.") });
    } finally {
      setBusyAction(null);
    }
  }

  async function handleAddTag() {
    if (!selected) return;
    const clean = tagDraft.trim().toLowerCase();
    if (!clean) return;
    if (selected.tags.includes(clean)) {
      setTagDraft("");
      return;
    }
    const nextTags = [...selected.tags, clean];
    setBusyAction("tags");
    setFeedback(null);
    try {
      const res = await persistInteractionPatch(selected.id, { tags: nextTags });
      if (!res.ok) {
        setFeedback({
          kind: "error",
          message: res.error ?? t("Não foi possível salvar a etiqueta."),
        });
        return;
      }
      setInteractions((prev) =>
        prev.map((item) => (item.id === selected.id ? { ...item, tags: nextTags } : item)),
      );
      setTagDraft("");
    } finally {
      setBusyAction(null);
    }
  }

  async function handleRemoveTag(tagToRemove: string) {
    if (!selected) return;
    const nextTags = selected.tags.filter((tg) => tg !== tagToRemove);
    setBusyAction("tags");
    setFeedback(null);
    try {
      const res = await persistInteractionPatch(selected.id, { tags: nextTags });
      if (!res.ok) {
        setFeedback({
          kind: "error",
          message: res.error ?? t("Não foi possível remover a etiqueta."),
        });
        return;
      }
      setInteractions((prev) =>
        prev.map((item) => (item.id === selected.id ? { ...item, tags: nextTags } : item)),
      );
    } finally {
      setBusyAction(null);
    }
  }

  async function handleSaveInternalNotes() {
    if (!selected) return;
    setBusyAction("notes");
    setFeedback(null);
    try {
      const res = await persistInteractionPatch(selected.id, { internalNotes: noteDraft });
      if (!res.ok) {
        setFeedback({
          kind: "error",
          message: res.error ?? t("Não foi possível salvar a nota interna."),
        });
        return;
      }
      setInteractions((prev) =>
        prev.map((item) =>
          item.id === selected.id ? { ...item, internalNotes: noteDraft } : item,
        ),
      );
      setFeedback({ kind: "success", message: t("Nota interna registrada para a equipe.") });
    } finally {
      setBusyAction(null);
    }
  }

  async function handleSendDirectReply() {
    if (!selected) return;
    const cleanReply = replyText.trim();
    if (!cleanReply) {
      setFeedback({ kind: "error", message: t("Digite o texto da resposta antes de enviar.") });
      return;
    }
    if (selectedWindowExpired) {
      setFeedback({
        kind: "error",
        message: t("A janela oficial de resposta desta interação já expirou."),
      });
      return;
    }
    if (!selectedDirectSupport.supported) {
      setFeedback({
        kind: "error",
        message: t("Este conector não suporta resposta direta pela API para este formato."),
      });
      return;
    }

    setBusyAction("reply");
    setFeedback(null);
    try {
      const apiRes = await fetch("/api/v1/marketing/interactions", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "reply",
          interaction_id: selected.id,
          reply_text: cleanReply,
          mark_resolved: markResolvedOnReply,
        }),
      });

      if (!apiRes.ok) {
          const errJson = (await apiRes.json().catch(() => null)) as {
            error?: { message?: string };
          } | null;
          setFeedback({
            kind: "error",
            message: errJson?.error?.message ?? "Não foi possível confirmar o envio na rede social.",
          });
          return;
      }

      const nowIso = new Date().toISOString();
      const nextStatus: MarketingInteractionRecord["status"] = markResolvedOnReply
        ? "resolved"
        : "in_progress";

      setInteractions((prev) =>
        prev.map((item) =>
          item.id === selected.id
            ? {
                ...item,
                repliedText: cleanReply,
                repliedAt: nowIso,
                status: nextStatus,
              }
            : item,
        ),
      );
      setReplyText("");
      setFeedback({
        kind: "success",
        message: t("Resposta registrada e enviada com sucesso."),
      });
      router.refresh();
    } finally {
      setBusyAction(null);
    }
  }

  function handleInsertSavedReply(body: string) {
    setReplyText((prev) => (prev.trim() ? `${prev.trim()}\n\n${body}` : body));
    replyInputRef.current?.focus();
  }

  async function handleCreateSavedReply() {
    const cleanTitle = savedReplyTitle.trim();
    const cleanBody = savedReplyBody.trim();
    if (cleanTitle.length < 2 || cleanBody.length < 2) {
      setFeedback({
        kind: "error",
        message: t("Preencha o título e o conteúdo da resposta salva."),
      });
      return;
    }

    setBusyAction("saved_reply");
    setFeedback(null);
    try {
      const actionRes = await saveMarketingSavedReplyAction({
        brandId: ctx.selectedBrandId,
        title: cleanTitle,
        shortcut: savedReplyShortcut.trim() || null,
        platform: savedReplyPlatform || null,
        body: cleanBody,
      });

      let createdId = actionRes.ok ? actionRes.data.replyId : "";

      if (!actionRes.ok) {
        const apiRes = await fetch("/api/v1/marketing/interactions", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            action: "save_reply",
            title: cleanTitle,
            body: cleanBody,
            networks: savedReplyPlatform ? [savedReplyPlatform] : [],
            tags: savedReplyShortcut.trim() ? [savedReplyShortcut.trim()] : [],
          }),
        });
        if (!apiRes.ok) {
          const errJson = (await apiRes.json().catch(() => null)) as {
            error?: { message?: string };
          } | null;
          setFeedback({
            kind: "error",
            message: errJson?.error?.message ?? actionRes.error,
          });
          return;
        }
        const json = (await apiRes.json()) as { data?: { id?: string } };
        createdId = String(json.data?.id ?? randomId());
      }

      const newEntry: MarketingSavedReplyRecord = {
        id: createdId,
        brandId: ctx.selectedBrandId,
        title: cleanTitle,
        shortcut: savedReplyShortcut.trim() || null,
        platform: savedReplyPlatform || null,
        body: cleanBody,
      };
      setSavedReplies((prev) => [newEntry, ...prev]);
      setSavedReplyTitle("");
      setSavedReplyShortcut("");
      setSavedReplyPlatform("");
      setSavedReplyBody("");
      setShowSavedReplyForm(false);
      setFeedback({ kind: "success", message: t("Resposta salva adicionada à biblioteca.") });
    } finally {
      setBusyAction(null);
    }
  }

  async function handleConvertOrLinkCrm() {
    if (!selected) return;
    setBusyAction("crm_convert");
    setFeedback(null);
    try {
      let resolvedContactId = selected.contactId;
      let resolvedContactLabel = selected.contactName;

      if (crmMode === "existing") {
        if (!existingContactId) {
          setFeedback({
            kind: "error",
            message: t("Selecione um contato existente do CRM para vincular."),
          });
          return;
        }
        resolvedContactId = existingContactId;
        resolvedContactLabel =
          crmContacts.find((c) => c.id === existingContactId)?.label ?? "Contato vinculado";
      } else {
        const cleanName = newContactName.trim();
        if (!cleanName) {
          setFeedback({ kind: "error", message: t("Informe o nome do contato a criar.") });
          return;
        }
        const cleanPhone = newContactPhone.trim();
        const cleanEmail = newContactEmail.trim();

        const contactRes = await fetch("/api/v1/contacts", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            name: cleanName,
            display_name: cleanName,
            ...(cleanPhone ? { phone_number: cleanPhone } : {}),
            ...(cleanEmail ? { email: cleanEmail } : {}),
            tags: Array.from(new Set(["social", selected.platform, ...selected.tags])),
            source: "social_interaction",
            source_metadata: {
              interaction_id: selected.id,
              external_interaction_id: selected.externalId,
              platform: selected.platform,
              interaction_type: selected.interactionType,
              post_id: selected.postId,
              post_title: selected.postTitle,
              author_handle: selected.authorHandle,
              utm_source: selected.platform,
              utm_medium: "social_organic",
            },
          }),
        });

        if (!contactRes.ok) {
          const errJson = (await contactRes.json().catch(() => null)) as {
            error?: { message?: string };
          } | null;
          setFeedback({
            kind: "error",
            message:
              errJson?.error?.message ??
              t("Não foi possível criar o contato. Verifique telefone ou e-mail."),
          });
          return;
        }

        const createdJson = (await contactRes.json()) as {
          data?: { id?: string; contact?: { id?: string } };
        };
        const cid = createdJson.data?.id ?? createdJson.data?.contact?.id ?? null;
        if (!cid) {
          setFeedback({ kind: "error", message: t("Contato criado sem identificador retornado.") });
          return;
        }
        resolvedContactId = cid;
        resolvedContactLabel = cleanName;
        setCrmContacts((prev) => [{ id: cid, label: cleanName }, ...prev]);
      }

      let resolvedConversationId = selected.conversationId;
      if (alsoOpenInbox && resolvedContactId) {
        const convRes = await fetch("/api/v1/conversations/open-with-contact", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            contact_id: resolvedContactId,
            ...(newContactPhone.trim() ? { phone_number: newContactPhone.trim() } : {}),
            ...(resolvedContactLabel ? { name: resolvedContactLabel } : {}),
          }),
        });
        if (convRes.ok) {
          const convJson = (await convRes.json()) as {
            data?: { conversation_id?: string };
          };
          if (convJson.data?.conversation_id) {
            resolvedConversationId = convJson.data.conversation_id;
          }
        }
      }

      if (alsoCreateDeal && resolvedContactId && selectedPipelineId && selectedStageId) {
        const attributionLines = [
          `Origem: Interação social (${getNetworkLabel(selected.platform)} — ${INTERACTION_TYPE_LABELS[selected.interactionType]})`,
          selected.postTitle ? `Publicação: ${selected.postTitle}` : null,
          selected.postId ? `ID da postagem: ${selected.postId}` : null,
          selected.authorHandle ? `Perfil social: @${selected.authorHandle.replace(/^@/, "")}` : null,
          `Mensagem original: "${selected.body.slice(0, 500)}"`,
        ]
          .filter((l): l is string => Boolean(l))
          .join("\n");

        const leadRes = await fetch("/api/v1/leads", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            pipeline_id: selectedPipelineId,
            stage_id: selectedStageId,
            title: dealTitle.trim() || "Oportunidade social",
            description: attributionLines,
            contact_id: resolvedContactId,
            source: "social_interaction",
            tags: Array.from(new Set(["social", selected.platform, ...selected.tags])),
          }),
        });
        if (leadRes.ok) {
          setCreatedDealLinksById((prev) => ({ ...prev, [selected.id]: "/app/kanban" }));
        }
      }

      const linkRes = await persistInteractionPatch(selected.id, {
        contactId: resolvedContactId,
        conversationId: resolvedConversationId ?? undefined,
        status: selected.status === "unresolved" ? "in_progress" : selected.status,
      });

      if (!linkRes.ok) {
        setFeedback({
          kind: "error",
          message: linkRes.error ?? t("Contato criado, mas não foi possível gravar o vínculo."),
        });
        return;
      }

      setInteractions((prev) =>
        prev.map((item) =>
          item.id === selected.id
            ? {
                ...item,
                contactId: resolvedContactId,
                contactName: resolvedContactLabel,
                conversationId: resolvedConversationId,
                status: item.status === "unresolved" ? "in_progress" : item.status,
              }
            : item,
        ),
      );
      setShowCrmConverter(false);
      setFeedback({
        kind: "success",
        message: t(
          "Interação vinculada ao CRM com rastreabilidade de origem preservada.",
        ),
      });
      router.refresh();
    } finally {
      setBusyAction(null);
    }
  }

  return (
    <div className="mx-auto flex max-w-7xl min-w-0 flex-col gap-6">
      <header className="flex flex-wrap items-start justify-between gap-4">
        <div className="min-w-0">
          <h1 className="text-2xl font-semibold tracking-tight text-foreground">
            {t("Interações sociais")}
          </h1>
          <p className="mt-1 max-w-3xl text-sm text-muted-foreground">
            {t(
              "Caixa unificada da empresa para comentários, menções, avaliações e mensagens diretas suportadas, integrada a Contatos, Funis e Inbox.",
            )}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <Button
            type="button"
            size="sm"
            variant="outline"
            onClick={refreshFromApi}
            disabled={busyAction === "refresh"}
          >
            {busyAction === "refresh" ? (
              <CircleNotch size={16} className="animate-spin" aria-hidden />
            ) : (
              <ArrowsClockwise size={16} aria-hidden />
            )}
            <span>{t("Atualizar caixa")}</span>
          </Button>
          {canSyncInbox && (
            <Button type="button" size="sm" variant="outline" onClick={openInboxSync} disabled={syncBusy}>
              {t("Sincronizar provedor")}
            </Button>
          )}
          <Button
            type="button"
            size="sm"
            variant="secondary"
            onClick={() => setShowSavedReplyForm((v) => !v)}
          >
            <Plus size={16} aria-hidden />
            <span>{t("Nova resposta salva")}</span>
          </Button>
        </div>
      </header>

      {canSyncInbox && syncAccounts && (
        <div className="flex flex-wrap items-end gap-3 rounded-md border bg-card p-4">
          {syncAccounts.length === 0 ? (
            <p className="text-sm text-muted-foreground">{t("Nenhuma conta autorizada oferece sincronização de interações.")}</p>
          ) : (
            <>
              <div className="grid min-w-0 gap-2">
                <Label htmlFor="inbox-sync-account">{t("Conta para sincronização")}</Label>
                <select id="inbox-sync-account" value={syncGrantId} disabled={syncBusy}
                  className="max-w-full rounded-md border bg-background p-2 text-sm"
                  onChange={(event) => { setSyncGrantId(event.target.value); setSyncKind(""); setSyncStatus(null); }}>
                  <option value="">{t("Selecione uma conta")}</option>
                  {syncAccounts.map((account) => <option key={account.grantId} value={account.grantId}>{account.label}</option>)}
                </select>
              </div>
              <div className="grid min-w-0 gap-2">
                <Label htmlFor="inbox-sync-kind">{t("Tipo de interação")}</Label>
                <select id="inbox-sync-kind" value={syncKind} disabled={!syncAccount || syncBusy}
                  className="max-w-full rounded-md border bg-background p-2 text-sm"
                  onChange={(event) => { setSyncKind(event.target.value as InboxSyncKind | ""); setSyncStatus(null); }}>
                  <option value="">{t("Selecione o tipo")}</option>
                  {syncAccount?.kinds.map((kind) => <option key={kind} value={kind}>{t(INTERACTION_TYPE_LABELS[kind])}</option>)}
                </select>
              </div>
              <Button type="button" size="sm" onClick={syncProviderInbox} disabled={!syncAccount || !syncKind || syncBusy}>
                {t(syncBusy ? "Sincronizando caixa…" : "Importar interações recentes")}
              </Button>
            </>
          )}
        </div>
      )}
      {canSyncInbox && syncStatus?.error && <p role="alert" className="text-sm text-destructive">{syncStatus.error}</p>}
      {canSyncInbox && syncStatus?.result && (
        <p role="status" className="text-sm text-muted-foreground">
          {t("Interações consultadas")} {syncStatus.result.received} · {t("Novas interações")} {syncStatus.result.added}.
          {syncStatus.result.partial && <> {t("A consulta foi parcial. Os resultados se limitam ao histórico recente disponível.")}</>}
        </p>
      )}

      {/* Resumo rápido de contadores reais */}
      <section
        aria-label={t("Resumo da caixa social")}
        className="grid grid-cols-2 gap-3 lg:grid-cols-4"
      >
        <div className="rounded-xl border bg-card p-3.5">
          <p className="text-xs font-medium text-muted-foreground">{t("Não resolvidas")}</p>
          <p className="mt-1.5 text-2xl font-semibold tabular-nums text-foreground">
            {counters.unresolved}
          </p>
        </div>
        <div className="rounded-xl border bg-card p-3.5">
          <p className="text-xs font-medium text-muted-foreground">{t("Em atendimento")}</p>
          <p className="mt-1.5 text-2xl font-semibold tabular-nums text-foreground">
            {counters.inProgress}
          </p>
        </div>
        <div className="rounded-xl border bg-card p-3.5">
          <p className="text-xs font-medium text-muted-foreground">{t("Resolvidas")}</p>
          <p className="mt-1.5 text-2xl font-semibold tabular-nums text-foreground">
            {counters.resolved}
          </p>
        </div>
        <div className="rounded-xl border bg-card p-3.5">
          <p className="text-xs font-medium text-muted-foreground">
            {t("Janela de resposta expirada")}
          </p>
          <p className="mt-1.5 text-2xl font-semibold tabular-nums text-amber-600 dark:text-amber-400">
            {counters.expiredWindows}
          </p>
        </div>
      </section>

      {feedback && (
        <div
          role="status"
          aria-live="polite"
          className={cn(
            "flex items-center justify-between gap-3 rounded-xl border px-4 py-3 text-sm",
            feedback.kind === "success"
              ? "border-emerald-500/40 bg-emerald-500/10 text-emerald-800 dark:text-emerald-200"
              : "border-destructive/40 bg-destructive/10 text-destructive",
          )}
        >
          <span>{feedback.message}</span>
          <Button
            type="button"
            size="sm"
            variant="ghost"
            onClick={() => setFeedback(null)}
            aria-label={t("Fechar aviso")}
          >
            <X size={15} aria-hidden />
          </Button>
        </div>
      )}

      {/* Formulário expansível de biblioteca de respostas salvas */}
      {showSavedReplyForm && (
        <section
          aria-label={t("Cadastrar resposta rápida social")}
          className="rounded-xl border bg-card p-4 sm:p-5"
        >
          <div className="flex items-center justify-between gap-2">
            <h2 className="text-base font-semibold text-foreground">
              {t("Nova resposta salva para a biblioteca")}
            </h2>
            <Button
              type="button"
              size="sm"
              variant="ghost"
              onClick={() => setShowSavedReplyForm(false)}
            >
              <X size={16} aria-hidden />
            </Button>
          </div>
          <div className="mt-4 grid grid-cols-1 gap-4 sm:grid-cols-3">
            <div className="space-y-1.5">
              <Label htmlFor="sr-title">{t("Título da resposta")}</Label>
              <Input
                id="sr-title"
                value={savedReplyTitle}
                onChange={(e) => setSavedReplyTitle(e.target.value)}
                placeholder={t("Ex.: Agradecimento e convite para orçamento")}
              />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="sr-shortcut">{t("Atalho opcional")}</Label>
              <Input
                id="sr-shortcut"
                value={savedReplyShortcut}
                onChange={(e) => setSavedReplyShortcut(e.target.value)}
                placeholder={t("Ex.: /orcamento")}
              />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="sr-platform">{t("Rede específica (opcional)")}</Label>
              <select
                id="sr-platform"
                value={savedReplyPlatform}
                onChange={(e) => setSavedReplyPlatform(e.target.value)}
                className="flex h-9 w-full rounded-md border bg-background px-3 text-sm text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-hidden"
              >
                <option value="">{t("Todas as redes")}</option>
                {MARKETING_NETWORKS.map((net) => (
                  <option key={net} value={net}>
                    {getNetworkLabel(net)}
                  </option>
                ))}
              </select>
            </div>
          </div>
          <div className="mt-3 space-y-1.5">
            <Label htmlFor="sr-body">{t("Texto da resposta")}</Label>
            <Textarea
              id="sr-body"
              rows={3}
              value={savedReplyBody}
              onChange={(e) => setSavedReplyBody(e.target.value)}
              placeholder={t("Escreva o texto padrão que será inserido em 1 clique...")}
            />
          </div>
          <div className="mt-4 flex flex-wrap justify-end gap-2">
            <Button
              type="button"
              size="sm"
              variant="outline"
              onClick={() => setShowSavedReplyForm(false)}
            >
              {t("Cancelar")}
            </Button>
            <Button
              type="button"
              size="sm"
              onClick={handleCreateSavedReply}
              disabled={busyAction === "saved_reply"}
            >
              {busyAction === "saved_reply" && (
                <CircleNotch size={15} className="animate-spin" aria-hidden />
              )}
              <span>{t("Salvar na biblioteca")}</span>
            </Button>
          </div>
        </section>
      )}

      {/* Barra de filtros */}
      <section
        aria-label={t("Filtros de interações sociais")}
        className="rounded-xl border bg-card p-4"
      >
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-5">
          <div className="space-y-1">
            <Label htmlFor="filtro-busca" className="text-xs">
              {t("Buscar autor, perfil ou texto")}
            </Label>
            <div className="relative">
              <MagnifyingGlass
                size={15}
                className="pointer-events-none absolute top-2.5 left-2.5 text-muted-foreground"
                aria-hidden
              />
              <Input
                id="filtro-busca"
                value={searchTerm}
                onChange={(e) => setSearchTerm(e.target.value)}
                placeholder={t("Filtrar por termo...")}
                className="pl-8 text-xs"
              />
            </div>
          </div>

          <div className="space-y-1">
            <Label htmlFor="filtro-tipo" className="text-xs">
              {t("Tipo de interação")}
            </Label>
            <select
              id="filtro-tipo"
              value={typeFilter}
              onChange={(e) => setTypeFilter(e.target.value)}
              className="flex h-9 w-full rounded-md border bg-background px-2.5 text-xs text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-hidden"
            >
              <option value="all">{t("Todos os tipos")}</option>
              <option value="comment">{t("Comentários")}</option>
              <option value="mention">{t("Menções")}</option>
              <option value="review">{t("Avaliações")}</option>
              <option value="dm">{t("Mensagens diretas")}</option>
            </select>
          </div>

          <div className="space-y-1">
            <Label htmlFor="filtro-rede" className="text-xs">
              {t("Rede social")}
            </Label>
            <select
              id="filtro-rede"
              value={networkFilter}
              onChange={(e) => setNetworkFilter(e.target.value)}
              className="flex h-9 w-full rounded-md border bg-background px-2.5 text-xs text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-hidden"
            >
              <option value="all">{t("Todas as redes")}</option>
              {availableNetworks.map((net) => (
                <option key={net} value={net}>
                  {getNetworkLabel(net)}
                </option>
              ))}
            </select>
          </div>

          <div className="space-y-1">
            <Label htmlFor="filtro-status" className="text-xs">
              {t("Status de triagem")}
            </Label>
            <select
              id="filtro-status"
              value={statusFilter}
              onChange={(e) => setStatusFilter(e.target.value)}
              className="flex h-9 w-full rounded-md border bg-background px-2.5 text-xs text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-hidden"
            >
              <option value="all">{t("Todos os status")}</option>
              <option value="unresolved">{t("Não resolvida")}</option>
              <option value="in_progress">{t("Em atendimento")}</option>
              <option value="resolved">{t("Resolvida")}</option>
            </select>
          </div>

          <div className="space-y-1">
            <Label htmlFor="filtro-membro" className="text-xs">
              {t("Membro atribuído")}
            </Label>
            <select
              id="filtro-membro"
              value={assigneeFilter}
              onChange={(e) => setAssigneeFilter(e.target.value)}
              className="flex h-9 w-full rounded-md border bg-background px-2.5 text-xs text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-hidden"
            >
              <option value="all">{t("Toda a equipe")}</option>
              <option value="unassigned">{t("Sem responsável")}</option>
              {initialData.members.map((m) => (
                <option key={m.userId} value={m.userId}>
                  {m.fullName}
                </option>
              ))}
            </select>
          </div>
        </div>
      </section>

      {/* Caixa Mestre-Detalhe responsiva */}
      {filteredInteractions.length === 0 ? (
        <section className="rounded-xl border border-dashed bg-card p-8 text-center">
          <Inbox size={32} className="mx-auto text-muted-foreground" aria-hidden />
          <h2 className="mt-3 text-base font-semibold text-foreground">
            {interactions.length === 0
              ? t("Nenhuma interação social registrada nesta empresa")
              : t("Nenhuma interação corresponde aos filtros selecionados")}
          </h2>
          <p className="mx-auto mt-1 max-w-xl text-xs text-muted-foreground">
            {interactions.length === 0
              ? t(
                  "Assim que comentários, menções, avaliações ou mensagens diretas chegarem pelas contas conectadas, eles aparecerão nesta caixa unificada.",
                )
              : t("Limpe ou ajuste os filtros acima para visualizar os demais itens da caixa.")}
          </p>
          {interactions.length > 0 && (
            <div className="mt-4">
              <Button
                type="button"
                size="sm"
                variant="outline"
                onClick={() => {
                  setTypeFilter("all");
                  setNetworkFilter("all");
                  setStatusFilter("all");
                  setAssigneeFilter("all");
                  setSearchTerm("");
                }}
              >
                <Funnel size={15} aria-hidden />
                <span>{t("Limpar todos os filtros")}</span>
              </Button>
            </div>
          )}
        </section>
      ) : (
        <div className="grid min-w-0 grid-cols-1 gap-5 lg:grid-cols-12">
          {/* Coluna esquerda: Lista de interações */}
          <section
            aria-label={t("Lista de interações recebidas")}
            className="min-w-0 rounded-xl border bg-card lg:col-span-5"
          >
            <div className="border-b px-4 py-3 text-xs font-medium text-muted-foreground">
              {filteredInteractions.length} {t("interação(ões) listada(s)")}
            </div>
            <ul className="max-h-[680px] divide-y overflow-y-auto">
              {filteredInteractions.map((item) => {
                const isSelected = selected?.id === item.id;
                const isExpired =
                  item.status !== "resolved" &&
                  Boolean(
                    item.replyWindowExpiresAt &&
                      Date.parse(item.replyWindowExpiresAt) <= nowMs,
                  );

                return (
                  <li key={item.id}>
                    <button
                      type="button"
                      onClick={() => handleSelectInteraction(item)}
                      aria-pressed={isSelected}
                      className={cn(
                        "flex w-full min-w-0 flex-col gap-1.5 px-4 py-3.5 text-left transition-colors focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-hidden",
                        isSelected ? "bg-primary/8" : "hover:bg-muted/40",
                      )}
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="flex min-w-0 items-center gap-1.5">
                          <Badge variant="outline" className="text-[10px]">
                            {getNetworkLabel(item.platform)}
                          </Badge>
                          <Badge variant="secondary" className="text-[10px]">
                            {t(INTERACTION_TYPE_LABELS[item.interactionType])}
                          </Badge>
                          {item.rating !== null && (
                            <span
                              className="text-xs font-medium text-amber-600 dark:text-amber-400"
                              aria-label={`${item.rating} / 5`}
                            >
                              {"★".repeat(Math.max(1, Math.min(5, item.rating)))}
                            </span>
                          )}
                        </div>
                        <Badge
                          variant={item.status === "resolved" ? "secondary" : "outline"}
                          className={cn(
                            "text-[10px]",
                            item.status === "unresolved" &&
                              "border-amber-500/40 bg-amber-500/10 text-amber-700 dark:text-amber-300",
                            item.status === "in_progress" &&
                              "border-primary/40 bg-primary/10 text-primary",
                          )}
                        >
                          {t(INTERACTION_STATUS_LABELS[item.status])}
                        </Badge>
                      </div>

                      <div className="min-w-0">
                        <p className="truncate text-sm font-semibold text-foreground">
                          {item.authorName || item.authorHandle || t("Perfil externo")}
                          {item.authorHandle && (
                            <span className="ml-1.5 font-normal text-xs text-muted-foreground">
                              @{item.authorHandle.replace(/^@/, "")}
                            </span>
                          )}
                        </p>
                        <p className="mt-0.5 line-clamp-2 break-words text-xs text-muted-foreground">
                          {item.body || t("(Interação sem texto)")}
                        </p>
                      </div>

                      <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-muted-foreground">
                        <span className="inline-flex items-center gap-1">
                          <Clock size={12} aria-hidden />
                          {formatMarketingDateTime(item.occurredAt, localeTag, tz)}
                        </span>
                        <div className="flex flex-wrap items-center gap-1.5">
                          {isExpired && (
                            <span className="font-medium text-amber-600 dark:text-amber-400">
                              {t("Janela expirada")}
                            </span>
                          )}
                          {item.contactId && (
                            <span className="font-medium text-emerald-700 dark:text-emerald-300">
                              {t("No CRM")}
                            </span>
                          )}
                          {item.assigneeName && <span>· {item.assigneeName}</span>}
                        </div>
                      </div>
                    </button>
                  </li>
                );
              })}
            </ul>
          </section>

          {/* Coluna direita: Detalhe, resposta, triagem e conversão CRM */}
          {selected && (
            <section
              aria-label={t("Detalhes e atendimento da interação selecionada")}
              className="flex min-w-0 flex-col gap-4 rounded-xl border bg-card p-4 sm:p-5 lg:col-span-7"
            >
              {/* Cabeçalho da interação */}
              <div className="flex flex-wrap items-start justify-between gap-3 border-b pb-4">
                <div className="min-w-0 space-y-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <Badge variant="outline">{getNetworkLabel(selected.platform)}</Badge>
                    <Badge variant="secondary">
                      {t(INTERACTION_TYPE_LABELS[selected.interactionType])}
                    </Badge>
                    <span className="text-xs text-muted-foreground">
                      {t("Via")} {selected.provider}
                    </span>
                  </div>
                  <h2 className="break-words text-lg font-semibold text-foreground">
                    {selected.authorName || selected.authorHandle || t("Perfil externo")}
                    {selected.authorHandle && (
                      <span className="ml-2 text-sm font-normal text-muted-foreground">
                        @{selected.authorHandle.replace(/^@/, "")}
                      </span>
                    )}
                  </h2>
                  <p className="text-xs text-muted-foreground">
                    {t("Recebida em")} {formatMarketingDateTime(selected.occurredAt, localeTag, tz)}{" "}
                    ({tz})
                  </p>
                </div>

                {/* Ações rápidas de status */}
                <div className="flex flex-wrap items-center gap-1.5">
                  {(["unresolved", "in_progress", "resolved"] as const).map((st) => (
                    <Button
                      key={st}
                      type="button"
                      size="sm"
                      variant={selected.status === st ? "default" : "outline"}
                      disabled={busyAction === "status"}
                      onClick={() => handleStatusChange(st)}
                      className="h-8 text-xs"
                    >
                      {t(INTERACTION_STATUS_LABELS[st])}
                    </Button>
                  ))}
                </div>
              </div>

              {/* Rastreabilidade da publicação de origem */}
              {selected.postId && (
                <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border bg-muted/30 px-3.5 py-2.5 text-xs">
                  <div className="min-w-0">
                    <span className="font-medium text-foreground">{t("Publicação de origem:")} </span>
                    <span className="text-muted-foreground">
                      {selected.postTitle || selected.postId}
                    </span>
                  </div>
                  <Link
                    href={`/app/marketing/postagens?editar=${selected.postId}`}
                    className="inline-flex items-center gap-1 font-medium text-primary hover:underline"
                  >
                    <span>{t("Abrir postagem")}</span>
                    <ArrowRight size={13} aria-hidden />
                  </Link>
                </div>
              )}

              {/* Links diretos quando já vinculada ao CRM ou Inbox */}
              {(selected.contactId || selected.conversationId || createdDealLink) && (
                <div className="flex flex-wrap items-center gap-2 rounded-lg border border-emerald-500/30 bg-emerald-500/8 px-3.5 py-2.5 text-xs">
                  <CheckCircle
                    size={16}
                    weight="fill"
                    className="shrink-0 text-emerald-600"
                    aria-hidden
                  />
                  <span className="font-medium text-foreground">
                    {t("Vinculada ao atendimento:")}
                  </span>
                  {selected.contactId && (
                    <Button asChild size="sm" variant="outline" className="h-7 text-xs">
                      <Link href={`/app/contacts/${selected.contactId}`}>
                        <Users size={13} aria-hidden />
                        <span>
                          {t("Abrir contato")}
                          {selected.contactName ? ` (${selected.contactName})` : ""}
                        </span>
                        <ArrowSquareOut size={13} aria-hidden />
                      </Link>
                    </Button>
                  )}
                  {selected.conversationId && (
                    <Button asChild size="sm" variant="outline" className="h-7 text-xs">
                      <Link href={`/app/inbox/${selected.conversationId}`}>
                        <ChatsCircle size={13} aria-hidden />
                        <span>{t("Abrir conversa no Inbox")}</span>
                        <ArrowSquareOut size={13} aria-hidden />
                      </Link>
                    </Button>
                  )}
                  {createdDealLink && (
                    <Button asChild size="sm" variant="outline" className="h-7 text-xs">
                      <Link href={createdDealLink}>
                        <Kanban size={13} aria-hidden />
                        <span>{t("Abrir funil de vendas")}</span>
                        <ArrowSquareOut size={13} aria-hidden />
                      </Link>
                    </Button>
                  )}
                </div>
              )}

              {/* Corpo da interação e resposta anterior */}
              <div className="rounded-lg border bg-background p-4">
                {selected.rating !== null && (
                  <div className="mb-2 flex items-center gap-1.5 text-xs font-medium text-amber-600 dark:text-amber-400">
                    <span>{"★".repeat(Math.max(1, Math.min(5, selected.rating)))}</span>
                    <span>
                      ({selected.rating}/5 {t("estrelas")})
                    </span>
                  </div>
                )}
                <p className="whitespace-pre-wrap break-words text-sm text-foreground">
                  {selected.body || t("(Sem conteúdo textual)")}
                </p>

                {selected.repliedText && (
                  <div className="mt-3 rounded-md border-l-2 border-primary bg-muted/40 px-3.5 py-2.5 text-xs">
                    <div className="flex flex-wrap items-center justify-between gap-2 font-medium text-foreground">
                      <span className="inline-flex items-center gap-1">
                        <ArrowBendUpLeft size={13} aria-hidden />
                        {t("Última resposta enviada")}
                      </span>
                      {selected.repliedAt && (
                        <span className="text-muted-foreground">
                          {formatMarketingDateTime(selected.repliedAt, localeTag, tz)}
                        </span>
                      )}
                    </div>
                    <p className="mt-1 whitespace-pre-wrap break-words text-muted-foreground">
                      {selected.repliedText}
                    </p>
                  </div>
                )}
              </div>

              {/* Alerta claro quando a janela oficial expirar */}
              {selectedWindowExpired && (
                <div
                  role="alert"
                  className="flex items-start gap-2.5 rounded-lg border border-amber-500/50 bg-amber-500/10 p-3.5 text-xs"
                >
                  <Warning
                    size={18}
                    weight="fill"
                    className="mt-0.5 shrink-0 text-amber-600"
                    aria-hidden
                  />
                  <div className="min-w-0 space-y-1">
                    <p className="font-semibold text-foreground">
                      {t("Janela oficial de resposta da rede expirada")}
                    </p>
                    <p className="text-muted-foreground">
                      {t("O prazo limite da plataforma encerrou em")}{" "}
                      {formatMarketingDateTime(selected.replyWindowExpiresAt, localeTag, tz)}.{" "}
                      {t(
                        "Responda diretamente no aplicativo nativo da rede ou converta esta interação em Contato/Conversa no CRM abaixo.",
                      )}
                    </p>
                  </div>
                </div>
              )}

              {/* Alerta claro quando o provedor não suportar resposta direta pela API */}
              {!selectedDirectSupport.supported && (
                <div
                  role="alert"
                  className="flex items-start gap-2.5 rounded-lg border border-amber-500/50 bg-amber-500/10 p-3.5 text-xs"
                >
                  <Warning
                    size={18}
                    weight="fill"
                    className="mt-0.5 shrink-0 text-amber-600"
                    aria-hidden
                  />
                  <div className="min-w-0 space-y-1">
                    <p className="font-semibold text-foreground">
                      {t("Resposta direta pela API indisponível neste conector")}
                    </p>
                    <p className="text-muted-foreground">
                      {t(
                        "A matriz de capacidades indica que o conector desta conta não expõe envio direto para este tipo de interação nesta rede. Utilize o painel nativo da rede ou converta o autor em Contato e Negócio no CRM.",
                      )}
                    </p>
                  </div>
                </div>
              )}

              {/* Compositor de resposta + Biblioteca de respostas salvas com 1 clique */}
              <div className="space-y-3 rounded-lg border p-3.5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <Label htmlFor="campo-resposta-social" className="text-xs font-semibold">
                    {t("Responder interação")}
                  </Label>
                  {selected.replyWindowExpiresAt && !selectedWindowExpired && (
                    <span className="text-[11px] text-muted-foreground">
                      {t("Janela aberta até")}{" "}
                      {formatMarketingDateTime(selected.replyWindowExpiresAt, localeTag, tz)}
                    </span>
                  )}
                </div>

                {/* Inserção em 1 clique da biblioteca de respostas salvas */}
                <div className="space-y-2 rounded-md bg-muted/30 p-2.5">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="inline-flex items-center gap-1.5 text-xs font-medium text-foreground">
                      <FileText size={14} className="text-primary" aria-hidden />
                      {t("Respostas salvas (clique para inserir)")}
                    </span>
                    <Input
                      value={replyLibrarySearch}
                      onChange={(e) => setReplyLibrarySearch(e.target.value)}
                      placeholder={t("Buscar resposta salva...")}
                      aria-label={t("Buscar na biblioteca de respostas salvas")}
                      className="h-7 max-w-[200px] text-xs"
                    />
                  </div>
                  {filteredSavedReplies.length === 0 ? (
                    <p className="text-[11px] text-muted-foreground">
                      {t(
                        "Nenhuma resposta salva cadastrada para este filtro. Use o botão Nova resposta salva no topo para criar modelos reutilizáveis.",
                      )}
                    </p>
                  ) : (
                    <div className="flex flex-wrap gap-1.5">
                      {filteredSavedReplies.map((sr) => (
                        <Button
                          key={sr.id}
                          type="button"
                          size="sm"
                          variant="outline"
                          onClick={() => handleInsertSavedReply(sr.body)}
                          title={sr.body}
                          className="h-7 max-w-full truncate text-xs"
                        >
                          <span className="truncate">{sr.title}</span>
                          {sr.shortcut && (
                            <code className="ml-1 font-mono text-[10px] text-muted-foreground">
                              {sr.shortcut}
                            </code>
                          )}
                        </Button>
                      ))}
                    </div>
                  )}
                </div>

                <Textarea
                  id="campo-resposta-social"
                  ref={replyInputRef}
                  rows={3}
                  value={replyText}
                  onChange={(e) => setReplyText(e.target.value)}
                  disabled={selectedWindowExpired || !selectedDirectSupport.supported}
                  placeholder={t("Escreva sua resposta pública ou mensagem...")}
                />

                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div className="flex items-center gap-2">
                    <Switch
                      id="marcar-resolvida"
                      checked={markResolvedOnReply}
                      onCheckedChange={setMarkResolvedOnReply}
                    />
                    <Label htmlFor="marcar-resolvida" className="text-xs text-muted-foreground">
                      {t("Marcar como resolvida ao enviar")}
                    </Label>
                  </div>
                  <Button
                    type="button"
                    size="sm"
                    onClick={handleSendDirectReply}
                    disabled={
                      busyAction === "reply" ||
                      selectedWindowExpired ||
                      !selectedDirectSupport.supported ||
                      replyText.trim().length === 0
                    }
                  >
                    {busyAction === "reply" ? (
                      <CircleNotch size={15} className="animate-spin" aria-hidden />
                    ) : (
                      <PaperPlaneTilt size={15} aria-hidden />
                    )}
                    <span>{t("Enviar resposta na rede")}</span>
                  </Button>
                </div>
              </div>

              {/* Conversão em Contato + Negócio / Conversa no Inbox */}
              <div className="rounded-lg border p-3.5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="min-w-0">
                    <h3 className="text-xs font-semibold text-foreground">
                      {t("Integração com CRM e Inbox")}
                    </h3>
                    <p className="text-[11px] text-muted-foreground">
                      {t(
                        "Converta esta interação em Contato, Negócio no funil ou Conversa ativa preservando a origem do post/campanha.",
                      )}
                    </p>
                  </div>
                  <Button
                    type="button"
                    size="sm"
                    variant={showCrmConverter ? "secondary" : "outline"}
                    onClick={() => {
                      if (!showCrmConverter && selected) {
                        syncCrmDefaultsForInteraction(selected);
                      }
                      setShowCrmConverter((v) => !v);
                    }}
                    className="h-8 text-xs"
                  >
                    <Users size={14} aria-hidden />
                    <span>
                      {selected.contactId
                        ? t("Gerenciar vínculo CRM")
                        : t("Converter em Contato / Negócio")}
                    </span>
                  </Button>
                </div>

                {showCrmConverter && (
                  <div className="mt-3 space-y-3 border-t pt-3">
                    <div className="flex flex-wrap gap-2">
                      <Button
                        type="button"
                        size="sm"
                        variant={crmMode === "create" ? "default" : "outline"}
                        onClick={() => setCrmMode("create")}
                        className="h-8 text-xs"
                      >
                        {t("Criar novo contato")}
                      </Button>
                      <Button
                        type="button"
                        size="sm"
                        variant={crmMode === "existing" ? "default" : "outline"}
                        onClick={() => setCrmMode("existing")}
                        className="h-8 text-xs"
                      >
                        {t("Vincular contato existente")}
                      </Button>
                    </div>

                    {crmMode === "existing" ? (
                      <div className="space-y-1.5">
                        <Label htmlFor="crm-contato-existente" className="text-xs">
                          {t("Selecionar contato da empresa")}
                        </Label>
                        <select
                          id="crm-contato-existente"
                          value={existingContactId}
                          onChange={(e) => setExistingContactId(e.target.value)}
                          className="flex h-9 w-full rounded-md border bg-background px-2.5 text-xs text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-hidden"
                        >
                          <option value="">{t("Escolha um contato...")}</option>
                          {crmContacts.map((c) => (
                            <option key={c.id} value={c.id}>
                              {c.label}
                            </option>
                          ))}
                        </select>
                      </div>
                    ) : (
                      <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                        <div className="space-y-1">
                          <Label htmlFor="novo-contato-nome" className="text-xs">
                            {t("Nome do contato")}
                          </Label>
                          <Input
                            id="novo-contato-nome"
                            value={newContactName}
                            onChange={(e) => setNewContactName(e.target.value)}
                            className="text-xs"
                          />
                        </div>
                        <div className="space-y-1">
                          <Label htmlFor="novo-contato-tel" className="text-xs">
                            {t("Telefone E.164 (opcional)")}
                          </Label>
                          <Input
                            id="novo-contato-tel"
                            value={newContactPhone}
                            onChange={(e) => setNewContactPhone(e.target.value)}
                            placeholder={telefoneExemplo}
                            className="text-xs"
                          />
                        </div>
                        <div className="space-y-1">
                          <Label htmlFor="novo-contato-email" className="text-xs">
                            {t("E-mail (opcional)")}
                          </Label>
                          <Input
                            id="novo-contato-email"
                            type="email"
                            value={newContactEmail}
                            onChange={(e) => setNewContactEmail(e.target.value)}
                            placeholder="cliente@example.com"
                            className="text-xs"
                          />
                        </div>
                      </div>
                    )}

                    <div className="flex flex-col gap-2.5 rounded-md bg-muted/30 p-3">
                      <div className="flex items-center gap-2">
                        <Switch
                          id="criar-negocio-crm"
                          checked={alsoCreateDeal}
                          onCheckedChange={setAlsoCreateDeal}
                        />
                        <Label htmlFor="criar-negocio-crm" className="text-xs font-medium">
                          {t("Criar Negócio no funil com rastreabilidade desta publicação")}
                        </Label>
                      </div>

                      {alsoCreateDeal && (
                        <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-3">
                          <div className="space-y-1">
                            <Label htmlFor="deal-title" className="text-xs">
                              {t("Título do negócio")}
                            </Label>
                            <Input
                              id="deal-title"
                              value={dealTitle}
                              onChange={(e) => setDealTitle(e.target.value)}
                              className="h-8 text-xs"
                            />
                          </div>
                          <div className="space-y-1">
                            <Label htmlFor="deal-pipeline" className="text-xs">
                              {t("Funil")}
                            </Label>
                            <select
                              id="deal-pipeline"
                              value={selectedPipelineId}
                              onChange={(e) => setSelectedPipelineId(e.target.value)}
                              className="flex h-8 w-full rounded-md border bg-background px-2 text-xs text-foreground"
                            >
                              {pipelines.length === 0 && (
                                <option value="">{t("Nenhum funil disponível")}</option>
                              )}
                              {pipelines.map((p) => (
                                <option key={p.id} value={p.id}>
                                  {p.name}
                                </option>
                              ))}
                            </select>
                          </div>
                          <div className="space-y-1">
                            <Label htmlFor="deal-stage" className="text-xs">
                              {t("Etapa inicial")}
                            </Label>
                            <select
                              id="deal-stage"
                              value={selectedStageId}
                              onChange={(e) => setSelectedStageId(e.target.value)}
                              className="flex h-8 w-full rounded-md border bg-background px-2 text-xs text-foreground"
                            >
                              {stages.map((s) => (
                                <option key={s.id} value={s.id}>
                                  {s.name}
                                </option>
                              ))}
                            </select>
                          </div>
                        </div>
                      )}

                      <div className="flex items-center gap-2">
                        <Switch
                          id="abrir-conversa-inbox"
                          checked={alsoOpenInbox}
                          onCheckedChange={setAlsoOpenInbox}
                        />
                        <Label htmlFor="abrir-conversa-inbox" className="text-xs font-medium">
                          {t("Abrir conversa no Inbox (requer contato com telefone válido)")}
                        </Label>
                      </div>
                    </div>

                    <div className="flex justify-end gap-2">
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        onClick={() => setShowCrmConverter(false)}
                      >
                        {t("Fechar")}
                      </Button>
                      <Button
                        type="button"
                        size="sm"
                        onClick={handleConvertOrLinkCrm}
                        disabled={busyAction === "crm_convert"}
                      >
                        {busyAction === "crm_convert" && (
                          <CircleNotch size={14} className="animate-spin" aria-hidden />
                        )}
                        <span>{t("Confirmar conversão e vínculo")}</span>
                      </Button>
                    </div>
                  </div>
                )}
              </div>

              {/* Atribuição de membro + Etiquetas + Notas internas */}
              <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
                <div className="space-y-3 rounded-lg border p-3.5">
                  <div className="space-y-1.5">
                    <Label
                      htmlFor="atribuir-membro"
                      className="inline-flex items-center gap-1.5 text-xs font-semibold"
                    >
                      <UserCircle size={15} className="text-primary" aria-hidden />
                      {t("Atribuir a membro da equipe")}
                    </Label>
                    <select
                      id="atribuir-membro"
                      value={selected.assigneeUserId ?? ""}
                      onChange={(e) => handleAssigneeChange(e.target.value)}
                      disabled={busyAction === "assignee"}
                      className="flex h-9 w-full rounded-md border bg-background px-2.5 text-xs text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-hidden"
                    >
                      <option value="">{t("Sem responsável atribuído")}</option>
                      {initialData.members.map((m) => (
                        <option key={m.userId} value={m.userId}>
                          {m.fullName} ({m.role})
                        </option>
                      ))}
                    </select>
                  </div>

                  <div className="space-y-1.5">
                    <Label
                      htmlFor="nova-etiqueta-interacao"
                      className="inline-flex items-center gap-1.5 text-xs font-semibold"
                    >
                      <Tag size={15} className="text-primary" aria-hidden />
                      {t("Etiquetas da interação")}
                    </Label>
                    <div className="flex flex-wrap gap-1.5">
                      {selected.tags.length === 0 ? (
                        <span className="text-[11px] text-muted-foreground">
                          {t("Nenhuma etiqueta aplicada.")}
                        </span>
                      ) : (
                        selected.tags.map((tg) => (
                          <Badge
                            key={tg}
                            variant="secondary"
                            className="inline-flex items-center gap-1 text-[11px]"
                          >
                            <span>{tg}</span>
                            <button
                              type="button"
                              onClick={() => handleRemoveTag(tg)}
                              aria-label={t("Remover etiqueta")}
                              className="rounded-md hover:text-destructive focus-visible:ring-1 focus-visible:ring-ring focus-visible:outline-hidden"
                            >
                              <X size={11} aria-hidden />
                            </button>
                          </Badge>
                        ))
                      )}
                    </div>
                    <div className="flex gap-1.5">
                      <Input
                        id="nova-etiqueta-interacao"
                        value={tagDraft}
                        onChange={(e) => setTagDraft(e.target.value)}
                        onKeyDown={(e) => {
                          if (e.key === "Enter") {
                            e.preventDefault();
                            void handleAddTag();
                          }
                        }}
                        placeholder={t("Adicionar etiqueta...")}
                        className="h-8 text-xs"
                      />
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        onClick={handleAddTag}
                        disabled={busyAction === "tags" || !tagDraft.trim()}
                        className="h-8 text-xs"
                      >
                        {t("Adicionar")}
                      </Button>
                    </div>
                  </div>
                </div>

                {/* Notas internas */}
                <div className="flex flex-col justify-between gap-2.5 rounded-lg border p-3.5">
                  <div className="space-y-1.5">
                    <Label
                      htmlFor="notas-internas-interacao"
                      className="inline-flex items-center gap-1.5 text-xs font-semibold"
                    >
                      <Note size={15} className="text-primary" aria-hidden />
                      {t("Notas internas da equipe")}
                    </Label>
                    <Textarea
                      id="notas-internas-interacao"
                      rows={4}
                      value={noteDraft}
                      onChange={(e) => setNoteDraft(e.target.value)}
                      placeholder={t(
                        "Contexto visível apenas internamente para alinhamento da equipe...",
                      )}
                      className="text-xs"
                    />
                  </div>
                  <div className="flex justify-end">
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      onClick={handleSaveInternalNotes}
                      disabled={busyAction === "notes"}
                      className="h-8 text-xs"
                    >
                      {busyAction === "notes" && (
                        <CircleNotch size={14} className="animate-spin" aria-hidden />
                      )}
                      <span>{t("Salvar nota interna")}</span>
                    </Button>
                  </div>
                </div>
              </div>
            </section>
          )}
        </div>
      )}
    </div>
  );
}
