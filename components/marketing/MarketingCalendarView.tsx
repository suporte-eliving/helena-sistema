"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useMemo, useRef, useState, useTransition } from "react";

import {
  importCalendarIcsAction,
  saveCalendarEventAction,
} from "@/app/app/marketing/actions";
import type {
  MarketingCalendarEventRecord,
  MarketingPostRecord,
  MarketingTeamMember,
  MarketingWorkspaceContext,
} from "@/app/app/marketing/_lib/types";
import {
  saveMarketingPostDraftAction,
  transitionMarketingPostWorkflowAction,
} from "@/app/app/marketing/workflow-actions";
import {
  formatMarketingDateOnly,
  formatMarketingDateTime,
} from "@/components/marketing/date-format";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { useTagDeIdioma } from "@/hooks/i18n/useLocaleDeData";
import { useT } from "@/hooks/i18n/useT";
import {
  MARKETING_NETWORKS,
  getNetworkLabel,
  isValidIanaTimeZone,
  utcIsoToLocalDateTime,
  type AuthorizedDestination,
} from "@/lib/channels/marketing/contracts";
import {
  CalendarBlank,
  CalendarPlus,
  CaretLeft,
  CaretRight,
  Clock,
  DownloadSimple,
  Funnel,
  List,
  PencilSimple,
  Plus,
  Sparkle,
  UploadSimple,
  Warning,
  X,
} from "@/lib/ui/icons";
import { cn } from "@/lib/utils";

const IANA_TIMEZONES = [
  "America/Sao_Paulo",
  "America/Manaus",
  "America/Fortaleza",
  "America/Recife",
  "America/Bahia",
  "America/Belem",
  "America/Cuiaba",
  "America/Buenos_Aires",
  "America/New_York",
  "Europe/Lisbon",
  "Europe/Madrid",
  "UTC",
] as const;

const POST_STATUS_LABELS = {
  draft: "Rascunho",
  review: "Em aprovação",
  changes_requested: "Ajustes pedidos",
  approved: "Aprovado",
  scheduled: "Agendado",
  publishing: "Publicando",
  published: "Publicado",
  partially_failed: "Falha parcial",
  failed: "Falhou",
  reconciling: "Reconciliando",
  canceled: "Cancelado",
} as const;

const ENTRY_KIND_LABELS = {
  post: "Postagem",
  idea: "Ideia",
  demand: "Demanda",
} as const;

const EVENT_TYPE_LABELS = {
  seasonal: "Data sazonal",
  holiday: "Feriado",
  milestone: "Marco comercial",
  campaign_window: "Janela de campanha",
  note: "Lembrete editorial",
} as const;

const WEEKDAY_SHORT_LABELS = {
  0: "Dom",
  1: "Seg",
  2: "Ter",
  3: "Qua",
  4: "Qui",
  5: "Sex",
  6: "Sáb",
} as const;

const WEEKDAY_INDICES = [0, 1, 2, 3, 4, 5, 6] as const;

/** Os códigos gravados no banco e os códigos antigos da tela usam nomes distintos. */
function statusDoCalendario(status: string): keyof typeof POST_STATUS_LABELS {
  switch (status) {
    case "processing": return "publishing";
    case "partial": return "partially_failed";
    case "cancelled": return "canceled";
    case "unknown": return "reconciling";
    default: return Object.hasOwn(POST_STATUS_LABELS, status)
      ? status as keyof typeof POST_STATUS_LABELS : "reconciling";
  }
}

function podeMover(post: MarketingPostRecord, orgId: string) {
  return post.organizationId === orgId &&
    !["publishing", "published", "partially_failed", "reconciling"].includes(statusDoCalendario(post.status));
}

function pad2(num: number): string {
  return String(num).padStart(2, "0");
}

function toYmdUtc(date: Date): string {
  return `${date.getUTCFullYear()}-${pad2(date.getUTCMonth() + 1)}-${pad2(date.getUTCDate())}`;
}

function parseMonthAnchor(initialMonth: string | null, fallbackTz: string): Date {
  if (initialMonth && /^\d{4}-\d{2}$/.test(initialMonth)) {
    const [yStr, mStr] = initialMonth.split("-");
    const year = Number(yStr);
    const month = Number(mStr);
    if (year >= 2020 && year <= 2100 && month >= 1 && month <= 12) {
      return new Date(Date.UTC(year, month - 1, 1, 12, 0, 0));
    }
  }
  const nowLocal = utcIsoToLocalDateTime(new Date().toISOString(), fallbackTz);
  const y = Number(nowLocal.slice(0, 4)) || new Date().getUTCFullYear();
  const m = Number(nowLocal.slice(5, 7)) || new Date().getUTCMonth() + 1;
  const d = Number(nowLocal.slice(8, 10)) || new Date().getUTCDate();
  return new Date(Date.UTC(y, m - 1, d, 12, 0, 0));
}

function buildMonthGridDays(anchor: Date): Array<{ dateYmd: string; inMonth: boolean; dayNumber: number }> {
  const year = anchor.getUTCFullYear();
  const month = anchor.getUTCMonth();
  const firstOfMonth = new Date(Date.UTC(year, month, 1, 12, 0, 0));
  const startDow = firstOfMonth.getUTCDay();
  const gridStart = new Date(Date.UTC(year, month, 1 - startDow, 12, 0, 0));

  const cells: Array<{ dateYmd: string; inMonth: boolean; dayNumber: number }> = [];
  for (let i = 0; i < 42; i += 1) {
    const cur = new Date(gridStart.getTime() + i * 86_400_000);
    cells.push({
      dateYmd: toYmdUtc(cur),
      inMonth: cur.getUTCMonth() === month,
      dayNumber: cur.getUTCDate(),
    });
  }
  return cells;
}

function buildWeekGridDays(anchor: Date): Array<{ dateYmd: string; dayNumber: number; dow: number }> {
  const dow = anchor.getUTCDay();
  const weekStart = new Date(anchor.getTime() - dow * 86_400_000);
  const days: Array<{ dateYmd: string; dayNumber: number; dow: number }> = [];
  for (let i = 0; i < 7; i += 1) {
    const cur = new Date(weekStart.getTime() + i * 86_400_000);
    days.push({
      dateYmd: toYmdUtc(cur),
      dayNumber: cur.getUTCDate(),
      dow: cur.getUTCDay(),
    });
  }
  return days;
}

function resolvePostCalendarDay(post: MarketingPostRecord, timeZone: string): {
  dateYmd: string;
  timeHm: string | null;
} {
  const refIso = post.scheduledAt ?? post.publishedAt ?? post.dueAt ?? post.createdAt;
  const local = utcIsoToLocalDateTime(refIso, timeZone);
  if (local && local.length >= 16) {
    return {
      dateYmd: local.slice(0, 10),
      timeHm: post.scheduledAt || post.publishedAt ? local.slice(11, 16) : null,
    };
  }
  return {
    dateYmd: refIso.slice(0, 10),
    timeHm: null,
  };
}

export function MarketingCalendarView({
  ctx,
  unavailable,
  posts,
  events,
  campaigns,
  members,
  authorizedDestinations,
  initialMode,
  initialMonth,
}: {
  ctx: MarketingWorkspaceContext;
  unavailable?: boolean;
  posts: MarketingPostRecord[];
  events: MarketingCalendarEventRecord[];
  campaigns: Array<{ id: string; name: string; organizationId: string }>;
  members: MarketingTeamMember[];
  authorizedDestinations: AuthorizedDestination[];
  initialMode: "mes" | "semana" | "lista";
  initialMonth: string | null;
}) {
  const t = useT();
  const localeTag = useTagDeIdioma();
  const router = useRouter();
  const [isPending, startTransition] = useTransition();
  const icsFileInputRef = useRef<HTMLInputElement | null>(null);

  const defaultOrgTz = isValidIanaTimeZone(ctx.activeOrg.timezone)
    ? ctx.activeOrg.timezone
    : "America/Sao_Paulo";

  const [viewMode, setViewMode] = useState<"mes" | "semana" | "lista">(initialMode);
  const [selectedTz, setSelectedTz] = useState<string>(defaultOrgTz);
  const [anchorDate, setAnchorDate] = useState<Date>(() =>
    parseMonthAnchor(initialMonth, defaultOrgTz),
  );

  // Filtros do calendário
  const [networkFilter, setNetworkFilter] = useState<string>("all");
  const [destinationFilter, setDestinationFilter] = useState<string>("all");
  const [campaignFilter, setCampaignFilter] = useState<string>("all");
  const [assigneeFilter, setAssigneeFilter] = useState<string>("all");
  const [kindFilter, setKindFilter] = useState<string>("all");
  const [statusFilter, setStatusFilter] = useState<string>("all");

  // Feedback global da tela
  const [feedback, setFeedback] = useState<{
    type: "ok" | "warn" | "err";
    text: string;
  } | null>(null);

  // Criação rápida ao clicar num dia
  const [quickCreateDate, setQuickCreateDate] = useState<string | null>(null);
  const [quickTab, setQuickTab] = useState<"idea" | "demand" | "post" | "seasonal">("post");
  const [quickTitle, setQuickTitle] = useState("");
  const [quickDescription, setQuickDescription] = useState("");
  const [quickTime, setQuickTime] = useState("10:00");
  const [quickCampaignId, setQuickCampaignId] = useState("");
  const [quickAssigneeId, setQuickAssigneeId] = useState("");
  const [quickEventType, setQuickEventType] =
    useState<MarketingCalendarEventRecord["eventType"]>("seasonal");
  const [quickEndDate, setQuickEndDate] = useState("");

  // Reagendamento acessível por modal ou drag-and-drop
  const [draggingPostId, setDraggingPostId] = useState<string | null>(null);
  const [dragOverDate, setDragOverDate] = useState<string | null>(null);
  const [rescheduleTarget, setRescheduleTarget] = useState<MarketingPostRecord | null>(null);
  const [rescheduleLocalDt, setRescheduleLocalDt] = useState("");

  // Importação de arquivo .ics
  const [icsModalOpen, setIcsModalOpen] = useState(false);
  const [icsTextContent, setIcsTextContent] = useState("");

  const todayYmd = useMemo(() => {
    const localNow = utcIsoToLocalDateTime(new Date().toISOString(), selectedTz);
    return localNow.slice(0, 10);
  }, [selectedTz]);

  const timezoneOptions = useMemo(() => {
    const list = new Set<string>(IANA_TIMEZONES);
    if (isValidIanaTimeZone(defaultOrgTz)) list.add(defaultOrgTz);
    return Array.from(list);
  }, [defaultOrgTz]);

  const periodHeading = useMemo(() => {
    if (viewMode === "semana") {
      const week = buildWeekGridDays(anchorDate);
      const first = week[0]?.dateYmd ?? todayYmd;
      const last = week[6]?.dateYmd ?? todayYmd;
      return `${formatMarketingDateOnly(first, localeTag, "UTC")} – ${formatMarketingDateOnly(last, localeTag, "UTC")}`;
    }
    return new Intl.DateTimeFormat(localeTag, {
      month: "long",
      year: "numeric",
      timeZone: "UTC",
    }).format(anchorDate);
  }, [anchorDate, localeTag, todayYmd, viewMode]);

  const marcaDaEmpresaAtiva = !ctx.selectedBrandId || ctx.brands.some(
    (b) => b.id === ctx.selectedBrandId && b.organization_id === ctx.activeOrg.id,
  );
  const campanhasDaAba = campaigns.filter((c) => c.organizationId === ctx.activeOrg.id);
  const campanhaIndisponivel = !!quickCampaignId && !campanhasDaAba.some((c) => c.id === quickCampaignId);
  const contasDaAba = useMemo(() => authorizedDestinations.filter((conta) =>
    marcaDaEmpresaAtiva && conta.organizationId === ctx.activeOrg.id &&
    conta.grantEnabled && conta.connectionEnabled &&
    (!ctx.selectedBrandId || !conta.brandId || conta.brandId === ctx.selectedBrandId)
  ), [authorizedDestinations, ctx.activeOrg.id, ctx.selectedBrandId, marcaDaEmpresaAtiva]);
  const contaSelecionada = contasDaAba.find((conta) => conta.grantId === destinationFilter);

  const filteredPosts = useMemo(() => {
    return posts.filter((p) => {
      if (kindFilter === "seasonal") return false;
      if (kindFilter !== "all" && p.entryKind !== kindFilter) return false;
      if (statusFilter !== "all" && statusDoCalendario(p.status) !== statusFilter) return false;
      if (campaignFilter !== "all" && p.campaignId !== campaignFilter) return false;
      if (assigneeFilter !== "all" && p.assigneeUserId !== assigneeFilter) return false;
      if (destinationFilter !== "all") {
        // O mesmo perfil remoto pode estar em várias conexões ou empresas.
        const conta = contaSelecionada;
        if (!conta || p.organizationId !== conta.organizationId ||
          (conta.brandId && p.brandId !== conta.brandId) ||
          (networkFilter !== "all" && networkFilter !== conta.network)) return false;
        return p.targets.some((tg) =>
          tg.connection_id === conta.connectionId && tg.destination_id === conta.remoteDestinationId &&
          tg.provider === conta.providerId && tg.platform === conta.network
        );
      }
      return networkFilter === "all" || p.targets.some((tg) => tg.platform === networkFilter);
    });
  }, [
    posts,
    kindFilter,
    statusFilter,
    campaignFilter,
    assigneeFilter,
    networkFilter,
    destinationFilter,
    contaSelecionada,
  ]);

  const filteredEvents = useMemo(() => {
    if (destinationFilter !== "all" || (kindFilter !== "all" && kindFilter !== "seasonal")) return [];
    return events.filter((ev) => {
      if (campaignFilter !== "all" && ev.campaignId !== campaignFilter) return false;
      return true;
    });
  }, [events, kindFilter, campaignFilter, destinationFilter]);

  const postsByDay = useMemo(() => {
    const map = new Map<string, Array<{ post: MarketingPostRecord; timeHm: string | null }>>();
    for (const post of filteredPosts) {
      const { dateYmd, timeHm } = resolvePostCalendarDay(post, selectedTz);
      const bucket = map.get(dateYmd) ?? [];
      bucket.push({ post, timeHm });
      map.set(dateYmd, bucket);
    }
    for (const [, list] of map) {
      list.sort((a, b) => (a.timeHm ?? "99:99").localeCompare(b.timeHm ?? "99:99"));
    }
    return map;
  }, [filteredPosts, selectedTz]);

  const monthCells = useMemo(() => buildMonthGridDays(anchorDate), [anchorDate]);
  const weekCells = useMemo(() => buildWeekGridDays(anchorDate), [anchorDate]);

  const eventsByDay = useMemo(() => {
    const map = new Map<string, MarketingCalendarEventRecord[]>();
    const cells = viewMode === "semana" ? weekCells : monthCells;
    const primeiro = Date.parse(cells[0]!.dateYmd + "T12:00:00Z");
    const ultimo = Date.parse(cells.at(-1)!.dateYmd + "T12:00:00Z");
    const dia = 86_400_000;
    for (const ev of filteredEvents) {
      const inicio = Date.parse(ev.startsOn + "T12:00:00Z");
      const fim = Date.parse((ev.endsOn || ev.startsOn) + "T12:00:00Z");
      if (!Number.isFinite(inicio) || !Number.isFinite(fim) || fim < inicio) continue;
      const dias = new Set<number>();
      // Recorta a ocorrência pela grade, sem percorrer os anos anteriores ao mês.
      function incluirOcorrencia(data: number, naLista: boolean) {
        const ate = data + (fim - inicio);
        for (let d = Math.max(data, primeiro); d <= Math.min(ate, ultimo); d += dia) dias.add(d);
        // A lista geral também inclui eventos fora do mês. Preserva o trecho
        // inicial exibido antes e inclui o último dia de períodos extensos.
        if (naLista) {
          for (let d = data; d <= Math.min(ate, data + 44 * dia); d += dia) dias.add(d);
          dias.add(ate);
        }
      }
      if (/YEARLY/i.test(ev.recurrenceRule ?? "")) {
        const dataBase = new Date(inicio);
        const primeiroAno = dataBase.getUTCFullYear();
        const anoLista = Math.max(primeiroAno, anchorDate.getUTCFullYear());
        const anos = new Set([new Date(primeiro).getUTCFullYear() - 1,
          new Date(primeiro).getUTCFullYear(), new Date(ultimo).getUTCFullYear()]);
        if (viewMode === "lista") anos.add(anoLista);
        for (const ano of anos) {
          if (ano < primeiroAno) continue;
          const mes = dataBase.getUTCMonth();
          // Como na exportação, 29 de fevereiro passa a 28 em ano não bissexto.
          const diaDoMes = Math.min(dataBase.getUTCDate(), new Date(Date.UTC(ano, mes + 1, 0)).getUTCDate());
          incluirOcorrencia(Date.UTC(ano, mes, diaDoMes, 12), viewMode === "lista" && ano === anoLista);
        }
      } else {
        incluirOcorrencia(inicio, viewMode === "lista");
      }
      for (const data of dias) {
        const ymd = toYmdUtc(new Date(data));
        const list = map.get(ymd) ?? [];
        list.push(ev);
        map.set(ymd, list);
      }
    }
    return map;
  }, [filteredEvents, anchorDate, monthCells, weekCells, viewMode]);

  const listDays = useMemo(() => {
    const allDates = new Set<string>();
    for (const k of postsByDay.keys()) allDates.add(k);
    for (const k of eventsByDay.keys()) allDates.add(k);
    return Array.from(allDates).sort((a, b) => a.localeCompare(b));
  }, [postsByDay, eventsByDay]);

  const icsDownloadHref = useMemo(() => {
    if (!marcaDaEmpresaAtiva) return null;
    const qs = new URLSearchParams({ organization_id: ctx.activeOrg.id });
    if (ctx.selectedBrandId) qs.set("brand_id", ctx.selectedBrandId);
    return `/api/v1/marketing/calendar/ics?${qs.toString()}`;
  }, [ctx.activeOrg.id, ctx.selectedBrandId, marcaDaEmpresaAtiva]);

  function shiftPeriod(direction: -1 | 1) {
    setAnchorDate((prev) => {
      if (viewMode === "semana") {
        return new Date(prev.getTime() + direction * 7 * 86_400_000);
      }
      return new Date(
        Date.UTC(prev.getUTCFullYear(), prev.getUTCMonth() + direction, 1, 12, 0, 0),
      );
    });
  }

  function goToToday() {
    setAnchorDate(parseMonthAnchor(null, selectedTz));
  }

  function openQuickCreateOnDay(
    dateYmd: string,
    defaultKind: "idea" | "demand" | "post" | "seasonal" = "post",
  ) {
    setQuickCreateDate(dateYmd);
    setQuickTab(defaultKind);
    setQuickTitle("");
    setQuickDescription("");
    setQuickTime("10:00");
    setQuickCampaignId("");
    setQuickAssigneeId("");
    setQuickEventType("seasonal");
    setQuickEndDate(dateYmd);
    setFeedback(null);
  }

  function openRescheduleDialog(post: MarketingPostRecord) {
    const currentLocal =
      post.scheduledAt
        ? utcIsoToLocalDateTime(post.scheduledAt, selectedTz)
        : post.dueAt
          ? utcIsoToLocalDateTime(post.dueAt, selectedTz)
          : `${todayYmd}T10:00`;
    setRescheduleTarget(post);
    setRescheduleLocalDt(currentLocal || `${todayYmd}T10:00`);
    setFeedback(null);
  }

  function executePostDateMove(post: MarketingPostRecord, nextLocalDateTime: string) {
    if (!podeMover(post, ctx.activeOrg.id)) {
      setFeedback({
        type: "err",
        text: t("Itens em publicação ou já publicados não podem ser reagendados."),
      });
      return;
    }

    startTransition(async () => {
      const canScheduleDirectly =
        post.targets.length > 0 &&
        statusDoCalendario(post.status) !== "canceled" &&
        (post.status === "scheduled" ||
          post.status === "approved" ||
          !post.approvalRequired);

      if (canScheduleDirectly) {
        const res = await transitionMarketingPostWorkflowAction({
          postId: post.id,
          expectedRevision: post.revision,
          operation: post.status === "scheduled" ? "reschedule" : "schedule",
          ...(post.status === "scheduled" ? { expectedScheduledFor: post.scheduledAt, expectedUpdatedAt: post.updatedAt } : {}),
          localDateTime: nextLocalDateTime,
          timeZone: selectedTz,
        });
        if (!res.ok) {
          setFeedback({ type: "err", text: t(res.error) });
          return;
        }
        setRescheduleTarget(null);
        setFeedback({
          type: res.data.conflictWarning ? "warn" : "ok",
          text:
            res.data.conflictWarning ??
            t("Horário editorial atualizado no fuso selecionado."),
        });
        router.refresh();
        return;
      }

      // Para ideias, demandas ou rascunhos que ainda não estão prontos para enfileirar entrega,
      // atualizamos a data/hora planejada no próprio rascunho preservando o conteúdo integral.
      const resDraft = await saveMarketingPostDraftAction({
        postId: post.id,
        organizationId: ctx.activeOrg.id,
        expectedRevision: post.revision,
        payload: {
          entry_kind: post.entryKind,
          brand_id: post.brandId,
          campaign_id: post.campaignId,
          assignee_user_id: post.assigneeUserId,
          due_at: post.dueAt,
          title: post.title,
          content: post.content,
          media_items: post.mediaItems,
          targets: post.targets,
          target_overrides: post.targetOverrides,
          crosspost_policy: post.crosspostPolicy,
          tags: post.tags,
          approval_required: post.approvalRequired,
          scheduled_timezone: selectedTz,
          scheduled_local_at: nextLocalDateTime,
        },
      });

      if (!resDraft.ok) {
        setFeedback({ type: "err", text: t(resDraft.error) });
        return;
      }

      setRescheduleTarget(null);
      setFeedback({
        type: "ok",
        text: t("Data planejada atualizada no rascunho."),
      });
      router.refresh();
    });
  }

  function handleDropOnDate(dateYmd: string) {
    setDragOverDate(null);
    if (!draggingPostId) return;
    const post = posts.find((item) => item.id === draggingPostId);
    setDraggingPostId(null);
    if (!post || !podeMover(post, ctx.activeOrg.id)) return;

    const existing = resolvePostCalendarDay(post, selectedTz);
    if (existing.dateYmd === dateYmd) return;
    const targetHm = existing.timeHm ?? "10:00";
    executePostDateMove(post, `${dateYmd}T${targetHm}`);
  }

  function handleQuickCreateSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!quickCreateDate || !marcaDaEmpresaAtiva || campanhaIndisponivel) return;
    setFeedback(null);

    if (quickTab === "seasonal") {
      startTransition(async () => {
        const res = await saveCalendarEventAction({
          orgIdDaAba: ctx.activeOrg.id,
          brandId: ctx.selectedBrandId ?? null,
          campaignId: quickCampaignId || null,
          eventType: quickEventType,
          title: quickTitle,
          description: quickDescription,
          startsOn: quickCreateDate,
          endsOn: quickEndDate || quickCreateDate,
        });
        if (!res.ok) {
          setFeedback({ type: "err", text: t(res.error) });
          return;
        }
        setQuickCreateDate(null);
        setFeedback({
          type: "ok",
          text: t("Data sazonal ou marco adicionado ao calendário."),
        });
        router.refresh();
      });
      return;
    }

    const safeHm = /^\d{2}:\d{2}$/.test(quickTime) ? quickTime : "10:00";
    const localDt = `${quickCreateDate}T${safeHm}`;

    startTransition(async () => {
      const res = await saveMarketingPostDraftAction({
        organizationId: ctx.activeOrg.id,
        payload: {
          entry_kind: quickTab,
          brand_id: ctx.selectedBrandId ?? null,
          campaign_id: quickCampaignId || null,
          assignee_user_id: quickAssigneeId || null,
          due_at: null,
          title: quickTitle,
          content:
            quickDescription.trim() ||
            (quickTab === "post" ? quickTitle.trim() : ""),
          media_items: [],
          targets: [],
          target_overrides: {},
          crosspost_policy: "explicit_only",
          tags: [],
          approval_required: true,
          scheduled_timezone: selectedTz,
          scheduled_local_at: localDt,
        },
      });

      if (!res.ok) {
        setFeedback({ type: "err", text: t(res.error) });
        return;
      }

      setQuickCreateDate(null);
      setFeedback({
        type: "ok",
        text:
          quickTab === "idea"
            ? t("Ideia editorial registrada no calendário.")
            : quickTab === "demand"
              ? t("Demanda registrada e atribuída no calendário.")
              : t("Rascunho de postagem criado no dia selecionado."),
      });
      router.refresh();
    });
  }

  async function handleIcsFileSelected(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const text = await file.text();
      setIcsTextContent(text);
    } catch {
      setFeedback({
        type: "err",
        text: t("Não foi possível ler o arquivo .ics selecionado."),
      });
    }
  }

  function handleImportIcsSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!marcaDaEmpresaAtiva) return;
    setFeedback(null);
    startTransition(async () => {
      const res = await importCalendarIcsAction({
        orgIdDaAba: ctx.activeOrg.id,
        icsContent: icsTextContent,
        brandId: ctx.selectedBrandId ?? null,
      });
      if (!res.ok) {
        setFeedback({ type: "err", text: t(res.error) });
        return;
      }
      setIcsModalOpen(false);
      setIcsTextContent("");
      setFeedback({
        type: "ok",
        text: `${res.data.importedCount} ${t("eventos importados com sucesso para o calendário.")}`,
      });
      router.refresh();
    });
  }

  function buildComposerHrefForDate(dateYmd: string): string {
    const qs = new URLSearchParams();
    qs.set("modo", "nova");
    qs.set("data", dateYmd);
    if (ctx.selectedBrandId) qs.set("marca", ctx.selectedBrandId);
    if (ctx.consolidatedMode) qs.set("consolidado", "1");
    return `/app/marketing/postagens?${qs.toString()}`;
  }

  function buildEditPostHref(postId: string): string {
    const qs = new URLSearchParams();
    qs.set("editar", postId);
    if (ctx.selectedBrandId) qs.set("marca", ctx.selectedBrandId);
    if (ctx.consolidatedMode) qs.set("consolidado", "1");
    return `/app/marketing/postagens?${qs.toString()}`;
  }

  if (unavailable) {
    return (
      <section className="space-y-4">
        <h1 className="text-2xl font-semibold tracking-tight">{t("Calendário editorial")}</h1>
        <p role="alert">{t("Não foi possível carregar as postagens.")}</p>
        <Button type="button" variant="outline" onClick={() => router.refresh()}>{t("Tentar novamente")}</Button>
      </section>
    );
  }

  function identificacao(post: MarketingPostRecord) {
    if (!ctx.consolidatedMode && !post.brandName) return null;
    return (
      <span className="block min-w-0 text-[11px] text-muted-foreground [overflow-wrap:anywhere]">
        {[
          ctx.consolidatedMode ? post.organizationName : null,
          post.brandName,
          post.organizationId !== ctx.activeOrg.id ? t("Somente leitura") : null,
        ].filter(Boolean).join(" · ")}
      </span>
    );
  }

  return (
    <div className="mx-auto flex w-full min-w-0 max-w-7xl flex-col gap-5">
      {/* Cabeçalho principal e ações de calendário */}
      <header className="flex flex-wrap items-start justify-between gap-4">
        <div className="min-w-0">
          <h1 className="text-2xl font-semibold tracking-tight text-foreground">
            {t("Calendário editorial")}
          </h1>
          <p className="mt-1 max-w-3xl text-sm text-muted-foreground">
            {t(
              "Planeje postagens, ideias, demandas e datas sazonais com fuso horário explícito e reagendamento auditável.",
            )}
          </p>
        </div>

        <div className="flex min-w-0 max-w-full flex-wrap items-center gap-2">
          <Button
            type="button"
            size="sm"
            variant="outline"
            disabled={!marcaDaEmpresaAtiva}
            onClick={() => openQuickCreateOnDay(todayYmd, "seasonal")}
          >
            <CalendarPlus size={16} aria-hidden />
            <span>{t("Nova data sazonal")}</span>
          </Button>

          <Button
            type="button"
            size="sm"
            variant="outline"
            disabled={!marcaDaEmpresaAtiva}
            onClick={() => setIcsModalOpen(true)}
          >
            <UploadSimple size={16} aria-hidden />
            <span>{t("Importar .ics")}</span>
          </Button>

          {icsDownloadHref ? (
            <Button asChild size="sm" variant="outline" className="min-w-0 max-w-full">
              <a href={icsDownloadHref} download>
                <DownloadSimple size={16} aria-hidden />
                <span className="truncate" title={ctx.activeOrg.displayName}>{t("Exportar .ics")} · {t("Empresa ativa:")} {ctx.activeOrg.displayName}</span>
              </a>
            </Button>
          ) : (
            <Button type="button" size="sm" variant="outline" className="min-w-0 max-w-full" disabled>
              <DownloadSimple size={16} aria-hidden />
              <span className="truncate" title={ctx.activeOrg.displayName}>{t("Exportar .ics")} · {t("Empresa ativa:")} {ctx.activeOrg.displayName}</span>
            </Button>
          )}

          {marcaDaEmpresaAtiva ? (
            <Button asChild size="sm">
              <Link href={buildComposerHrefForDate(todayYmd)}>
                <Plus size={16} aria-hidden />
                <span>{t("Nova postagem")}</span>
              </Link>
            </Button>
          ) : (
            <Badge variant="secondary">{t("Somente leitura")}</Badge>
          )}
        </div>
      </header>

      {feedback && (
        <div
          role="status"
          className={cn(
            "flex items-start justify-between gap-3 rounded-lg border px-4 py-3 text-sm",
            feedback.type === "ok"
              ? "border-emerald-500/40 bg-emerald-500/10 text-emerald-800 dark:text-emerald-200"
              : feedback.type === "warn"
                ? "border-amber-500/40 bg-amber-500/10 text-amber-900 dark:text-amber-200"
                : "border-destructive/40 bg-destructive/10 text-destructive",
          )}
        >
          <div className="flex items-start gap-2">
            {feedback.type !== "ok" && (
              <Warning size={18} className="mt-0.5 shrink-0" aria-hidden />
            )}
            <span>{feedback.text}</span>
          </div>
          <button
            type="button"
            onClick={() => setFeedback(null)}
            aria-label={t("Fechar aviso")}
            className="rounded-md p-0.5 opacity-75 hover:opacity-100 focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-hidden"
          >
            <X size={15} aria-hidden />
          </button>
        </div>
      )}

      {/* Barra de controles: modo de visão, navegação de período e fuso IANA explícito */}
      <section
        aria-label={t("Controles de período e fuso horário")}
        className="flex flex-col gap-3 rounded-xl border bg-card p-4"
      >
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-2">
            <div
              role="tablist"
              aria-label={t("Modo de visualização do calendário")}
              className="inline-flex rounded-lg border bg-muted/40 p-0.5 text-xs font-medium"
            >
              <button
                type="button"
                role="tab"
                aria-selected={viewMode === "mes"}
                onClick={() => setViewMode("mes")}
                className={cn(
                  "inline-flex items-center gap-1.5 rounded-md px-3 py-1.5 transition-colors focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-hidden",
                  viewMode === "mes"
                    ? "bg-card text-foreground shadow-xs"
                    : "text-muted-foreground hover:text-foreground",
                )}
              >
                <CalendarBlank size={14} aria-hidden />
                <span>{t("Mensal")}</span>
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={viewMode === "semana"}
                onClick={() => setViewMode("semana")}
                className={cn(
                  "inline-flex items-center gap-1.5 rounded-md px-3 py-1.5 transition-colors focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-hidden",
                  viewMode === "semana"
                    ? "bg-card text-foreground shadow-xs"
                    : "text-muted-foreground hover:text-foreground",
                )}
              >
                <Clock size={14} aria-hidden />
                <span>{t("Semanal")}</span>
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={viewMode === "lista"}
                onClick={() => setViewMode("lista")}
                className={cn(
                  "inline-flex items-center gap-1.5 rounded-md px-3 py-1.5 transition-colors focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-hidden",
                  viewMode === "lista"
                    ? "bg-card text-foreground shadow-xs"
                    : "text-muted-foreground hover:text-foreground",
                )}
              >
                <List size={14} aria-hidden />
                <span>{t("Lista")}</span>
              </button>
            </div>

            {viewMode !== "lista" && (
              <div className="flex items-center gap-1">
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  onClick={() => shiftPeriod(-1)}
                  aria-label={t("Período anterior")}
                >
                  <CaretLeft size={15} aria-hidden />
                </Button>
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  onClick={goToToday}
                >
                  {t("Hoje")}
                </Button>
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  onClick={() => shiftPeriod(1)}
                  aria-label={t("Próximo período")}
                >
                  <CaretRight size={15} aria-hidden />
                </Button>
                <span className="ml-2 text-sm font-semibold capitalize text-foreground">
                  {periodHeading}
                </span>
              </div>
            )}
          </div>

          {/* Seletor explícito de Fuso Horário IANA */}
          <div className="flex flex-wrap items-center gap-2">
            <label
              htmlFor="cal-iana-tz"
              className="inline-flex items-center gap-1.5 text-xs font-medium text-muted-foreground"
            >
              <Clock size={14} aria-hidden />
              <span>{t("Fuso horário (IANA):")}</span>
            </label>
            <select
              id="cal-iana-tz"
              value={selectedTz}
              onChange={(e) => setSelectedTz(e.target.value)}
              className="h-8 rounded-md border bg-background px-2.5 text-xs font-medium text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-hidden"
            >
              {timezoneOptions.map((tz) => (
                <option key={tz} value={tz}>
                  {tz}
                </option>
              ))}
            </select>
          </div>
        </div>

        {/* Barra de Filtros */}
        <div className="grid grid-cols-1 gap-2.5 border-t pt-3 sm:grid-cols-2 lg:grid-cols-6">
          <div className="space-y-1">
            <label htmlFor="f-cal-kind" className="flex items-center gap-1 text-[11px] font-medium text-muted-foreground">
              <Funnel size={12} aria-hidden />
              <span>{t("Tipo de item")}</span>
            </label>
            <select
              id="f-cal-kind"
              value={kindFilter}
              onChange={(e) => setKindFilter(e.target.value)}
              className="h-8 w-full rounded-md border bg-background px-2 text-xs text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-hidden"
            >
              <option value="all">{t("Todos os tipos")}</option>
              <option value="post">{t("Postagens")}</option>
              <option value="idea">{t("Ideias")}</option>
              <option value="demand">{t("Demandas")}</option>
              <option value="seasonal">{t("Datas sazonais e marcos")}</option>
            </select>
          </div>

          <div className="space-y-1">
            <label htmlFor="f-cal-net" className="block text-[11px] font-medium text-muted-foreground">
              {t("Rede social")}
            </label>
            <select
              id="f-cal-net"
              value={networkFilter}
              onChange={(e) => setNetworkFilter(e.target.value)}
              className="h-8 w-full rounded-md border bg-background px-2 text-xs text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-hidden"
            >
              <option value="all">{t("Todas as redes")}</option>
              {MARKETING_NETWORKS.map((net) => (
                <option key={net} value={net}>
                  {getNetworkLabel(net)}
                </option>
              ))}
            </select>
          </div>

          <div className="space-y-1">
            <label htmlFor="f-cal-dest" className="block text-[11px] font-medium text-muted-foreground">
              {t("Conta autorizada")}
            </label>
            <select
              id="f-cal-dest"
              value={destinationFilter}
              disabled={!marcaDaEmpresaAtiva}
              onChange={(e) => setDestinationFilter(e.target.value)}
              className="h-8 w-full rounded-md border bg-background px-2 text-xs text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-hidden"
            >
              <option value="all">{t("Todas as contas")}</option>
              {destinationFilter !== "all" && !contaSelecionada && (
                <option disabled value={destinationFilter}>{t("Indisponível")}</option>
              )}
              {contasDaAba.map((dest) => (
                <option key={dest.grantId} value={dest.grantId}>
                  {dest.networkLabel} · {dest.displayName} ({dest.connectionLabel || dest.providerTitle})
                </option>
              ))}
            </select>
          </div>

          <div className="space-y-1">
            <label htmlFor="f-cal-camp" className="block text-[11px] font-medium text-muted-foreground">
              {t("Campanha")}
            </label>
            <select
              id="f-cal-camp"
              value={campaignFilter}
              onChange={(e) => setCampaignFilter(e.target.value)}
              className="h-8 w-full rounded-md border bg-background px-2 text-xs text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-hidden"
            >
              <option value="all">{t("Todas as campanhas")}</option>
              {campaigns.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name}
                </option>
              ))}
            </select>
          </div>

          <div className="space-y-1">
            <label htmlFor="f-cal-member" className="block text-[11px] font-medium text-muted-foreground">
              {t("Responsável")}
            </label>
            <select
              id="f-cal-member"
              value={assigneeFilter}
              onChange={(e) => setAssigneeFilter(e.target.value)}
              className="h-8 w-full rounded-md border bg-background px-2 text-xs text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-hidden"
            >
              <option value="all">{t("Toda a equipe")}</option>
              {members.map((m) => (
                <option key={m.userId} value={m.userId}>
                  {m.fullName}
                </option>
              ))}
            </select>
          </div>

          <div className="space-y-1">
            <label htmlFor="f-cal-status" className="block text-[11px] font-medium text-muted-foreground">
              {t("Status editorial")}
            </label>
            <select
              id="f-cal-status"
              value={statusFilter}
              onChange={(e) => setStatusFilter(e.target.value)}
              className="h-8 w-full rounded-md border bg-background px-2 text-xs text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-hidden"
            >
              <option value="all">{t("Todos os status")}</option>
              {(Object.keys(POST_STATUS_LABELS) as Array<keyof typeof POST_STATUS_LABELS>).map(
                (st) => (
                  <option key={st} value={st}>
                    {t(POST_STATUS_LABELS[st])}
                  </option>
                ),
              )}
            </select>
          </div>
        </div>
      </section>

      {/* Painel de Criação Rápida no Dia Clicado */}
      {quickCreateDate && (
        <form
          onSubmit={handleQuickCreateSubmit}
          className="space-y-4 rounded-xl border bg-card p-5 shadow-xs"
        >
          <div className="flex flex-wrap items-center justify-between gap-2 border-b pb-3">
            <div>
              <h2 className="text-base font-semibold text-foreground">
                {t("Adicionar ao dia")}{" "}
                {formatMarketingDateOnly(quickCreateDate, localeTag, "UTC")}
              </h2>
              <p className="text-xs text-muted-foreground">
                {t(
                  "Registre rapidamente uma postagem, ideia, demanda para a equipe ou data sazonal.",
                )}
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <Button asChild size="sm" variant="outline">
                <Link href={buildComposerHrefForDate(quickCreateDate)}>
                  <Sparkle size={14} aria-hidden />
                  <span>{t("Abrir compositor completo nesta data")}</span>
                </Link>
              </Button>
              <Button
                type="button"
                size="sm"
                variant="ghost"
                onClick={() => setQuickCreateDate(null)}
                aria-label={t("Fechar criação rápida")}
              >
                <X size={16} aria-hidden />
              </Button>
            </div>
          </div>

          <div
            role="tablist"
            aria-label={t("Tipo de registro rápido")}
            className="flex flex-wrap gap-1.5"
          >
            {(["post", "idea", "demand", "seasonal"] as const).map((tab) => {
              const label =
                tab === "seasonal"
                  ? t("Data sazonal / Marco")
                  : t(ENTRY_KIND_LABELS[tab]);
              const active = quickTab === tab;
              return (
                <button
                  key={tab}
                  type="button"
                  role="tab"
                  aria-selected={active}
                  disabled={tab === "seasonal" && !marcaDaEmpresaAtiva}
                  onClick={() => setQuickTab(tab)}
                  className={cn(
                    "rounded-full border px-3 py-1 text-xs font-medium transition-colors focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-hidden",
                    active
                      ? "border-primary bg-primary text-primary-foreground"
                      : "bg-background text-muted-foreground hover:text-foreground",
                  )}
                >
                  {label}
                </button>
              );
            })}
          </div>

          <div className="grid grid-cols-1 gap-4 md:grid-cols-3">
            <div className="space-y-1.5 md:col-span-2">
              <Label htmlFor="quick-title">{t("Título")}</Label>
              <Input
                id="quick-title"
                required
                value={quickTitle}
                onChange={(e) => setQuickTitle(e.target.value)}
                placeholder={t("Ex.: Carrossel sobre tendências do trimestre")}
              />
            </div>

            {quickTab === "seasonal" ? (
              <div className="space-y-1.5">
                <Label htmlFor="quick-ev-type">{t("Categoria da data")}</Label>
                <select
                  id="quick-ev-type"
                  value={quickEventType}
                  onChange={(e) =>
                    setQuickEventType(
                      e.target.value as MarketingCalendarEventRecord["eventType"],
                    )
                  }
                  className="h-9 w-full rounded-md border bg-background px-3 text-sm text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-hidden"
                >
                  {(Object.keys(EVENT_TYPE_LABELS) as Array<keyof typeof EVENT_TYPE_LABELS>).map(
                    (evKey) => (
                      <option key={evKey} value={evKey}>
                        {t(EVENT_TYPE_LABELS[evKey])}
                      </option>
                    ),
                  )}
                </select>
              </div>
            ) : (
              <div className="space-y-1.5">
                <Label htmlFor="quick-time">
                  {t("Horário local")} ({selectedTz})
                </Label>
                <Input
                  id="quick-time"
                  type="time"
                  value={quickTime}
                  onChange={(e) => setQuickTime(e.target.value)}
                />
              </div>
            )}
          </div>

          <div className="grid grid-cols-1 gap-4 md:grid-cols-3">
            <div className="space-y-1.5">
              <Label htmlFor="quick-camp">{t("Campanha vinculada")}</Label>
              <select
                id="quick-camp"
                value={quickCampaignId}
                onChange={(e) => setQuickCampaignId(e.target.value)}
                className="h-9 w-full rounded-md border bg-background px-3 text-sm text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-hidden"
              >
                <option value="">{t("Sem campanha")}</option>
                {campanhaIndisponivel && (
                  <option value={quickCampaignId} disabled>{t("Indisponível")}</option>
                )}
                {campanhasDaAba.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name}
                  </option>
                ))}
              </select>
            </div>

            {quickTab === "seasonal" ? (
              <div className="space-y-1.5">
                <Label htmlFor="quick-end-date">{t("Data final (opcional)")}</Label>
                <Input
                  id="quick-end-date"
                  type="date"
                  min={quickCreateDate}
                  value={quickEndDate}
                  onChange={(e) => setQuickEndDate(e.target.value)}
                />
              </div>
            ) : (
              <div className="space-y-1.5">
                <Label htmlFor="quick-assignee">{t("Responsável")}</Label>
                <select
                  id="quick-assignee"
                  value={quickAssigneeId}
                  onChange={(e) => setQuickAssigneeId(e.target.value)}
                  className="h-9 w-full rounded-md border bg-background px-3 text-sm text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-hidden"
                >
                  <option value="">{t("Não atribuído")}</option>
                  {members.map((m) => (
                    <option key={m.userId} value={m.userId}>
                      {m.fullName}
                    </option>
                  ))}
                </select>
              </div>
            )}
          </div>

          <div className="space-y-1.5">
            <Label htmlFor="quick-desc">
              {quickTab === "post"
                ? t("Rascunho inicial da legenda")
                : t("Briefing / observações")}
            </Label>
            <Textarea
              id="quick-desc"
              rows={3}
              value={quickDescription}
              onChange={(e) => setQuickDescription(e.target.value)}
              placeholder={t("Anote os pontos principais, referências ou chamada para ação...")}
            />
          </div>

          <div className="flex flex-wrap justify-end gap-2 border-t pt-3">
            <Button
              type="button"
              variant="outline"
              onClick={() => setQuickCreateDate(null)}
              disabled={isPending}
            >
              {t("Cancelar")}
            </Button>
            <Button type="submit" disabled={isPending || !marcaDaEmpresaAtiva || campanhaIndisponivel}>
              {isPending ? t("Salvando...") : t("Salvar no calendário")}
            </Button>
          </div>
        </form>
      )}

      {/* Modal/Painel de Reagendamento Acessível */}
      {rescheduleTarget && (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            if (!rescheduleLocalDt) return;
            executePostDateMove(rescheduleTarget, rescheduleLocalDt);
          }}
          className="space-y-4 rounded-xl border border-primary/40 bg-card p-5 shadow-xs"
        >
          <div className="flex items-start justify-between gap-2">
            <div>
              <h2 className="text-base font-semibold text-foreground">
                {t("Reagendar item editorial")}
              </h2>
              <p className="text-xs text-muted-foreground">
                {rescheduleTarget.title} · {t("Fuso ativo:")} {selectedTz}
              </p>
            </div>
            <Button
              type="button"
              size="sm"
              variant="ghost"
              onClick={() => setRescheduleTarget(null)}
              aria-label={t("Fechar reagendamento")}
            >
              <X size={16} aria-hidden />
            </Button>
          </div>

          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <div className="space-y-1.5">
              <Label htmlFor="resched-dt">{t("Nova data e horário local")}</Label>
              <Input
                id="resched-dt"
                type="datetime-local"
                required
                value={rescheduleLocalDt}
                onChange={(e) => setRescheduleLocalDt(e.target.value)}
              />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="resched-tz">{t("Fuso horário IANA")}</Label>
              <select
                id="resched-tz"
                value={selectedTz}
                onChange={(e) => setSelectedTz(e.target.value)}
                className="h-9 w-full rounded-md border bg-background px-3 text-sm text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-hidden"
              >
                {timezoneOptions.map((tz) => (
                  <option key={tz} value={tz}>
                    {tz}
                  </option>
                ))}
              </select>
            </div>
          </div>

          <div className="flex flex-wrap justify-end gap-2 border-t pt-3">
            <Button
              type="button"
              variant="outline"
              onClick={() => setRescheduleTarget(null)}
              disabled={isPending}
            >
              {t("Cancelar")}
            </Button>
            <Button type="submit" disabled={isPending}>
              {isPending ? t("Atualizando...") : t("Confirmar novo horário")}
            </Button>
          </div>
        </form>
      )}

      {/* Painel de Importação de Arquivo .ics */}
      {icsModalOpen && (
        <form
          onSubmit={handleImportIcsSubmit}
          className="space-y-4 rounded-xl border bg-card p-5 shadow-xs"
        >
          <div className="flex items-start justify-between gap-2">
            <div>
              <h2 className="text-base font-semibold text-foreground">
                {t("Importar calendário externo (.ics)")}
              </h2>
              <p className="text-xs text-muted-foreground">
                {t(
                  "Importe feriados, janelas comerciais ou agendas externas no formato padrão iCalendar (VEVENT).",
                )}
              </p>
            </div>
            <Button
              type="button"
              size="sm"
              variant="ghost"
              onClick={() => setIcsModalOpen(false)}
              aria-label={t("Fechar importação .ics")}
            >
              <X size={16} aria-hidden />
            </Button>
          </div>

          <div className="space-y-2">
            <input
              ref={icsFileInputRef}
              type="file"
              accept=".ics,text/calendar"
              onChange={(e) => void handleIcsFileSelected(e)}
              className="hidden"
            />
            <Button
              type="button"
              size="sm"
              variant="outline"
              onClick={() => icsFileInputRef.current?.click()}
            >
              <UploadSimple size={15} aria-hidden />
              <span>{t("Selecionar arquivo .ics do computador")}</span>
            </Button>
          </div>

          <div className="space-y-1.5">
            <Label htmlFor="ics-raw">{t("Conteúdo iCalendar (.ics)")}</Label>
            <Textarea
              id="ics-raw"
              rows={5}
              required
              value={icsTextContent}
              onChange={(e) => setIcsTextContent(e.target.value)}
              placeholder={t("Selecione um arquivo acima ou cole o conteúdo BEGIN:VCALENDAR...")}
            />
          </div>

          <div className="flex flex-wrap justify-end gap-2 border-t pt-3">
            <Button
              type="button"
              variant="outline"
              onClick={() => setIcsModalOpen(false)}
              disabled={isPending}
            >
              {t("Cancelar")}
            </Button>
            <Button type="submit" disabled={isPending || !marcaDaEmpresaAtiva || !icsTextContent.trim()}>
              {isPending ? t("Importando...") : t("Importar eventos")}
            </Button>
          </div>
        </form>
      )}

      {/* VISÃO MENSAL */}
      {viewMode === "mes" && (
        <section
          aria-label={t("Grade mensal do calendário editorial")}
          className="overflow-hidden rounded-xl border bg-card"
        >
          <div className="overflow-x-auto">
            <div className="min-w-[700px]">
              <div className="grid grid-cols-7 border-b bg-muted/30 text-center text-xs font-semibold text-muted-foreground">
                {WEEKDAY_INDICES.map((dowIdx) => (
                  <div key={dowIdx} className="px-2 py-2.5">
                    {t(WEEKDAY_SHORT_LABELS[dowIdx])}
                  </div>
                ))}
              </div>

              <div className="grid grid-cols-7">
                {monthCells.map((cell) => {
                  const dayEvents = eventsByDay.get(cell.dateYmd) ?? [];
                  const dayPosts = postsByDay.get(cell.dateYmd) ?? [];
                  const isToday = cell.dateYmd === todayYmd;
                  const isDropTarget = dragOverDate === cell.dateYmd;

                  return (
                    <div
                      key={cell.dateYmd}
                      onDragOver={(e) => {
                        if (!draggingPostId) return;
                        e.preventDefault();
                        if (dragOverDate !== cell.dateYmd) setDragOverDate(cell.dateYmd);
                      }}
                      onDragLeave={() => {
                        if (dragOverDate === cell.dateYmd) setDragOverDate(null);
                      }}
                      onDrop={(e) => {
                        e.preventDefault();
                        handleDropOnDate(cell.dateYmd);
                      }}
                      className={cn(
                        "flex min-h-32 flex-col gap-1.5 border-r border-b p-2 transition-colors last:border-r-0",
                        !cell.inMonth && "bg-muted/20 text-muted-foreground",
                        isDropTarget && "bg-primary/10 ring-2 ring-primary ring-inset",
                      )}
                    >
                      <div className="flex items-center justify-between gap-1">
                        <span
                          className={cn(
                            "inline-flex h-6 min-w-6 items-center justify-center rounded-full px-1.5 text-xs font-semibold tabular-nums",
                            isToday
                              ? "bg-primary text-primary-foreground"
                              : "text-foreground",
                          )}
                        >
                          {cell.dayNumber}
                        </span>

                        <button
                          type="button"
                          disabled={!marcaDaEmpresaAtiva}
                          onClick={() => openQuickCreateOnDay(cell.dateYmd, "post")}
                          aria-label={t("Criar item neste dia")}
                          title={t("Criar item neste dia")}
                          className="rounded-md p-1 text-muted-foreground hover:bg-muted hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-hidden"
                        >
                          <Plus size={13} aria-hidden />
                        </button>
                      </div>

                      {/* Datas sazonais e marcos */}
                      {dayEvents.map((ev) => (
                        <div
                          key={ev.id}
                          className="truncate rounded-md border border-amber-500/30 bg-amber-500/10 px-1.5 py-0.5 text-[11px] font-medium text-amber-900 dark:text-amber-200"
                          title={`${ev.title}${ev.description ? ` — ${ev.description}` : ""}`}
                        >
                          ★ {ev.title}
                        </div>
                      ))}

                      {/* Postagens, ideias e demandas */}
                      {dayPosts.map(({ post, timeHm }) => {
                        const canMove = podeMover(post, ctx.activeOrg.id);
                        const statusKey = statusDoCalendario(post.status);
                        return (
                          <div
                            key={post.id}
                            draggable={canMove}
                            onDragStart={() => {
                              if (canMove) setDraggingPostId(post.id);
                            }}
                            onDragEnd={() => {
                              setDraggingPostId(null);
                              setDragOverDate(null);
                            }}
                            className={cn(
                              "group flex min-w-0 flex-col gap-1 rounded-md border bg-background p-1.5 text-[11px] shadow-2xs [overflow-wrap:anywhere]",
                              post.entryKind === "idea" && "border-dashed border-sky-500/50",
                              post.entryKind === "demand" && "border-violet-500/40",
                              canMove && "cursor-grab active:cursor-grabbing",
                            )}
                          >
                            {identificacao(post)}
                            <div className="flex items-center justify-between gap-1">
                              <span className="truncate font-semibold text-foreground" title={post.title}>
                                {timeHm ? `${timeHm} · ` : ""}
                                {post.title}
                              </span>
                            </div>

                            <div className="flex flex-wrap items-center justify-between gap-1">
                              <span className="text-[10px] text-muted-foreground">
                                {t(ENTRY_KIND_LABELS[post.entryKind])} ·{" "}
                                {t(POST_STATUS_LABELS[statusKey])}
                              </span>

                              <div className="flex items-center gap-1">
                                {canMove && (
                                  <button
                                    type="button"
                                    onClick={() => openRescheduleDialog(post)}
                                    title={t("Reagendar")}
                                    aria-label={t("Reagendar")}
                                    className="rounded-md px-1 py-0.5 text-[10px] font-medium text-primary hover:bg-primary/10 focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-hidden"
                                  >
                                    {t("Data")}
                                  </button>
                                )}
                                {post.organizationId === ctx.activeOrg.id && (
                                  <Link
                                    href={buildEditPostHref(post.id)}
                                    aria-label={t("Abrir no compositor")}
                                    title={t("Abrir no compositor")}
                                    className="rounded-md p-0.5 text-muted-foreground hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-hidden"
                                  >
                                    <PencilSimple size={12} aria-hidden />
                                  </Link>
                                )}
                              </div>
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  );
                })}
              </div>
            </div>
          </div>
        </section>
      )}

      {/* VISÃO SEMANAL */}
      {viewMode === "semana" && (
        <section
          aria-label={t("Grade semanal do calendário editorial")}
          tabIndex={0}
          className="grid min-w-0 max-w-full grid-cols-1 gap-2 overflow-x-auto p-1 focus-visible:ring-2 2xl:gap-3 focus-visible:ring-inset focus-visible:ring-ring md:grid-cols-[repeat(7,minmax(8.25rem,1fr))]"
        >
          {weekCells.map((cell) => {
            const dayEvents = eventsByDay.get(cell.dateYmd) ?? [];
            const dayPosts = postsByDay.get(cell.dateYmd) ?? [];
            const isToday = cell.dateYmd === todayYmd;
            const dowKey = (
              cell.dow >= 0 && cell.dow <= 6 ? cell.dow : 0
            ) as keyof typeof WEEKDAY_SHORT_LABELS;

            return (
              <div
                key={cell.dateYmd}
                onDragOver={(e) => {
                  if (!draggingPostId) return;
                  e.preventDefault();
                  if (dragOverDate !== cell.dateYmd) setDragOverDate(cell.dateYmd);
                }}
                onDragLeave={() => {
                  if (dragOverDate === cell.dateYmd) setDragOverDate(null);
                }}
                onDrop={(e) => {
                  e.preventDefault();
                  handleDropOnDate(cell.dateYmd);
                }}
                className={cn(
                  "flex min-h-56 min-w-0 flex-col gap-2 rounded-xl border bg-card p-2 [overflow-wrap:anywhere] 2xl:p-3",
                  isToday && "border-primary/60",
                  dragOverDate === cell.dateYmd && "bg-primary/10 ring-2 ring-primary",
                )}
              >
                <div className="flex flex-wrap items-center justify-between gap-1 border-b pb-2">
                  <div>
                    <p className="text-[11px] font-medium uppercase text-muted-foreground">
                      {t(WEEKDAY_SHORT_LABELS[dowKey])}
                    </p>
                    <p className="text-sm font-semibold tabular-nums text-foreground">
                      {formatMarketingDateOnly(cell.dateYmd, localeTag, "UTC")}
                    </p>
                  </div>
                  <Button
                    type="button"
                    size="sm"
                    variant="ghost"
                    disabled={!marcaDaEmpresaAtiva}
                    onClick={() => openQuickCreateOnDay(cell.dateYmd, "post")}
                    aria-label={t("Criar item neste dia")}
                  >
                    <Plus size={15} aria-hidden />
                  </Button>
                </div>

                {dayEvents.length === 0 && dayPosts.length === 0 ? (
                  <p className="py-4 text-center text-xs text-muted-foreground">
                    {t("Sem pautas neste dia")}
                  </p>
                ) : (
                  <div className="flex flex-col gap-2">
                    {dayEvents.map((ev) => (
                      <div
                        key={ev.id}
                        className="rounded-md border border-amber-500/30 bg-amber-500/10 p-2 text-xs text-amber-900 dark:text-amber-200"
                      >
                        <p className="font-semibold">★ {ev.title}</p>
                        {ev.description && (
                          <p className="mt-0.5 line-clamp-2 text-[11px] opacity-85">
                            {ev.description}
                          </p>
                        )}
                      </div>
                    ))}

                    {dayPosts.map(({ post, timeHm }) => {
                      const canMove = podeMover(post, ctx.activeOrg.id);
                      const statusKey = statusDoCalendario(post.status);
                      return (
                        <article
                          key={post.id}
                          draggable={canMove}
                          onDragStart={() => {
                            if (canMove) setDraggingPostId(post.id);
                          }}
                          onDragEnd={() => {
                            setDraggingPostId(null);
                            setDragOverDate(null);
                          }}
                          className="min-w-0 space-y-1.5 rounded-lg border bg-background p-2 text-xs shadow-2xs 2xl:p-2.5"
                        >
                          <div className="flex flex-wrap items-center justify-between gap-1">
                            <Badge variant="secondary" className="text-[10px]">
                              {t(ENTRY_KIND_LABELS[post.entryKind])}
                            </Badge>
                            {timeHm && (
                              <span className="font-mono text-[11px] text-muted-foreground">
                                {timeHm}
                              </span>
                            )}
                          </div>
                          {identificacao(post)}
                          <p className="font-semibold text-foreground">{post.title}</p>
                          <p className="text-[11px] text-muted-foreground">
                            {t(POST_STATUS_LABELS[statusKey])}
                          </p>
                          <div className="flex flex-wrap items-center justify-between gap-1 pt-1">
                            {canMove && (
                              <Button
                                type="button"
                                size="sm"
                                variant="ghost"
                                onClick={() => openRescheduleDialog(post)}
                                className="h-6 px-2 text-[11px]"
                              >
                                {t("Reagendar")}
                              </Button>
                            )}
                            {post.organizationId === ctx.activeOrg.id && (
                              <Button asChild size="sm" variant="outline" className="h-6 px-2 text-[11px]">
                                <Link href={buildEditPostHref(post.id)}>{t("Abrir")}</Link>
                              </Button>
                            )}
                          </div>
                        </article>
                      );
                    })}
                  </div>
                )}
              </div>
            );
          })}
        </section>
      )}

      {/* VISÃO EM LISTA */}
      {viewMode === "lista" && (
        <section aria-label={t("Agenda editorial em lista")} className="space-y-4">
          {listDays.length === 0 ? (
            <div className="rounded-xl border border-dashed bg-card p-8 text-center">
              <CalendarBlank size={28} className="mx-auto text-muted-foreground" aria-hidden />
              <h2 className="mt-3 text-base font-semibold text-foreground">
                {t("Nenhum item encontrado para os filtros selecionados")}
              </h2>
              <p className="mx-auto mt-1 max-w-lg text-sm text-muted-foreground">
                {t(
                  "Adicione uma nova postagem, ideia editorial ou importe suas datas sazonais via arquivo .ics.",
                )}
              </p>
              <div className="mt-4 flex flex-wrap justify-center gap-2">
                <Button
                  type="button"
                  size="sm"
                  disabled={!marcaDaEmpresaAtiva}
                  onClick={() => openQuickCreateOnDay(todayYmd, "post")}
                >
                  <Plus size={16} aria-hidden />
                  <span>{t("Criar pauta hoje")}</span>
                </Button>
              </div>
            </div>
          ) : (
            listDays.map((dateYmd) => {
              const dayEvents = eventsByDay.get(dateYmd) ?? [];
              const dayPosts = postsByDay.get(dateYmd) ?? [];
              return (
                <div key={dateYmd} className="rounded-xl border bg-card p-4">
                  <div className="flex flex-wrap items-center justify-between gap-2 border-b pb-2.5">
                    <h2 className="text-sm font-semibold text-foreground">
                      {formatMarketingDateOnly(dateYmd, localeTag, "UTC")}
                      {dateYmd === todayYmd && (
                        <Badge variant="default" className="ml-2 text-[10px]">
                          {t("Hoje")}
                        </Badge>
                      )}
                    </h2>
                    <Button
                      type="button"
                      size="sm"
                      variant="ghost"
                      disabled={!marcaDaEmpresaAtiva}
                      onClick={() => openQuickCreateOnDay(dateYmd, "post")}
                    >
                      <Plus size={14} aria-hidden />
                      <span>{t("Adicionar neste dia")}</span>
                    </Button>
                  </div>

                  <div className="mt-3 space-y-2.5">
                    {dayEvents.map((ev) => (
                      <div
                        key={ev.id}
                        className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-xs text-amber-900 dark:text-amber-200"
                      >
                        <div>
                          <span className="font-semibold">★ {ev.title}</span>
                          {ev.description && (
                            <span className="ml-2 opacity-85">{ev.description}</span>
                          )}
                        </div>
                        <Badge variant="outline" className="text-[10px]">
                          {t(EVENT_TYPE_LABELS[ev.eventType])}
                        </Badge>
                      </div>
                    ))}

                    {dayPosts.map(({ post }) => {
                      const canMove = podeMover(post, ctx.activeOrg.id);
                      const statusKey = statusDoCalendario(post.status);
                      return (
                        <div
                          key={post.id}
                          className="flex flex-wrap items-center justify-between gap-3 rounded-lg border bg-background p-3"
                        >
                          <div className="min-w-0 flex-1 space-y-1 [overflow-wrap:anywhere]">
                            <div className="flex flex-wrap items-center gap-1.5">
                              <Badge variant="secondary" className="text-[11px]">
                                {t(ENTRY_KIND_LABELS[post.entryKind])}
                              </Badge>
                              <Badge variant="outline" className="text-[11px]">
                                {t(POST_STATUS_LABELS[statusKey])}
                              </Badge>
                              {post.campaignName && (
                                <Badge variant="outline" className="text-[11px]">
                                  {post.campaignName}
                                </Badge>
                              )}
                              {post.targets.map((tg) => (
                                <Badge
                                  key={`${tg.connection_id}:${tg.destination_id}`}
                                  variant="outline"
                                  className="text-[10px]"
                                >
                                  {getNetworkLabel(tg.platform)}
                                </Badge>
                              ))}
                            </div>
                            {identificacao(post)}
                            <p className="truncate text-sm font-semibold text-foreground" title={post.title}>
                              {post.title}
                            </p>
                            <p className="text-xs text-muted-foreground">
                              {post.scheduledAt
                                ? `${post.status === "scheduled" ? t("Agendado:") : t("Data")} ${formatMarketingDateTime(post.scheduledAt, localeTag, selectedTz)} (${selectedTz})`
                                : `${t("Criado:")} ${formatMarketingDateTime(post.createdAt, localeTag, selectedTz)}`}
                              {post.assigneeName ? ` · ${post.assigneeName}` : ""}
                            </p>
                          </div>

                          <div className="flex flex-wrap items-center gap-2">
                            {canMove && (
                              <Button
                                type="button"
                                size="sm"
                                variant="outline"
                                onClick={() => openRescheduleDialog(post)}
                              >
                                <Clock size={14} aria-hidden />
                                <span>{t("Reagendar")}</span>
                              </Button>
                            )}
                            {post.organizationId === ctx.activeOrg.id && (
                              <Button asChild size="sm">
                                <Link href={buildEditPostHref(post.id)}>
                                  <PencilSimple size={14} aria-hidden />
                                  <span>{t("Editar no compositor")}</span>
                                </Link>
                              </Button>
                            )}
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </div>
              );
            })
          )}
        </section>
      )}
    </div>
  );
}
