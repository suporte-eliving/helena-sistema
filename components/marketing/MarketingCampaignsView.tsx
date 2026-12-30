"use client";

import { copyToClipboard as copyText } from "@/lib/clipboard";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useMemo, useState, useTransition } from "react";

import { saveMarketingCampaignAction } from "@/app/app/marketing/actions";
import type {
  MarketingCampaignRecord,
  MarketingWorkspaceContext,
} from "@/app/app/marketing/_lib/types";
import { formatMarketingDateOnly } from "@/components/marketing/date-format";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { useTagDeIdioma } from "@/hooks/i18n/useLocaleDeData";
import { useT } from "@/hooks/i18n/useT";
import { MARKETING_NETWORKS, getNetworkLabel } from "@/lib/channels/marketing/contracts";
import {
  Check,
  Copy,
  Flag,
  PencilSimple,
  Plus,
  Sparkle,
} from "@/lib/ui/icons";
import { cn } from "@/lib/utils";

const CAMPAIGN_STATUS_LABELS = {
  planning: "Em planejamento",
  active: "Ativa",
  paused: "Pausada",
  completed: "Concluída",
  archived: "Arquivada",
} as const;

function formatCurrencyFromCents(cents: number | null, currency: string, localeTag: string): string {
  if (cents === null || Number.isNaN(cents)) return "—";
  try {
    return new Intl.NumberFormat(localeTag, {
      style: "currency",
      currency: currency || "BRL",
    }).format(cents / 100);
  } catch {
    return `${(cents / 100).toFixed(2)} ${currency || "BRL"}`;
  }
}

export function MarketingCampaignsView({
  ctx,
  campaigns,
}: {
  ctx: MarketingWorkspaceContext;
  campaigns: MarketingCampaignRecord[];
}) {
  const t = useT();
  const localeTag = useTagDeIdioma();
  const router = useRouter();
  const [isPending, startTransition] = useTransition();

  const [activeTab, setActiveTab] = useState<"campaigns" | "templates">("campaigns");
  const [statusFilter, setStatusFilter] = useState<string>("all");
  const [formOpen, setFormOpen] = useState(false);
  const [feedback, setFeedback] = useState<{ type: "ok" | "err"; text: string } | null>(null);
  const [copiedId, setCopiedId] = useState<string | null>(null);

  // Estado do formulário de criação/edição
  const [editingId, setEditingId] = useState<string | undefined>(undefined);
  const [brandId, setBrandId] = useState<string>(ctx.selectedBrandId ?? "");
  const [name, setName] = useState("");
  const [objective, setObjective] = useState("");
  const [briefing, setBriefing] = useState("");
  const [targetAudience, setTargetAudience] = useState("");
  const [startDate, setStartDate] = useState("");
  const [endDate, setEndDate] = useState("");
  const [status, setStatus] = useState<MarketingCampaignRecord["status"]>("planning");
  const [isTemplate, setIsTemplate] = useState(false);
  const [selectedChannels, setSelectedChannels] = useState<string[]>(["instagram", "facebook"]);
  const [tagsText, setTagsText] = useState("");
  const [budgetDecimal, setBudgetDecimal] = useState("");
  const [utmSource, setUtmSource] = useState("social");
  const [utmMedium, setUtmMedium] = useState("organico");
  const [utmCampaign, setUtmCampaign] = useState("");
  const [utmContent, setUtmContent] = useState("");
  const [landingPathPreview, setLandingPathPreview] = useState("/oferta");

  const regularCampaigns = useMemo(
    () =>
      campaigns.filter(
        (c) => !c.isTemplate && (statusFilter === "all" || c.status === statusFilter),
      ),
    [campaigns, statusFilter],
  );

  const templateCampaigns = useMemo(
    () => campaigns.filter((c) => c.isTemplate),
    [campaigns],
  );

  const attributionSummary = useMemo(() => {
    let posts = 0;
    let contacts = 0;
    let leads = 0;
    let revenueCents = 0;
    for (const c of regularCampaigns) {
      posts += c.postsCount;
      contacts += c.attributedContactsCount;
      leads += c.attributedLeadsCount;
      revenueCents += c.attributedRevenueCents;
    }
    return { posts, contacts, leads, revenueCents };
  }, [regularCampaigns]);

  const utmQueryPreview = useMemo(() => {
    const params = new URLSearchParams();
    if (utmSource.trim()) params.set("utm_source", utmSource.trim());
    if (utmMedium.trim()) params.set("utm_medium", utmMedium.trim());
    const effectiveCamp =
      utmCampaign.trim() ||
      name
        .trim()
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, "-")
        .replace(/^-+|-+$/g, "");
    if (effectiveCamp) params.set("utm_campaign", effectiveCamp);
    if (utmContent.trim()) params.set("utm_content", utmContent.trim());
    const qs = params.toString();
    const base = landingPathPreview.trim() || "/";
    return qs ? `${base}${base.includes("?") ? "&" : "?"}${qs}` : base;
  }, [utmSource, utmMedium, utmCampaign, utmContent, name, landingPathPreview]);

  function openFreshForm(asTemplate = false) {
    setEditingId(undefined);
    setBrandId(ctx.selectedBrandId ?? "");
    setName("");
    setObjective("");
    setBriefing("");
    setTargetAudience("");
    setStartDate("");
    setEndDate("");
    setStatus("planning");
    setIsTemplate(asTemplate);
    setSelectedChannels(["instagram", "facebook"]);
    setTagsText("");
    setBudgetDecimal("");
    setUtmSource("social");
    setUtmMedium("organico");
    setUtmCampaign("");
    setUtmContent("");
    setFeedback(null);
    setFormOpen(true);
  }

  function openEditForm(item: MarketingCampaignRecord, instantiateFromTemplate = false) {
    setEditingId(instantiateFromTemplate ? undefined : item.id);
    setBrandId(item.brandId ?? "");
    setName(instantiateFromTemplate ? `${item.name} — Nova execução` : item.name);
    setObjective(item.objective);
    setBriefing(item.briefing);
    setTargetAudience(item.targetAudience);
    setStartDate(instantiateFromTemplate ? "" : (item.startDate ?? ""));
    setEndDate(instantiateFromTemplate ? "" : (item.endDate ?? ""));
    setStatus(instantiateFromTemplate ? "planning" : item.status);
    setIsTemplate(instantiateFromTemplate ? false : item.isTemplate);
    setSelectedChannels(item.channels.length > 0 ? item.channels : ["instagram"]);
    setTagsText(item.tags.join(", "));
    setBudgetDecimal(
      typeof item.budgetCents === "number" ? (item.budgetCents / 100).toFixed(2) : "",
    );
    setUtmSource(item.utmSource ?? "social");
    setUtmMedium(item.utmMedium ?? "organico");
    setUtmCampaign(instantiateFromTemplate ? "" : (item.utmCampaign ?? ""));
    setUtmContent(item.utmContent ?? "");
    setFeedback(null);
    setFormOpen(true);
  }

  function toggleChannel(network: string) {
    setSelectedChannels((prev) =>
      prev.includes(network) ? prev.filter((item) => item !== network) : [...prev, network],
    );
  }

  function handleSave(e: React.FormEvent) {
    e.preventDefault();
    setFeedback(null);

    const normalizedBudget = budgetDecimal.trim().replace(",", ".");
    const parsedBudget = normalizedBudget ? Number.parseFloat(normalizedBudget) : null;
    const budgetCents =
      parsedBudget !== null && Number.isFinite(parsedBudget) && parsedBudget >= 0
        ? Math.round(parsedBudget * 100)
        : null;

    const tags = tagsText
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean);

    startTransition(async () => {
      const res = await saveMarketingCampaignAction({
        id: editingId,
        brandId: brandId || null,
        name,
        objective,
        briefing,
        targetAudience,
        startDate: startDate || null,
        endDate: endDate || null,
        status,
        isTemplate,
        templateName: isTemplate ? name : null,
        channels: selectedChannels,
        tags,
        utmSource: utmSource || null,
        utmMedium: utmMedium || null,
        utmCampaign: utmCampaign || null,
        utmContent: utmContent || null,
        budgetCents,
      });

      if (!res.ok) {
        setFeedback({ type: "err", text: res.error });
        return;
      }

      setFeedback({
        type: "ok",
        text: isTemplate
          ? t("Modelo editorial salvo com sucesso.")
          : t("Campanha salva com sucesso."),
      });
      setFormOpen(false);
      router.refresh();
    });
  }

  async function handleCopyUtm(text: string, id: string) {
    try {
      if (!(await copyText(text))) throw new Error("clipboard_unavailable");
      setCopiedId(id);
      window.setTimeout(() => setCopiedId(null), 2000);
    } catch {
      setFeedback({
        type: "err",
        text: t("Não foi possível copiar automaticamente. Copie o link exibido."),
      });
    }
  }

  return (
    <div className="mx-auto flex max-w-7xl flex-col gap-6">
      <header className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight text-foreground">
            {t("Campanhas e planejamento")}
          </h1>
          <p className="mt-1 max-w-3xl text-sm text-muted-foreground">
            {t(
              "Estruture campanhas editoriais, reaproveite modelos de lançamento, padronize UTMs e acompanhe a atribuição comprovada no CRM.",
            )}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <Button type="button" size="sm" onClick={() => openFreshForm(false)}>
            <Plus size={16} aria-hidden />
            <span>{t("Nova campanha")}</span>
          </Button>
          <Button
            type="button"
            size="sm"
            variant="outline"
            onClick={() => openFreshForm(true)}
          >
            <Sparkle size={16} aria-hidden />
            <span>{t("Novo modelo reutilizável")}</span>
          </Button>
        </div>
      </header>

      {feedback && (
        <div
          role="status"
          className={cn(
            "rounded-lg border px-4 py-3 text-sm",
            feedback.type === "ok"
              ? "border-emerald-500/40 bg-emerald-500/10 text-emerald-800 dark:text-emerald-200"
              : "border-destructive/40 bg-destructive/10 text-destructive",
          )}
        >
          {feedback.text}
        </div>
      )}

      {/* Painel de Atribuição Comprovada no CRM */}
      <section
        aria-label={t("Atribuição comprovada no CRM")}
        className="rounded-xl border bg-card p-5"
      >
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <h2 className="text-base font-semibold text-foreground">
              {t("Painel de atribuição comprovada no CRM")}
            </h2>
            <p className="mt-1 max-w-3xl text-xs text-muted-foreground">
              {t(
                "Contabiliza exclusivamente contatos e negócios que chegaram com parâmetro utm_campaign comprovado igual ao da campanha. Origens deduzidas por horário não entram neste cálculo.",
              )}
            </p>
          </div>
          <Badge variant="outline" className="text-xs">
            {t("Vínculo auditável por utm_campaign")}
          </Badge>
        </div>

        <div className="mt-4 grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
          <div className="rounded-lg border bg-background p-3.5">
            <p className="text-xs text-muted-foreground">{t("Postagens vinculadas")}</p>
            <p className="mt-1.5 text-2xl font-semibold tabular-nums text-foreground">
              {attributionSummary.posts}
            </p>
          </div>
          <div className="rounded-lg border bg-background p-3.5">
            <p className="text-xs text-muted-foreground">
              {t("Contatos com origem comprovada")}
            </p>
            <p className="mt-1.5 text-2xl font-semibold tabular-nums text-foreground">
              {attributionSummary.contacts}
            </p>
          </div>
          <div className="rounded-lg border bg-background p-3.5">
            <p className="text-xs text-muted-foreground">
              {t("Negócios originados no funil")}
            </p>
            <p className="mt-1.5 text-2xl font-semibold tabular-nums text-foreground">
              {attributionSummary.leads}
            </p>
          </div>
          <div className="rounded-lg border bg-background p-3.5">
            <p className="text-xs text-muted-foreground">
              {t("Receita ganha atribuída")}
            </p>
            <p className="mt-1.5 text-2xl font-semibold tabular-nums text-foreground">
              {formatCurrencyFromCents(attributionSummary.revenueCents, "BRL", localeTag)}
            </p>
          </div>
        </div>
      </section>

      {/* Formulário de Criação / Edição de Campanha e Construtor UTM */}
      {formOpen && (
        <form
          onSubmit={handleSave}
          className="space-y-5 rounded-xl border bg-card p-5 shadow-xs"
        >
          <div className="flex flex-wrap items-center justify-between gap-2 border-b pb-3">
            <div>
              <h2 className="text-base font-semibold text-foreground">
                {editingId
                  ? t("Editar campanha ou modelo")
                  : isTemplate
                    ? t("Criar modelo reutilizável de campanha")
                    : t("Nova campanha editorial")}
              </h2>
              <p className="text-xs text-muted-foreground">
                {t("Defina briefing, público, orçamento em moeda e parâmetros de rastreamento UTM.")}
              </p>
            </div>
            <label className="inline-flex items-center gap-2 text-xs font-medium text-foreground">
              <input
                type="checkbox"
                checked={isTemplate}
                onChange={(e) => setIsTemplate(e.target.checked)}
                className="h-4 w-4 rounded-md border"
              />
              <span>{t("Salvar como modelo reutilizável")}</span>
            </label>
          </div>

          <div className="grid grid-cols-1 gap-4 md:grid-cols-3">
            <div className="space-y-1.5 md:col-span-2">
              <Label htmlFor="camp-name">{t("Nome da campanha")}</Label>
              <Input
                id="camp-name"
                required
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder={t("Ex.: Semana do Cliente — Outubro")}
              />
            </div>

            <div className="space-y-1.5">
              <Label htmlFor="camp-brand">{t("Marca / Unidade editorial")}</Label>
              <select
                id="camp-brand"
                value={brandId}
                onChange={(e) => setBrandId(e.target.value)}
                className="h-9 w-full rounded-md border bg-background px-3 text-sm text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-hidden"
              >
                <option value="">{t("Padrão da empresa")}</option>
                {ctx.brands.map((b) => (
                  <option key={b.id} value={b.id}>
                    {b.name}
                  </option>
                ))}
              </select>
            </div>
          </div>

          <div className="grid grid-cols-1 gap-4 md:grid-cols-3">
            <div className="space-y-1.5">
              <Label htmlFor="camp-status">{t("Estágio da campanha")}</Label>
              <select
                id="camp-status"
                value={status}
                onChange={(e) =>
                  setStatus(e.target.value as MarketingCampaignRecord["status"])
                }
                className="h-9 w-full rounded-md border bg-background px-3 text-sm text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-hidden"
              >
                {(Object.keys(CAMPAIGN_STATUS_LABELS) as Array<keyof typeof CAMPAIGN_STATUS_LABELS>).map(
                  (k) => (
                    <option key={k} value={k}>
                      {t(CAMPAIGN_STATUS_LABELS[k])}
                    </option>
                  ),
                )}
              </select>
            </div>

            <div className="space-y-1.5">
              <Label htmlFor="camp-start">{t("Data de início")}</Label>
              <Input
                id="camp-start"
                type="date"
                value={startDate}
                onChange={(e) => setStartDate(e.target.value)}
              />
            </div>

            <div className="space-y-1.5">
              <Label htmlFor="camp-end">{t("Data de encerramento")}</Label>
              <Input
                id="camp-end"
                type="date"
                value={endDate}
                onChange={(e) => setEndDate(e.target.value)}
              />
            </div>
          </div>

          <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
            <div className="space-y-1.5">
              <Label htmlFor="camp-objective">{t("Objetivo central")}</Label>
              <Input
                id="camp-objective"
                value={objective}
                onChange={(e) => setObjective(e.target.value)}
                placeholder={t("Ex.: Captação de leads qualificados para avaliação gratuita")}
              />
            </div>

            <div className="space-y-1.5">
              <Label htmlFor="camp-budget">{t("Orçamento previsto (R$)")}</Label>
              <Input
                id="camp-budget"
                inputMode="decimal"
                value={budgetDecimal}
                onChange={(e) => setBudgetDecimal(e.target.value)}
                placeholder="0,00"
              />
            </div>
          </div>

          <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
            <div className="space-y-1.5">
              <Label htmlFor="camp-briefing">{t("Briefing e diretrizes criativas")}</Label>
              <Textarea
                id="camp-briefing"
                rows={3}
                value={briefing}
                onChange={(e) => setBriefing(e.target.value)}
                placeholder={t(
                  "Descreva promessa principal, provas sociais, ganchos e restrições da campanha...",
                )}
              />
            </div>

            <div className="space-y-1.5">
              <Label htmlFor="camp-audience">{t("Público-alvo e segmentação")}</Label>
              <Textarea
                id="camp-audience"
                rows={3}
                value={targetAudience}
                onChange={(e) => setTargetAudience(e.target.value)}
                placeholder={t("Quem queremos alcançar, dores principais e momento de compra...")}
              />
            </div>
          </div>

          <div className="space-y-2">
            <Label>{t("Redes previstas na campanha")}</Label>
            <div className="flex flex-wrap gap-2">
              {MARKETING_NETWORKS.map((net) => {
                const active = selectedChannels.includes(net);
                return (
                  <button
                    key={net}
                    type="button"
                    onClick={() => toggleChannel(net)}
                    aria-pressed={active}
                    className={cn(
                      "rounded-full border px-3 py-1 text-xs font-medium transition-colors focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-hidden",
                      active
                        ? "border-primary bg-primary text-primary-foreground"
                        : "bg-background text-muted-foreground hover:text-foreground",
                    )}
                  >
                    {getNetworkLabel(net)}
                  </button>
                );
              })}
            </div>
          </div>

          <div className="space-y-1.5">
            <Label htmlFor="camp-tags">{t("Etiquetas editoriais (separadas por vírgula)")}</Label>
            <Input
              id="camp-tags"
              value={tagsText}
              onChange={(e) => setTagsText(e.target.value)}
              placeholder={t("lancamento, institucional, sazonal")}
            />
          </div>

          {/* Construtor de Parâmetros UTM */}
          <div className="space-y-3 rounded-lg border bg-muted/30 p-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <h3 className="text-sm font-semibold text-foreground">
                  {t("Construtor de parâmetros UTM padrão")}
                </h3>
                <p className="text-xs text-muted-foreground">
                  {t(
                    "Usado nas postagens da campanha para conectar cliques do conteúdo aos contatos e negócios no CRM.",
                  )}
                </p>
              </div>
            </div>

            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-5">
              <div className="space-y-1">
                <Label htmlFor="utm-path" className="text-xs">
                  {t("Caminho de destino")}
                </Label>
                <Input
                  id="utm-path"
                  value={landingPathPreview}
                  onChange={(e) => setLandingPathPreview(e.target.value)}
                  placeholder="/contato"
                />
              </div>
              <div className="space-y-1">
                <Label htmlFor="utm-source" className="text-xs">
                  utm_source
                </Label>
                <Input
                  id="utm-source"
                  value={utmSource}
                  onChange={(e) => setUtmSource(e.target.value)}
                  placeholder="instagram"
                />
              </div>
              <div className="space-y-1">
                <Label htmlFor="utm-medium" className="text-xs">
                  utm_medium
                </Label>
                <Input
                  id="utm-medium"
                  value={utmMedium}
                  onChange={(e) => setUtmMedium(e.target.value)}
                  placeholder="social_organico"
                />
              </div>
              <div className="space-y-1">
                <Label htmlFor="utm-campaign" className="text-xs">
                  utm_campaign
                </Label>
                <Input
                  id="utm-campaign"
                  value={utmCampaign}
                  onChange={(e) => setUtmCampaign(e.target.value)}
                  placeholder="semana-cliente"
                />
              </div>
              <div className="space-y-1">
                <Label htmlFor="utm-content" className="text-xs">
                  utm_content
                </Label>
                <Input
                  id="utm-content"
                  value={utmContent}
                  onChange={(e) => setUtmContent(e.target.value)}
                  placeholder="carrossel-principal"
                />
              </div>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-2 rounded-md border bg-background px-3 py-2 text-xs">
              <code className="min-w-0 flex-1 truncate font-mono text-foreground">
                {utmQueryPreview}
              </code>
              <Button
                type="button"
                size="sm"
                variant="outline"
                onClick={() => void handleCopyUtm(utmQueryPreview, "builder")}
                className="h-7 text-xs"
              >
                {copiedId === "builder" ? (
                  <>
                    <Check size={14} aria-hidden />
                    <span>{t("Copiado")}</span>
                  </>
                ) : (
                  <>
                    <Copy size={14} aria-hidden />
                    <span>{t("Copiar sufixo UTM")}</span>
                  </>
                )}
              </Button>
            </div>
          </div>

          <div className="flex flex-wrap items-center justify-end gap-2 border-t pt-3">
            <Button
              type="button"
              variant="outline"
              onClick={() => setFormOpen(false)}
              disabled={isPending}
            >
              {t("Cancelar")}
            </Button>
            <Button type="submit" disabled={isPending}>
              {isPending ? t("Salvando...") : t("Salvar campanha")}
            </Button>
          </div>
        </form>
      )}

      {/* Abas Campanhas Ativas vs Modelos Reutilizáveis */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div
          role="tablist"
          aria-label={t("Tipo de listagem de campanhas")}
          className="inline-flex rounded-lg border bg-muted/40 p-0.5 text-xs font-medium"
        >
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === "campaigns"}
            onClick={() => setActiveTab("campaigns")}
            className={cn(
              "rounded-md px-3 py-1.5 transition-colors focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-hidden",
              activeTab === "campaigns"
                ? "bg-card text-foreground shadow-xs"
                : "text-muted-foreground hover:text-foreground",
            )}
          >
            {t("Campanhas")} ({regularCampaigns.length})
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === "templates"}
            onClick={() => setActiveTab("templates")}
            className={cn(
              "rounded-md px-3 py-1.5 transition-colors focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-hidden",
              activeTab === "templates"
                ? "bg-card text-foreground shadow-xs"
                : "text-muted-foreground hover:text-foreground",
            )}
          >
            {t("Modelos reutilizáveis")} ({templateCampaigns.length})
          </button>
        </div>

        {activeTab === "campaigns" && (
          <div className="flex items-center gap-2">
            <label htmlFor="filtro-status-campanha" className="text-xs text-muted-foreground">
              {t("Estágio:")}
            </label>
            <select
              id="filtro-status-campanha"
              value={statusFilter}
              onChange={(e) => setStatusFilter(e.target.value)}
              className="h-8 rounded-md border bg-background px-2.5 text-xs text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-hidden"
            >
              <option value="all">{t("Todos os estágios")}</option>
              {(Object.keys(CAMPAIGN_STATUS_LABELS) as Array<keyof typeof CAMPAIGN_STATUS_LABELS>).map(
                (k) => (
                  <option key={k} value={k}>
                    {t(CAMPAIGN_STATUS_LABELS[k])}
                  </option>
                ),
              )}
            </select>
          </div>
        )}
      </div>

      {activeTab === "campaigns" ? (
        regularCampaigns.length === 0 ? (
          <section className="rounded-xl border border-dashed bg-card p-8 text-center">
            <Flag size={28} className="mx-auto text-muted-foreground" aria-hidden />
            <h2 className="mt-3 text-base font-semibold text-foreground">
              {t("Nenhuma campanha editorial cadastrada")}
            </h2>
            <p className="mx-auto mt-1 max-w-lg text-sm text-muted-foreground">
              {t(
                "Crie sua primeira campanha para agrupar postagens, padronizar parâmetros UTM e medir contatos e receita originados no CRM.",
              )}
            </p>
            <div className="mt-4 flex justify-center gap-2">
              <Button type="button" size="sm" onClick={() => openFreshForm(false)}>
                <Plus size={16} aria-hidden />
                <span>{t("Criar primeira campanha")}</span>
              </Button>
            </div>
          </section>
        ) : (
          <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
            {regularCampaigns.map((c) => {
              const utmSnippet = c.utmCampaign
                ? `?utm_source=${encodeURIComponent(c.utmSource || "social")}&utm_medium=${encodeURIComponent(c.utmMedium || "organico")}&utm_campaign=${encodeURIComponent(c.utmCampaign)}`
                : "";
              return (
                <article
                  key={c.id}
                  className="flex flex-col justify-between gap-4 rounded-xl border bg-card p-5"
                >
                  <div className="space-y-2.5">
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0">
                        <h3 className="truncate text-base font-semibold text-foreground">
                          {c.name}
                        </h3>
                        <div className="mt-1 flex flex-wrap items-center gap-1.5 text-xs text-muted-foreground">
                          <Badge variant="secondary">
                            {t(CAMPAIGN_STATUS_LABELS[c.status])}
                          </Badge>
                          {c.brandName && <Badge variant="outline">{c.brandName}</Badge>}
                          {(c.startDate || c.endDate) && (
                            <span>
                              {formatMarketingDateOnly(
                                c.startDate,
                                localeTag,
                                ctx.activeOrg.timezone,
                              )}{" "}
                              →{" "}
                              {formatMarketingDateOnly(
                                c.endDate,
                                localeTag,
                                ctx.activeOrg.timezone,
                              )}
                            </span>
                          )}
                        </div>
                      </div>
                      <Button
                        type="button"
                        size="sm"
                        variant="ghost"
                        onClick={() => openEditForm(c, false)}
                        aria-label={t("Editar campanha")}
                      >
                        <PencilSimple size={15} aria-hidden />
                      </Button>
                    </div>

                    {c.objective && (
                      <p className="text-sm text-foreground">{c.objective}</p>
                    )}
                    {c.briefing && (
                      <p className="line-clamp-2 text-xs text-muted-foreground">{c.briefing}</p>
                    )}

                    <div className="flex flex-wrap gap-1.5">
                      {c.channels.map((ch) => (
                        <Badge key={ch} variant="outline" className="text-[11px]">
                          {getNetworkLabel(ch)}
                        </Badge>
                      ))}
                      {c.tags.map((tg) => (
                        <Badge key={tg} variant="secondary" className="text-[11px]">
                          #{tg}
                        </Badge>
                      ))}
                    </div>
                  </div>

                  <div className="space-y-3 border-t pt-3">
                    <div className="grid grid-cols-2 gap-2 text-xs sm:grid-cols-4">
                      <div className="rounded-md bg-muted/40 p-2">
                        <span className="block text-[11px] text-muted-foreground">
                          {t("Postagens")}
                        </span>
                        <strong className="text-sm tabular-nums text-foreground">
                          {c.postsCount}
                        </strong>
                      </div>
                      <div className="rounded-md bg-muted/40 p-2">
                        <span className="block text-[11px] text-muted-foreground">
                          {t("Contatos")}
                        </span>
                        <strong className="text-sm tabular-nums text-foreground">
                          {c.attributedContactsCount}
                        </strong>
                      </div>
                      <div className="rounded-md bg-muted/40 p-2">
                        <span className="block text-[11px] text-muted-foreground">
                          {t("Negócios")}
                        </span>
                        <strong className="text-sm tabular-nums text-foreground">
                          {c.attributedLeadsCount}
                        </strong>
                      </div>
                      <div className="rounded-md bg-muted/40 p-2">
                        <span className="block text-[11px] text-muted-foreground">
                          {t("Orçamento")}
                        </span>
                        <strong className="truncate text-sm tabular-nums text-foreground">
                          {formatCurrencyFromCents(c.budgetCents, c.currency, localeTag)}
                        </strong>
                      </div>
                    </div>

                    <div className="flex flex-wrap items-center justify-between gap-2">
                      {utmSnippet ? (
                        <button
                          type="button"
                          onClick={() => void handleCopyUtm(utmSnippet, c.id)}
                          className="inline-flex max-w-full items-center gap-1.5 rounded-md border bg-background px-2.5 py-1 font-mono text-[11px] text-muted-foreground hover:text-foreground"
                        >
                          <Copy size={12} aria-hidden />
                          <span className="truncate">
                            {copiedId === c.id ? t("UTM copiado!") : `utm_campaign=${c.utmCampaign}`}
                          </span>
                        </button>
                      ) : (
                        <span className="text-xs text-muted-foreground">
                          {t("Sem utm_campaign definido")}
                        </span>
                      )}

                      <Button asChild size="sm" variant="outline" className="h-8 text-xs">
                        <Link href={`/app/marketing/postagens?campanha=${c.id}&modo=nova`}>
                          <Plus size={14} aria-hidden />
                          <span>{t("Criar postagem nesta campanha")}</span>
                        </Link>
                      </Button>
                    </div>
                  </div>
                </article>
              );
            })}
          </div>
        )
      ) : templateCampaigns.length === 0 ? (
        <section className="rounded-xl border border-dashed bg-card p-8 text-center">
          <Sparkle size={28} className="mx-auto text-muted-foreground" aria-hidden />
          <h2 className="mt-3 text-base font-semibold text-foreground">
            {t("Nenhum modelo reutilizável salvo ainda")}
          </h2>
          <p className="mx-auto mt-1 max-w-lg text-sm text-muted-foreground">
            {t(
              "Salve estruturas recorrentes (lançamento mensal, campanha sazonal, webinar) como modelos para iniciar novas campanhas em segundos.",
            )}
          </p>
          <div className="mt-4">
            <Button type="button" size="sm" onClick={() => openFreshForm(true)}>
              <Plus size={16} aria-hidden />
              <span>{t("Criar modelo reutilizável")}</span>
            </Button>
          </div>
        </section>
      ) : (
        <div className="grid grid-cols-1 gap-4 md:grid-cols-2 lg:grid-cols-3">
          {templateCampaigns.map((tpl) => (
            <article
              key={tpl.id}
              className="flex flex-col justify-between gap-4 rounded-xl border bg-card p-5"
            >
              <div className="space-y-2">
                <div className="flex items-center justify-between gap-2">
                  <Badge variant="secondary">{t("Modelo reutilizável")}</Badge>
                  <Button
                    type="button"
                    size="sm"
                    variant="ghost"
                    onClick={() => openEditForm(tpl, false)}
                    aria-label={t("Editar modelo")}
                  >
                    <PencilSimple size={15} aria-hidden />
                  </Button>
                </div>
                <h3 className="text-base font-semibold text-foreground">{tpl.name}</h3>
                {tpl.objective && (
                  <p className="text-xs text-foreground">{tpl.objective}</p>
                )}
                {tpl.briefing && (
                  <p className="line-clamp-3 text-xs text-muted-foreground">{tpl.briefing}</p>
                )}
              </div>

              <Button
                type="button"
                size="sm"
                onClick={() => openEditForm(tpl, true)}
                className="w-full"
              >
                {t("Usar este modelo em nova campanha")}
              </Button>
            </article>
          ))}
        </div>
      )}
    </div>
  );
}
