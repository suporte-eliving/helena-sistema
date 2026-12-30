"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useMemo, useRef, useState } from "react";

import { saveMarketingBrandAction } from "@/app/app/marketing/actions";
import type {
  MarketingBrandWorkspaceData,
  MarketingWorkspaceContext,
} from "@/app/app/marketing/_lib/types";
import {
  formatBytesHuman,
  formatMarketingDateOnly,
  formatMarketingDateTime,
} from "@/components/marketing/date-format";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import { useTagDeIdioma } from "@/hooks/i18n/useLocaleDeData";
import { useT } from "@/hooks/i18n/useT";
import type { MarketingBrandRecord } from "@/lib/channels/marketing/contracts";
import { formatCents, formatCentsUSD } from "@/lib/money";
import {
  ArrowRight,
  Brain,
  ChartBar,
  Check,
  CheckCircle,
  CircleNotch,
  FileText,
  Gauge,
  Gear,
  ImageSquare,
  Info,
  LinkIcon,
  Megaphone,
  Palette,
  PencilSimple,
  PlugsConnected,
  Plus,
  Receipt,
  ShieldCheck,
  Sparkle,
  Tag,
  Users,
  WarningOctagon,
  X,
} from "@/lib/ui/icons";
import { cn } from "@/lib/utils";

const HEX_COLOR_REGEX = /^#[0-9a-fA-F]{6}$/;

function normalizeHexOrNull(raw: string): string | null {
  const clean = raw.trim();
  if (!clean) return null;
  const prefixed = clean.startsWith("#") ? clean : `#${clean}`;
  return HEX_COLOR_REGEX.test(prefixed) ? prefixed.toUpperCase() : null;
}

function addUniqueItem(list: string[], rawValue: string, maxLen: number): string[] {
  const clean = rawValue.trim().slice(0, maxLen);
  if (!clean) return list;
  if (list.some((item) => item.toLowerCase() === clean.toLowerCase())) return list;
  return [...list, clean];
}

export function MarketingBrandWorkspaceView({
  ctx,
  data,
}: {
  ctx: MarketingWorkspaceContext;
  data: MarketingBrandWorkspaceData;
}) {
  const t = useT();
  const router = useRouter();
  const localeTag = useTagDeIdioma();
  const tz = ctx.activeOrg.timezone;

  const [brandsOverride, setBrandsOverride] = useState<{
    base: MarketingBrandRecord[];
    list: MarketingBrandRecord[];
  } | null>(null);
  const brands =
    brandsOverride && brandsOverride.base === data.brands ? brandsOverride.list : data.brands;
  const [showBrandEditor, setShowBrandEditor] = useState<boolean>(data.brands.length === 0);
  const [editingBrandId, setEditingBrandId] = useState<string | null>(null);
  const saving = useRef(false);
  const [expectedUpdatedAt, setExpectedUpdatedAt] = useState<string>();

  // Campos do editor de Marca / Unidade Editorial
  const [name, setName] = useState<string>("");
  const [description, setDescription] = useState<string>("");
  const [primaryColor, setPrimaryColor] = useState<string>("#1E293B");
  const [usePrimaryColor, setUsePrimaryColor] = useState<boolean>(false);
  const [accentColor, setAccentColor] = useState<string>("#2563EB");
  const [useAccentColor, setUseAccentColor] = useState<boolean>(false);
  const [toneOfVoice, setToneOfVoice] = useState<string>("");

  const [editorialPillars, setEditorialPillars] = useState<string[]>([]);
  const [pillarDraft, setPillarDraft] = useState<string>("");

  const [defaultCtas, setDefaultCtas] = useState<string[]>([]);
  const [ctaDraft, setCtaDraft] = useState<string>("");

  const [utmSource, setUtmSource] = useState<string>("");
  const [utmMedium, setUtmMedium] = useState<string>("social");
  const [utmCampaignPrefix, setUtmCampaignPrefix] = useState<string>("");

  const [forbiddenTerms, setForbiddenTerms] = useState<string[]>([]);
  const [forbiddenDraft, setForbiddenDraft] = useState<string>("");

  const [requireApproval, setRequireApproval] = useState<boolean>(true);
  const [approvalRoles, setApprovalRoles] = useState<Array<"manager" | "admin">>([
    "manager",
    "admin",
  ]);
  const [isDefault, setIsDefault] = useState<boolean>(data.brands.length === 0);

  const [savingBrand, setSavingBrand] = useState<boolean>(false);
  const [feedback, setFeedback] = useState<{ kind: "success" | "error"; message: string } | null>(
    null,
  );

  const utmPreviewUrl = useMemo(() => {
    const params = new URLSearchParams();
    if (utmSource.trim()) params.set("utm_source", utmSource.trim());
    if (utmMedium.trim()) params.set("utm_medium", utmMedium.trim());
    const prefix = utmCampaignPrefix.trim();
    params.set("utm_campaign", prefix ? `${prefix}lancamento` : "lancamento");
    const qs = params.toString();
    return `https://example.com/oferta?${qs}`;
  }, [utmSource, utmMedium, utmCampaignPrefix]);

  const aiBudgetRatio = useMemo(() => {
    const limit = data.costs.aiUsage.budgetLimitUsdCents;
    if (limit === null || limit <= 0) return null;
    return Math.min(100, Math.round((data.costs.aiUsage.costUsdCents / limit) * 100));
  }, [data.costs.aiUsage.budgetLimitUsdCents, data.costs.aiUsage.costUsdCents]);

  function openNewBrandForm(prefillFromDossier?: boolean) {
    setEditingBrandId(null);
    setExpectedUpdatedAt(undefined);
    setName(
      prefillFromDossier && brands.length === 0 ? ctx.activeOrg.displayName : "",
    );
    setDescription(
      prefillFromDossier && data.dossier.brandSummary ? data.dossier.brandSummary.slice(0, 600) : "",
    );
    setPrimaryColor("#1E293B");
    setUsePrimaryColor(false);
    setAccentColor("#2563EB");
    setUseAccentColor(false);
    setToneOfVoice(
      prefillFromDossier && data.dossier.toneOfVoice ? data.dossier.toneOfVoice : "",
    );
    setEditorialPillars(
      prefillFromDossier && data.dossier.editorialPillars.length > 0
        ? data.dossier.editorialPillars.slice(0, 15)
        : [],
    );
    setPillarDraft("");
    setDefaultCtas([]);
    setCtaDraft("");
    setUtmSource("");
    setUtmMedium("social");
    setUtmCampaignPrefix("");
    setForbiddenTerms([]);
    setForbiddenDraft("");
    setRequireApproval(true);
    setApprovalRoles(["manager", "admin"]);
    setIsDefault(brands.length === 0);
    setShowBrandEditor(true);
    setFeedback(null);
  }

  function openEditBrandForm(brand: MarketingBrandRecord) {
    setEditingBrandId(brand.id);
    setExpectedUpdatedAt(brand.updated_at);
    setName(brand.name);
    setDescription(brand.description ?? "");
    if (brand.primary_color && HEX_COLOR_REGEX.test(brand.primary_color)) {
      setPrimaryColor(brand.primary_color);
      setUsePrimaryColor(true);
    } else {
      setPrimaryColor("#1E293B");
      setUsePrimaryColor(false);
    }
    if (brand.accent_color && HEX_COLOR_REGEX.test(brand.accent_color)) {
      setAccentColor(brand.accent_color);
      setUseAccentColor(true);
    } else {
      setAccentColor("#2563EB");
      setUseAccentColor(false);
    }
    setToneOfVoice(brand.tone_of_voice ?? "");
    setEditorialPillars([...brand.editorial_pillars]);
    setPillarDraft("");
    setDefaultCtas([...brand.default_ctas]);
    setCtaDraft("");
    setUtmSource(brand.utm_defaults?.utm_source ?? "");
    setUtmMedium(brand.utm_defaults?.utm_medium ?? "");
    setUtmCampaignPrefix(brand.utm_defaults?.utm_campaign_prefix ?? "");
    setForbiddenTerms([...brand.forbidden_terms]);
    setForbiddenDraft("");
    setRequireApproval(brand.require_approval);
    const validRoles = brand.approval_roles.filter(
      (r): r is "manager" | "admin" => r === "manager" || r === "admin",
    );
    setApprovalRoles(validRoles.length > 0 ? validRoles : ["manager", "admin"]);
    setIsDefault(brand.is_default);
    setShowBrandEditor(true);
    setFeedback(null);
  }

  function applyDossierIntoCurrentForm() {
    if (!data.dossier.hasDossier) return;
    if (!showBrandEditor) {
      openNewBrandForm(true);
      return;
    }
    if (data.dossier.toneOfVoice && !toneOfVoice.trim()) {
      setToneOfVoice(data.dossier.toneOfVoice);
    }
    if (data.dossier.brandSummary && !description.trim()) {
      setDescription(data.dossier.brandSummary.slice(0, 600));
    }
    if (data.dossier.editorialPillars.length > 0) {
      setEditorialPillars((prev) => {
        let next = [...prev];
        for (const p of data.dossier.editorialPillars) {
          next = addUniqueItem(next, p, 80);
        }
        return next.slice(0, 15);
      });
    }
    setFeedback({
      kind: "success",
      message: t("Tom de voz e pilares do Dossiê do Estúdio importados para o formulário."),
    });
  }

  function toggleApprovalRole(role: "manager" | "admin") {
    setApprovalRoles((prev) => {
      if (prev.includes(role)) {
        if (prev.length === 1) return prev;
        return prev.filter((r) => r !== role);
      }
      return [...prev, role];
    });
  }

  async function handleSaveBrand(e: React.FormEvent) {
    e.preventDefault();
    if (saving.current) return;
    const cleanName = name.trim();
    if (cleanName.length < 2) {
      setFeedback({
        kind: "error",
        message: t("Informe um nome com pelo menos 2 caracteres para a marca ou unidade."),
      });
      return;
    }

    const resolvedPrimary = usePrimaryColor ? normalizeHexOrNull(primaryColor) : null;
    if (usePrimaryColor && !resolvedPrimary) {
      setFeedback({
        kind: "error",
        message: t("A cor primária precisa estar no formato hexadecimal #RRGGBB."),
      });
      return;
    }

    const resolvedAccent = useAccentColor ? normalizeHexOrNull(accentColor) : null;
    if (useAccentColor && !resolvedAccent) {
      setFeedback({
        kind: "error",
        message: t("A cor de destaque precisa estar no formato hexadecimal #RRGGBB."),
      });
      return;
    }

    // Inclui qualquer texto pendente digitado nos campos de adição rápida antes de salvar
    const finalPillars = pillarDraft.trim()
      ? addUniqueItem(editorialPillars, pillarDraft, 80).slice(0, 15)
      : editorialPillars.slice(0, 15);
    const finalCtas = ctaDraft.trim()
      ? addUniqueItem(defaultCtas, ctaDraft, 160).slice(0, 15)
      : defaultCtas.slice(0, 15);
    const finalForbidden = forbiddenDraft.trim()
      ? addUniqueItem(forbiddenTerms, forbiddenDraft, 80).slice(0, 40)
      : forbiddenTerms.slice(0, 40);

    saving.current = true;
    setSavingBrand(true);
    setFeedback(null);
    try {
      const actionRes = await saveMarketingBrandAction({
        id: editingBrandId ?? undefined,
        organizationId: ctx.activeOrg.id,
        expectedUpdatedAt,
        approvalRoles,
        primaryColor: resolvedPrimary,
        accentColor: resolvedAccent,
        name: cleanName,
        description: description.trim(),
        toneOfVoice: toneOfVoice.trim(),
        editorialPillars: finalPillars,
        defaultCtas: finalCtas,
        utmSource: utmSource.trim() || undefined,
        utmMedium: utmMedium.trim() || undefined,
        utmCampaignPrefix: utmCampaignPrefix.trim() || undefined,
        forbiddenTerms: finalForbidden,
        requireApproval,
        isDefault,
      });

      if (!actionRes.ok) {
        setFeedback({ kind: "error", message: t(actionRes.error) });
        return;
      }

      // Recarrega a lista atualizada da empresa ativa
      try {
        const listRes = await fetch("/api/v1/marketing/brands");
        if (listRes.ok) {
          const listJson = (await listRes.json()) as { data?: MarketingBrandRecord[] };
          if (Array.isArray(listJson.data)) {
            setBrandsOverride({ base: data.brands, list: listJson.data });
          }
        }
      } catch {
        // Mantém atualização via router.refresh()
      }

      setPillarDraft("");
      setCtaDraft("");
      setForbiddenDraft("");
      setShowBrandEditor(false);
      setEditingBrandId(null);
      router.refresh();
      setFeedback({
        kind: "success",
        message: `${t("Marca / unidade editorial salva com sucesso:")} ${cleanName}.`,
      });
    } catch {
      setFeedback({ kind: "error", message: t("Gravação não confirmada. Confira a lista de marcas antes de repetir.") });
    } finally {
      saving.current = false;
      setSavingBrand(false);
    }
  }

  return (
    <div className="mx-auto flex w-full max-w-7xl min-w-0 flex-col gap-6">
      {/* Cabeçalho */}
      <header className="flex flex-wrap items-start justify-between gap-4">
        <div className="min-w-0">
          <h1 className="text-2xl font-semibold tracking-tight text-foreground">
            {t("Marca, dossiê editorial e transparência de custos")}
          </h1>
          <p className="mt-1 max-w-3xl text-sm text-muted-foreground">
            {t(
              "Gerencie marcas ou unidades editoriais da empresa ativa, consulte o Dossiê do Estúdio e acompanhe separadamente os custos de IA, conectores sociais, armazenamento e anúncios pagos.",
            )}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <Button type="button" size="sm" onClick={() => openNewBrandForm(false)}>
            <Plus size={16} aria-hidden />
            <span>{t("Nova marca / unidade")}</span>
          </Button>
          {ctx.estudioEnabled && (
            <Button asChild size="sm" variant="outline">
              <Link href="/app/estudio">
                <Sparkle size={16} aria-hidden />
                <span>{t("Abrir Estúdio")}</span>
              </Link>
            </Button>
          )}
        </div>
      </header>

      {/* Aviso de feedback */}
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

      {/* BLOCO 1: Gestão de Marcas / Unidades Editoriais da Empresa Ativa */}
      <section
        aria-label={t("Marcas e unidades editoriais da empresa ativa")}
        className="space-y-4 rounded-xl border bg-card p-5"
      >
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="min-w-0">
            <div className="flex items-center gap-2">
              <Palette size={18} className="text-primary" aria-hidden />
              <h2 className="text-base font-semibold text-foreground">
                {t("Marcas e unidades editoriais")}
              </h2>
              <Badge variant="outline" className="text-[11px]">
                {ctx.activeOrg.displayName}
              </Badge>
            </div>
            <p className="mt-1 text-xs text-muted-foreground">
              {t(
                "Cada marca define identidade cromática, tom de voz, pilares de conteúdo, CTAs, UTMs padrão, termos proibidos e exigência de aprovação antes da publicação.",
              )}
            </p>
          </div>
          {!showBrandEditor && (
            <Button
              type="button"
              size="sm"
              variant="outline"
              onClick={() => openNewBrandForm(false)}
            >
              <Plus size={14} aria-hidden />
              <span>{t("Adicionar marca")}</span>
            </Button>
          )}
        </div>

        {/* Editor completo de Marca / Unidade */}
        {showBrandEditor && (
          <form
            onSubmit={handleSaveBrand}
            className="rounded-xl border border-primary/30 bg-background p-4 shadow-xs sm:p-5"
          >
            <div className="flex flex-wrap items-center justify-between gap-2 border-b pb-3">
              <h3 className="text-sm font-semibold text-foreground">
                {editingBrandId
                  ? t("Editar marca / unidade editorial")
                  : t("Cadastrar nova marca / unidade editorial")}
              </h3>
              <div className="flex flex-wrap items-center gap-2">
                {data.dossier.hasDossier && (
                  <Button
                    type="button"
                    size="sm"
                    variant="secondary"
                    onClick={applyDossierIntoCurrentForm}
                  >
                    <Sparkle size={14} aria-hidden />
                    <span>{t("Preencher com Dossiê do Estúdio")}</span>
                  </Button>
                )}
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  onClick={() => {
                    setShowBrandEditor(false);
                    setEditingBrandId(null);
                  }}
                >
                  <X size={15} aria-hidden />
                  <span>{t("Cancelar")}</span>
                </Button>
              </div>
            </div>

            <div className="mt-4 grid grid-cols-1 gap-4 md:grid-cols-2">
              <div className="space-y-1.5">
                <Label htmlFor="brand-name">{t("Nome da marca ou unidade")}</Label>
                <Input
                  id="brand-name"
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  placeholder={t("Ex.: Unidade Matriz, Linha Corporativa, Filial Centro...")}
                  maxLength={90}
                  required
                />
              </div>

              <div className="space-y-1.5">
                <Label htmlFor="brand-desc">{t("Descrição editorial curta")}</Label>
                <Input
                  id="brand-desc"
                  value={description}
                  onChange={(e) => setDescription(e.target.value)}
                  placeholder={t("Posicionamento resumido e público atendido por esta unidade")}
                  maxLength={600}
                />
              </div>

              {/* Cores da Marca */}
              <div className="rounded-lg border bg-card p-3">
                <div className="flex items-center justify-between gap-2">
                  <Label htmlFor="brand-primary-hex" className="text-xs font-medium">
                    {t("Cor primária da marca")}
                  </Label>
                  <label className="flex cursor-pointer items-center gap-1.5 text-xs text-muted-foreground">
                    <Switch
                      checked={usePrimaryColor}
                      onCheckedChange={(c) => setUsePrimaryColor(Boolean(c))}
                    />
                    <span>{usePrimaryColor ? t("Definida") : t("Não fixar")}</span>
                  </label>
                </div>
                {usePrimaryColor && (
                  <div className="mt-2.5 flex items-center gap-2">
                    <input
                      type="color"
                      aria-label={t("Seletor de cor primária")}
                      value={HEX_COLOR_REGEX.test(primaryColor) ? primaryColor : "#1E293B"}
                      onChange={(e) => setPrimaryColor(e.target.value.toUpperCase())}
                      className="h-9 w-12 cursor-pointer rounded-md border bg-background p-0.5"
                    />
                    <Input
                      id="brand-primary-hex"
                      value={primaryColor}
                      onChange={(e) => setPrimaryColor(e.target.value)}
                      placeholder="#1E293B"
                      maxLength={7}
                      className="font-mono text-xs uppercase"
                    />
                  </div>
                )}
              </div>

              <div className="rounded-lg border bg-card p-3">
                <div className="flex items-center justify-between gap-2">
                  <Label htmlFor="brand-accent-hex" className="text-xs font-medium">
                    {t("Cor de destaque (acento)")}
                  </Label>
                  <label className="flex cursor-pointer items-center gap-1.5 text-xs text-muted-foreground">
                    <Switch
                      checked={useAccentColor}
                      onCheckedChange={(c) => setUseAccentColor(Boolean(c))}
                    />
                    <span>{useAccentColor ? t("Definida") : t("Não fixar")}</span>
                  </label>
                </div>
                {useAccentColor && (
                  <div className="mt-2.5 flex items-center gap-2">
                    <input
                      type="color"
                      aria-label={t("Seletor de cor de destaque")}
                      value={HEX_COLOR_REGEX.test(accentColor) ? accentColor : "#2563EB"}
                      onChange={(e) => setAccentColor(e.target.value.toUpperCase())}
                      className="h-9 w-12 cursor-pointer rounded-md border bg-background p-0.5"
                    />
                    <Input
                      id="brand-accent-hex"
                      value={accentColor}
                      onChange={(e) => setAccentColor(e.target.value)}
                      placeholder="#2563EB"
                      maxLength={7}
                      className="font-mono text-xs uppercase"
                    />
                  </div>
                )}
              </div>

              {/* Tom de Voz */}
              <div className="space-y-1.5 md:col-span-2">
                <Label htmlFor="brand-tone">{t("Tom de voz e diretrizes de escrita")}</Label>
                <Textarea
                  id="brand-tone"
                  rows={3}
                  value={toneOfVoice}
                  onChange={(e) => setToneOfVoice(e.target.value)}
                  placeholder={t(
                    "Ex.: Direto, consultivo e acolhedor; evitar jargões excessivos; priorizar clareza e prova concreta.",
                  )}
                  maxLength={2000}
                />
              </div>

              {/* Pilares Editoriais */}
              <div className="space-y-2">
                <Label htmlFor="brand-pillar-input">{t("Pilares editoriais")}</Label>
                <div className="flex items-center gap-2">
                  <Input
                    id="brand-pillar-input"
                    value={pillarDraft}
                    onChange={(e) => setPillarDraft(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === "Enter") {
                        e.preventDefault();
                        if (!pillarDraft.trim()) return;
                        setEditorialPillars((prev) =>
                          addUniqueItem(prev, pillarDraft, 80).slice(0, 15),
                        );
                        setPillarDraft("");
                      }
                    }}
                    placeholder={t("Ex.: Bastidores, Educação do cliente, Casos reais...")}
                    maxLength={80}
                  />
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    onClick={() => {
                      if (!pillarDraft.trim()) return;
                      setEditorialPillars((prev) =>
                        addUniqueItem(prev, pillarDraft, 80).slice(0, 15),
                      );
                      setPillarDraft("");
                    }}
                  >
                    {t("Adicionar")}
                  </Button>
                </div>
                {editorialPillars.length > 0 && (
                  <div className="flex flex-wrap gap-1.5">
                    {editorialPillars.map((pillar) => (
                      <Badge key={pillar} variant="secondary" className="gap-1 pr-1 text-xs">
                        <span>{pillar}</span>
                        <button
                          type="button"
                          onClick={() =>
                            setEditorialPillars((prev) => prev.filter((p) => p !== pillar))
                          }
                          aria-label={t("Remover pilar")}
                          className="rounded-md p-0.5 hover:bg-black/10 focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-hidden"
                        >
                          <X size={12} aria-hidden />
                        </button>
                      </Badge>
                    ))}
                  </div>
                )}
              </div>

              {/* CTAs Padrão */}
              <div className="space-y-2">
                <Label htmlFor="brand-cta-input">{t("CTAs (chamadas para ação) padrão")}</Label>
                <div className="flex items-center gap-2">
                  <Input
                    id="brand-cta-input"
                    value={ctaDraft}
                    onChange={(e) => setCtaDraft(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === "Enter") {
                        e.preventDefault();
                        if (!ctaDraft.trim()) return;
                        setDefaultCtas((prev) => addUniqueItem(prev, ctaDraft, 160).slice(0, 15));
                        setCtaDraft("");
                      }
                    }}
                    placeholder={t("Ex.: Fale com nossa equipe pelo link da bio")}
                    maxLength={160}
                  />
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    onClick={() => {
                      if (!ctaDraft.trim()) return;
                      setDefaultCtas((prev) => addUniqueItem(prev, ctaDraft, 160).slice(0, 15));
                      setCtaDraft("");
                    }}
                  >
                    {t("Adicionar")}
                  </Button>
                </div>
                {defaultCtas.length > 0 && (
                  <div className="flex flex-wrap gap-1.5">
                    {defaultCtas.map((cta) => (
                      <Badge key={cta} variant="outline" className="gap-1 pr-1 text-xs">
                        <span>{cta}</span>
                        <button
                          type="button"
                          onClick={() => setDefaultCtas((prev) => prev.filter((c) => c !== cta))}
                          aria-label={t("Remover CTA")}
                          className="rounded-md p-0.5 hover:bg-black/10 focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-hidden"
                        >
                          <X size={12} aria-hidden />
                        </button>
                      </Badge>
                    ))}
                  </div>
                )}
              </div>

              {/* UTMs Padrão */}
              <div className="space-y-2.5 rounded-lg border bg-card p-3.5 md:col-span-2">
                <div className="flex items-center gap-2">
                  <LinkIcon size={15} className="text-primary" aria-hidden />
                  <span className="text-xs font-semibold text-foreground">
                    {t("UTMs padrão de rastreabilidade comercial")}
                  </span>
                </div>
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                  <div className="space-y-1">
                    <Label htmlFor="utm-source" className="text-xs">
                      utm_source
                    </Label>
                    <Input
                      id="utm-source"
                      value={utmSource}
                      onChange={(e) => setUtmSource(e.target.value)}
                      placeholder={t("Ex.: redes_sociais")}
                      maxLength={80}
                      className="font-mono text-xs"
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
                      placeholder={t("Ex.: organico")}
                      maxLength={80}
                      className="font-mono text-xs"
                    />
                  </div>
                  <div className="space-y-1">
                    <Label htmlFor="utm-prefix" className="text-xs">
                      {t("Prefixo de utm_campaign")}
                    </Label>
                    <Input
                      id="utm-prefix"
                      value={utmCampaignPrefix}
                      onChange={(e) => setUtmCampaignPrefix(e.target.value)}
                      placeholder={t("Ex.: mkt_2026_")}
                      maxLength={80}
                      className="font-mono text-xs"
                    />
                  </div>
                </div>
                <p className="break-all font-mono text-[11px] text-muted-foreground">
                  {t("Prévia de link rastreável:")} {utmPreviewUrl}
                </p>
              </div>

              {/* Termos Proibidos */}
              <div className="space-y-2 md:col-span-2">
                <Label htmlFor="brand-forbidden-input">
                  {t("Termos proibidos (bloqueados na revisão antes de publicar)")}
                </Label>
                <div className="flex items-center gap-2">
                  <Input
                    id="brand-forbidden-input"
                    value={forbiddenDraft}
                    onChange={(e) => setForbiddenDraft(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === "Enter") {
                        e.preventDefault();
                        if (!forbiddenDraft.trim()) return;
                        setForbiddenTerms((prev) =>
                          addUniqueItem(prev, forbiddenDraft, 80).slice(0, 40),
                        );
                        setForbiddenDraft("");
                      }
                    }}
                    placeholder={t("Ex.: garantido 100%, sem risco, promoção relâmpago...")}
                    maxLength={80}
                  />
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    onClick={() => {
                      if (!forbiddenDraft.trim()) return;
                      setForbiddenTerms((prev) =>
                        addUniqueItem(prev, forbiddenDraft, 80).slice(0, 40),
                      );
                      setForbiddenDraft("");
                    }}
                  >
                    {t("Bloquear termo")}
                  </Button>
                </div>
                {forbiddenTerms.length > 0 && (
                  <div className="flex flex-wrap gap-1.5">
                    {forbiddenTerms.map((term) => (
                      <Badge
                        key={term}
                        variant="outline"
                        className="gap-1 border-destructive/40 bg-destructive/5 pr-1 text-xs text-destructive"
                      >
                        <span>{term}</span>
                        <button
                          type="button"
                          onClick={() =>
                            setForbiddenTerms((prev) => prev.filter((item) => item !== term))
                          }
                          aria-label={t("Remover termo proibido")}
                          className="rounded-md p-0.5 hover:bg-destructive/15 focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-hidden"
                        >
                          <X size={12} aria-hidden />
                        </button>
                      </Badge>
                    ))}
                  </div>
                )}
              </div>

              {/* Governança: Aprovação Obrigatória e Marca Padrão */}
              <div className="flex flex-col gap-3 rounded-lg border bg-card p-3.5">
                <label className="flex cursor-pointer items-start gap-2.5 text-xs">
                  <Switch
                    checked={requireApproval}
                    onCheckedChange={(c) => setRequireApproval(Boolean(c))}
                  />
                  <div>
                    <p className="font-semibold text-foreground">
                      {t("Exigir aprovação antes de publicar")}
                    </p>
                    <p className="mt-0.5 text-muted-foreground">
                      {t(
                        "Impede agendamento ou disparo imediato sem revisão aprovada na versão exata da postagem.",
                      )}
                    </p>
                  </div>
                </label>

                {requireApproval && (
                  <div className="flex flex-wrap items-center gap-3 border-t pt-2.5 text-xs">
                    <span className="text-muted-foreground">{t("Quem pode aprovar:")}</span>
                    <label className="flex cursor-pointer items-center gap-1.5">
                      <input
                        type="checkbox"
                        checked={approvalRoles.includes("manager")}
                        onChange={() => toggleApprovalRole("manager")}
                        className="h-3.5 w-3.5 rounded-md border-input accent-primary"
                      />
                      <span>{t("Gestores (manager)")}</span>
                    </label>
                    <label className="flex cursor-pointer items-center gap-1.5">
                      <input
                        type="checkbox"
                        checked={approvalRoles.includes("admin")}
                        onChange={() => toggleApprovalRole("admin")}
                        className="h-3.5 w-3.5 rounded-md border-input accent-primary"
                      />
                      <span>{t("Administradores (admin)")}</span>
                    </label>
                  </div>
                )}
              </div>

              <div className="flex items-center rounded-lg border bg-card p-3.5">
                <label className="flex cursor-pointer items-start gap-2.5 text-xs">
                  <Switch
                    checked={isDefault}
                    onCheckedChange={(c) => setIsDefault(Boolean(c))}
                  />
                  <div>
                    <p className="font-semibold text-foreground">
                      {t("Definir como marca padrão da empresa")}
                    </p>
                    <p className="mt-0.5 text-muted-foreground">
                      {t(
                        "Pré-seleciona esta unidade automaticamente em novas postagens, campanhas e filtros editoriais.",
                      )}
                    </p>
                  </div>
                </label>
              </div>
            </div>

            <div className="mt-4 flex justify-end border-t pt-4">
              <Button type="submit" size="sm" disabled={savingBrand}>
                {savingBrand ? (
                  <CircleNotch size={15} className="animate-spin" aria-hidden />
                ) : (
                  <Check size={15} aria-hidden />
                )}
                <span>
                  {editingBrandId ? t("Salvar alterações da marca") : t("Criar marca editorial")}
                </span>
              </Button>
            </div>
          </form>
        )}

        {/* Listagem das marcas da empresa ativa */}
        {brands.length === 0 ? (
          <div className="rounded-lg border border-dashed p-6 text-center">
            <p className="text-sm font-medium text-foreground">
              {t("Nenhuma marca ou unidade editorial cadastrada nesta empresa")}
            </p>
            <p className="mt-1 text-xs text-muted-foreground">
              {t(
                "Crie a primeira marca acima para padronizar tom de voz, pilares, UTMs e regras de aprovação.",
              )}
            </p>
          </div>
        ) : (
          <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
            {brands.map((brand) => (
              <article
                key={brand.id}
                className="flex flex-col justify-between gap-3 rounded-xl border bg-background p-4"
              >
                <div className="space-y-3">
                  <div className="flex flex-wrap items-start justify-between gap-2">
                    <div className="min-w-0">
                      <div className="flex flex-wrap items-center gap-2">
                        {(brand.primary_color || brand.accent_color) && (
                          <span className="inline-flex items-center gap-1" aria-hidden>
                            {brand.primary_color && (
                              <span
                                className="h-3.5 w-3.5 rounded-full border"
                                style={{ backgroundColor: brand.primary_color }}
                                title={brand.primary_color}
                              />
                            )}
                            {brand.accent_color && (
                              <span
                                className="h-3.5 w-3.5 rounded-full border"
                                style={{ backgroundColor: brand.accent_color }}
                                title={brand.accent_color}
                              />
                            )}
                          </span>
                        )}
                        <h3 className="text-base font-semibold text-foreground">{brand.name}</h3>
                        {brand.is_default && (
                          <Badge variant="default" className="text-[10px]">
                            {t("Padrão")}
                          </Badge>
                        )}
                        <Badge
                          variant={brand.require_approval ? "secondary" : "outline"}
                          className="text-[10px]"
                        >
                          <ShieldCheck size={12} className="mr-1" aria-hidden />
                          {brand.require_approval
                            ? t("Exige aprovação")
                            : t("Publicação direta liberada")}
                        </Badge>
                      </div>
                      {brand.description && (
                        <p className="mt-1 text-xs text-muted-foreground">{brand.description}</p>
                      )}
                    </div>

                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      onClick={() => openEditBrandForm(brand)}
                    >
                      <PencilSimple size={14} aria-hidden />
                      <span>{t("Editar")}</span>
                    </Button>
                  </div>

                  {brand.tone_of_voice && (
                    <div className="rounded-lg border bg-card px-3 py-2 text-xs">
                      <span className="font-semibold text-foreground">{t("Tom de voz:")} </span>
                      <span className="text-muted-foreground">{brand.tone_of_voice}</span>
                    </div>
                  )}

                  {brand.editorial_pillars.length > 0 && (
                    <div className="flex flex-wrap items-center gap-1.5 text-xs">
                      <span className="text-[11px] font-medium text-muted-foreground">
                        {t("Pilares:")}
                      </span>
                      {brand.editorial_pillars.map((p) => (
                        <Badge key={p} variant="secondary" className="text-[10px]">
                          {p}
                        </Badge>
                      ))}
                    </div>
                  )}

                  {brand.default_ctas.length > 0 && (
                    <div className="flex flex-wrap items-center gap-1.5 text-xs">
                      <span className="text-[11px] font-medium text-muted-foreground">
                        {t("CTAs:")}
                      </span>
                      {brand.default_ctas.map((cta) => (
                        <Badge key={cta} variant="outline" className="text-[10px]">
                          {cta}
                        </Badge>
                      ))}
                    </div>
                  )}

                  {(brand.utm_defaults?.utm_source ||
                    brand.utm_defaults?.utm_medium ||
                    brand.utm_defaults?.utm_campaign_prefix) && (
                    <div className="flex flex-wrap items-center gap-1.5 font-mono text-[11px] text-muted-foreground">
                      <Tag size={13} aria-hidden />
                      <span>
                        UTM:{" "}
                        {[
                          brand.utm_defaults.utm_source
                            ? `source=${brand.utm_defaults.utm_source}`
                            : null,
                          brand.utm_defaults.utm_medium
                            ? `medium=${brand.utm_defaults.utm_medium}`
                            : null,
                          brand.utm_defaults.utm_campaign_prefix
                            ? `prefix=${brand.utm_defaults.utm_campaign_prefix}`
                            : null,
                        ]
                          .filter(Boolean)
                          .join(" · ")}
                      </span>
                    </div>
                  )}

                  {brand.forbidden_terms.length > 0 && (
                    <div className="flex flex-wrap items-center gap-1.5 text-xs">
                      <span className="text-[11px] font-medium text-destructive">
                        {t("Termos proibidos:")}
                      </span>
                      {brand.forbidden_terms.map((term) => (
                        <span
                          key={term}
                          className="rounded-md border border-destructive/30 bg-destructive/5 px-1.5 py-0.5 text-[10px] text-destructive"
                        >
                          {term}
                        </span>
                      ))}
                    </div>
                  )}
                </div>

                <div className="flex flex-wrap items-center justify-between gap-2 border-t pt-2.5 text-[11px] text-muted-foreground">
                  <span className="font-mono">slug: {brand.slug}</span>
                  <span>
                    {t("Atualizada em")} {formatMarketingDateTime(brand.updated_at, localeTag, tz)}
                  </span>
                </div>
              </article>
            ))}
          </div>
        )}
      </section>

      {/* BLOCO 2: Leitura Integrada do Dossiê Editorial do Estúdio */}
      <section
        aria-label={t("Dossiê editorial integrado do Estúdio")}
        className="rounded-xl border bg-card p-5"
      >
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0">
            <div className="flex items-center gap-2">
              <FileText size={18} className="text-primary" aria-hidden />
              <h2 className="text-base font-semibold text-foreground">
                {t("Dossiê editorial do Estúdio")}
              </h2>
              {data.dossier.hasDossier ? (
                <Badge
                  variant="outline"
                  className="border-emerald-500/40 bg-emerald-500/10 text-[11px] text-emerald-700 dark:text-emerald-300"
                >
                  {t("Integrado")}
                </Badge>
              ) : (
                <Badge variant="outline" className="text-[11px]">
                  {t("Não configurado")}
                </Badge>
              )}
            </div>
            <p className="mt-1 text-xs text-muted-foreground">
              {t(
                "Leitura direta da identidade narrativa e dos personagens aprovados no Estúdio de Conteúdo da empresa ativa.",
              )}
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {data.dossier.hasDossier && (
              <Button
                type="button"
                size="sm"
                variant="secondary"
                onClick={applyDossierIntoCurrentForm}
              >
                <Sparkle size={14} aria-hidden />
                <span>{t("Importar diretrizes para uma marca")}</span>
              </Button>
            )}
            {ctx.estudioEnabled && (
              <Button asChild size="sm" variant="outline">
                <Link href="/app/estudio">
                  <span>{t("Gerenciar no Estúdio")}</span>
                  <ArrowRight size={14} aria-hidden />
                </Link>
              </Button>
            )}
          </div>
        </div>

        {!data.dossier.hasDossier ? (
          <div className="mt-4 rounded-lg border border-dashed p-5 text-xs text-muted-foreground">
            <p className="font-medium text-foreground">
              {t("Nenhum dossiê editorial registrado para esta empresa no Estúdio")}
            </p>
            <p className="mt-1">
              {ctx.estudioEnabled
                ? t(
                    "Quando a identidade da empresa e os porta-vozes forem aprovados no Estúdio, eles aparecerão automaticamente aqui para sincronizar pilares e tom de voz.",
                  )
                : t(
                    "Você pode operar todas as marcas editoriais diretamente pelo cadastro acima, sem depender do módulo de Estúdio.",
                  )}
            </p>
          </div>
        ) : (
          <div className="mt-4 space-y-4">
            <div className="grid grid-cols-1 gap-3 md:grid-cols-3">
              <div className="rounded-lg border bg-background p-3.5 text-xs">
                <p className="font-semibold text-foreground">{t("Síntese de posicionamento")}</p>
                <p className="mt-1 leading-relaxed text-muted-foreground">
                  {data.dossier.brandSummary ?? t("Não informado no dossiê.")}
                </p>
              </div>

              <div className="rounded-lg border bg-background p-3.5 text-xs">
                <p className="font-semibold text-foreground">{t("Público-alvo mapeado")}</p>
                <p className="mt-1 leading-relaxed text-muted-foreground">
                  {data.dossier.targetAudience ?? t("Não informado no dossiê.")}
                </p>
              </div>

              <div className="rounded-lg border bg-background p-3.5 text-xs">
                <p className="font-semibold text-foreground">{t("Tom de voz do dossiê")}</p>
                <p className="mt-1 leading-relaxed text-muted-foreground">
                  {data.dossier.toneOfVoice ?? t("Não informado no dossiê.")}
                </p>
                {data.dossier.approvedAt && (
                  <p className="mt-2 text-[11px] text-muted-foreground">
                    {t("Aprovado em")}{" "}
                    {formatMarketingDateTime(data.dossier.approvedAt, localeTag, tz)}
                  </p>
                )}
              </div>
            </div>

            {data.dossier.editorialPillars.length > 0 && (
              <div className="flex flex-wrap items-center gap-1.5 text-xs">
                <span className="font-medium text-muted-foreground">
                  {t("Pilares editoriais do dossiê:")}
                </span>
                {data.dossier.editorialPillars.map((pillar) => (
                  <Badge key={pillar} variant="secondary" className="text-[11px]">
                    {pillar}
                  </Badge>
                ))}
              </div>
            )}

            {data.dossier.characters.length > 0 && (
              <div className="space-y-2">
                <div className="flex items-center gap-1.5 text-xs font-semibold text-foreground">
                  <Users size={15} className="text-primary" aria-hidden />
                  <span>{t("Personagens / porta-vozes ativos no Estúdio")}</span>
                </div>
                <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2 lg:grid-cols-3">
                  {data.dossier.characters.map((ch) => (
                    <div key={ch.id} className="rounded-lg border bg-background p-3 text-xs">
                      <p className="font-semibold text-foreground">{ch.name}</p>
                      {ch.roleTitle && (
                        <p className="text-[11px] text-primary">{ch.roleTitle}</p>
                      )}
                      {ch.personaSummary && (
                        <p className="mt-1 text-[11px] leading-relaxed text-muted-foreground">
                          {ch.personaSummary}
                        </p>
                      )}
                    </div>
                  ))}
                </div>
              </div>
            )}
          </div>
        )}
      </section>

      {/* BLOCO 3: Painel Transparente de Custos e Consumo (4 Categorias Rigorosamente Separadas) */}
      <section
        aria-label={t("Painel transparente de custos e consumo")}
        className="space-y-4 rounded-xl border bg-card p-5"
      >
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0">
            <div className="flex items-center gap-2">
              <Receipt size={18} className="text-primary" aria-hidden />
              <h2 className="text-base font-semibold text-foreground">
                {t("Painel transparente de custos e consumo")}
              </h2>
            </div>
            <p className="mt-1 text-xs text-muted-foreground">
              {t("Apuração mensal separada sem misturar moedas nem naturezas de gasto.")}{" "}
              {t("Período:")} {formatMarketingDateOnly(data.costs.periodStart, localeTag, tz)}{" "}
              {t("até")} {formatMarketingDateOnly(data.costs.periodEnd, localeTag, tz)}.
            </p>
          </div>
          <Badge variant="outline" className="font-mono text-xs">
            {ctx.consolidatedMode ? t("Visão consolidada") : ctx.activeOrg.displayName}
          </Badge>
        </div>

        {/* Garantia explícita exigida: operações editoriais não consomem IA */}
        <div className="flex items-start gap-2.5 rounded-xl border border-emerald-500/40 bg-emerald-500/5 p-3.5 text-xs">
          <Info
            size={18}
            weight="fill"
            className="mt-0.5 shrink-0 text-emerald-600 dark:text-emerald-400"
            aria-hidden
          />
          <div className="space-y-0.5">
            <p className="font-semibold text-foreground">
              {t(
                "Garantia de custo zero de IA na operação editorial: calendário, rascunho, aprovação, agendamento e fila não consomem modelo de IA.",
              )}
            </p>
            <p className="text-muted-foreground">
              {t(
                "Chamadas de modelo só ocorrem quando um operador solicita explicitamente geração/revisão assistida ou em turnos de agentes conversacionais.",
              )}
            </p>
          </div>
        </div>

        {/* 4 Categorias Separadas */}
        <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
          {/* 1. IA */}
          <article className="flex flex-col justify-between rounded-xl border bg-background p-4">
            <div className="space-y-3">
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <Brain size={18} className="text-primary" aria-hidden />
                  <h3 className="text-sm font-semibold text-foreground">
                    {t("1. Inteligência Artificial (modelos e créditos)")}
                  </h3>
                </div>
                <Badge variant="secondary" className="font-mono text-[10px]">
                  USD
                </Badge>
              </div>

              <div className="grid grid-cols-2 gap-3 rounded-lg border bg-card p-3">
                <div>
                  <p className="text-[11px] text-muted-foreground">{t("Consumo no período")}</p>
                  <p className="mt-1 text-xl font-semibold tabular-nums text-foreground">
                    {formatCentsUSD(data.costs.aiUsage.costUsdCents)}
                  </p>
                </div>
                <div>
                  <p className="text-[11px] text-muted-foreground">{t("Chamadas registradas")}</p>
                  <p className="mt-1 text-xl font-semibold tabular-nums text-foreground">
                    {data.costs.aiUsage.callsCount.toLocaleString(localeTag)}
                  </p>
                </div>
              </div>

              <dl className="grid grid-cols-2 gap-2 text-xs">
                <div className="rounded-md border bg-muted/20 px-2.5 py-2">
                  <dt className="text-[11px] text-muted-foreground">{t("Tokens de entrada")}</dt>
                  <dd className="mt-0.5 font-mono font-medium tabular-nums text-foreground">
                    {data.costs.aiUsage.inputTokens.toLocaleString(localeTag)}
                  </dd>
                </div>
                <div className="rounded-md border bg-muted/20 px-2.5 py-2">
                  <dt className="text-[11px] text-muted-foreground">{t("Tokens de saída")}</dt>
                  <dd className="mt-0.5 font-mono font-medium tabular-nums text-foreground">
                    {data.costs.aiUsage.outputTokens.toLocaleString(localeTag)}
                  </dd>
                </div>
              </dl>

              {data.costs.aiUsage.budgetLimitUsdCents !== null ? (
                <div className="space-y-1.5 text-xs">
                  <div className="flex items-center justify-between">
                    <span className="text-muted-foreground">{t("Teto mensal configurado:")}</span>
                    <span className="font-mono font-medium text-foreground">
                      {formatCentsUSD(data.costs.aiUsage.budgetLimitUsdCents)} ({aiBudgetRatio ?? 0}
                      %)
                    </span>
                  </div>
                  <div className="h-2 w-full overflow-hidden rounded-full bg-muted">
                    <div
                      className={cn(
                        "h-full rounded-full transition-all",
                        (aiBudgetRatio ?? 0) >= 90 ? "bg-destructive" : "bg-primary",
                      )}
                      style={{ width: `${aiBudgetRatio ?? 0}%` }}
                    />
                  </div>
                </div>
              ) : (
                <p className="text-[11px] text-muted-foreground">
                  {t("Sem teto mensal de orçamento de IA definido nas configurações da empresa.")}
                </p>
              )}
            </div>

            <p className="mt-3 border-t pt-2.5 text-[11px] text-muted-foreground">
              {t(
                "Rastreado por evento individual de uso de IA da empresa. Calendário, rascunhos, aprovações e fila agendada custam US$ 0,00.",
              )}
            </p>
          </article>

          {/* 2. Provedor Social */}
          <article className="flex flex-col justify-between rounded-xl border bg-background p-4">
            <div className="space-y-3">
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <PlugsConnected size={18} className="text-primary" aria-hidden />
                  <h3 className="text-sm font-semibold text-foreground">
                    {t("2. Operações de provedor social")}
                  </h3>
                </div>
                <Badge variant="secondary" className="font-mono text-[10px]">
                  {data.costs.socialProviderOps.currency}
                </Badge>
              </div>

              <div className="grid grid-cols-2 gap-3 rounded-lg border bg-card p-3">
                <div>
                  <p className="text-[11px] text-muted-foreground">{t("Custo estimado")}</p>
                  <p className="mt-1 text-xl font-semibold tabular-nums text-foreground">
                    {formatCents(
                      data.costs.socialProviderOps.estimatedCostCents,
                      data.costs.socialProviderOps.currency,
                    )}
                  </p>
                </div>
                <div>
                  <p className="text-[11px] text-muted-foreground">
                    {t("Operações contabilizadas")}
                  </p>
                  <p className="mt-1 text-xl font-semibold tabular-nums text-foreground">
                    {data.costs.socialProviderOps.operationsCount.toLocaleString(localeTag)}
                  </p>
                </div>
              </div>

              <div className="flex items-center gap-2 rounded-md border bg-muted/20 px-3 py-2 text-xs text-muted-foreground">
                <Gauge size={15} className="shrink-0 text-foreground" aria-hidden />
                <span>
                  {t(
                    "Inclui envios, sincronizações de catálogo de contas, reconciliações e leituras externas de engajamento.",
                  )}
                </span>
              </div>
            </div>

            <div className="mt-3 flex items-center justify-between gap-2 border-t pt-2.5 text-[11px] text-muted-foreground">
              <span>{t("Isolado de IA e de compra de mídia")}</span>
              <Link
                href="/app/marketing/contas"
                className="inline-flex items-center gap-1 font-medium text-primary hover:underline"
              >
                <span>{t("Ver conectores")}</span>
                <ArrowRight size={12} aria-hidden />
              </Link>
            </div>
          </article>

          {/* 3. Armazenamento e Mídia */}
          <article className="flex flex-col justify-between rounded-xl border bg-background p-4">
            <div className="space-y-3">
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <ImageSquare size={18} className="text-primary" aria-hidden />
                  <h3 className="text-sm font-semibold text-foreground">
                    {t("3. Armazenamento e processamento de mídia")}
                  </h3>
                </div>
                <Badge variant="secondary" className="font-mono text-[10px]">
                  {data.costs.mediaStorageProcessing.currency}
                </Badge>
              </div>

              <div className="grid grid-cols-3 gap-2.5 rounded-lg border bg-card p-3">
                <div>
                  <p className="text-[11px] text-muted-foreground">{t("Ativos")}</p>
                  <p className="mt-1 text-lg font-semibold tabular-nums text-foreground">
                    {data.costs.mediaStorageProcessing.assetsCount.toLocaleString(localeTag)}
                  </p>
                </div>
                <div>
                  <p className="text-[11px] text-muted-foreground">{t("Volume ocupado")}</p>
                  <p className="mt-1 text-lg font-semibold tabular-nums text-foreground">
                    {formatBytesHuman(data.costs.mediaStorageProcessing.totalBytes)}
                  </p>
                </div>
                <div>
                  <p className="text-[11px] text-muted-foreground">{t("Custo estimado")}</p>
                  <p className="mt-1 text-lg font-semibold tabular-nums text-foreground">
                    {formatCents(
                      data.costs.mediaStorageProcessing.estimatedCostCents,
                      data.costs.mediaStorageProcessing.currency,
                    )}
                  </p>
                </div>
              </div>

              <p className="text-xs text-muted-foreground">
                {t(
                  "Reflete imagens, vídeos e documentos guardados no bucket privado da empresa e eventuais derivações de formato.",
                )}
              </p>
            </div>

            <div className="mt-3 flex items-center justify-between gap-2 border-t pt-2.5 text-[11px] text-muted-foreground">
              <span>{t("Storage isolado por empresa")}</span>
              <Link
                href="/app/marketing/midias"
                className="inline-flex items-center gap-1 font-medium text-primary hover:underline"
              >
                <span>{t("Abrir biblioteca de mídia")}</span>
                <ArrowRight size={12} aria-hidden />
              </Link>
            </div>
          </article>

          {/* 4. Investimento em Anúncios Pagos */}
          <article className="flex flex-col justify-between rounded-xl border bg-background p-4">
            <div className="space-y-3">
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <Megaphone size={18} className="text-primary" aria-hidden />
                  <h3 className="text-sm font-semibold text-foreground">
                    {t("4. Investimento em anúncios pagos")}
                  </h3>
                </div>
                <Badge
                  variant="outline"
                  className={cn(
                    "text-[10px]",
                    data.costs.paidAdsInvestment.connected
                      ? "border-emerald-500/40 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300"
                      : "text-muted-foreground",
                  )}
                >
                  {data.costs.paidAdsInvestment.connected
                    ? t("Conta conectada")
                    : t("Não conectada")}
                </Badge>
              </div>

              <div className="rounded-lg border bg-card p-3">
                <p className="text-[11px] text-muted-foreground">
                  {t("Verba de mídia paga faturada pelo gerenciador de anúncios")}
                </p>
                <p className="mt-1 text-lg font-semibold tabular-nums text-foreground">
                  {data.costs.paidAdsInvestment.spendCents !== null
                    ? formatCents(
                        data.costs.paidAdsInvestment.spendCents,
                        data.costs.paidAdsInvestment.currency,
                      )
                    : data.costs.paidAdsInvestment.connected
                      ? t("Consulta ao vivo sob demanda")
                      : "—"}
                </p>
              </div>

              <p className="text-xs leading-relaxed text-muted-foreground">
                {data.costs.paidAdsInvestment.note}
              </p>
            </div>

            <div className="mt-3 flex flex-wrap items-center justify-between gap-2 border-t pt-2.5 text-[11px]">
              {data.costs.paidAdsInvestment.connected ? (
                <Link
                  href="/app/analise"
                  className="inline-flex items-center gap-1 font-medium text-primary hover:underline"
                >
                  <ChartBar size={13} aria-hidden />
                  <span>{t("Consultar investimento em Análise")}</span>
                  <ArrowRight size={12} aria-hidden />
                </Link>
              ) : (
                <Link
                  href="/app/settings"
                  className="inline-flex items-center gap-1 font-medium text-primary hover:underline"
                >
                  <Gear size={13} aria-hidden />
                  <span>{t("Conectar leitura de anúncios em Configurações")}</span>
                  <ArrowRight size={12} aria-hidden />
                </Link>
              )}
              <span className="text-muted-foreground">
                {t("Nunca somado a custos de infraestrutura")}
              </span>
            </div>
          </article>
        </div>
      </section>
    </div>
  );
}
