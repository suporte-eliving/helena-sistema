"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { toast } from "sonner";

import { showApiError } from "@/components/feedback/ApiErrorToast";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { useT } from "@/hooks/i18n/useT";
import { apiClient } from "@/lib/api/client";
import {
  DOSSIE_ELIVING_PADRAO,
  type BrandPalette,
  type BrandTypography,
  type DossieMarcaRegistro,
  type ItemProntidaoDossie,
  type ProntidaoDossie,
} from "@/lib/branding/dossie";

type RespostaDossie = {
  dossie: DossieMarcaRegistro | null;
  prontidao: ProntidaoDossie;
};

const PALETA_INICIAL: BrandPalette = {
  primary: "#0B192C",
  secondary: "#0EA5E9",
  accent: "#F59E0B",
  surface: "#FFFFFF",
  background: "#F8FAFC",
  text: "#0B192C",
  success: "#10B981",
  warning: "#F59E0B",
};

const TIPOGRAFIA_INICIAL: BrandTypography = {
  heading_font: "Sora (SemiBold 600 / Bold 700)",
  body_font: "Inter (Regular 400 / Medium 500)",
};

function rotuloDoItem(
  item: ItemProntidaoDossie,
  t: (s: string) => string,
): string {
  switch (item) {
    case "purpose":
      return t("Propósito da marca");
    case "positioning":
      return t("Posicionamento de mercado");
    case "brand_promise":
      return t("Promessa central");
    case "target_audience":
      return t("Público-alvo");
    case "archetype":
      return t("Arquétipo");
    case "tone_of_voice":
      return t("Tom de voz");
    case "recommended_vocabulary":
      return t("Vocabulário recomendado");
    case "forbidden_words":
      return t("Termos proibidos");
    case "key_differentials":
      return t("Diferenciais competitivos");
    case "common_objections":
      return t("Objeções comuns");
    case "social_proof":
      return t("Provas sociais");
    case "flagship_offer":
      return t("Oferta principal");
    case "default_cta":
      return t("Chamada padrão (CTA)");
    case "palette_json":
      return t("Paleta cromática (8 cores)");
    case "typography_json":
      return t("Tipografia oficial");
    case "approved_at":
      return t("Aprovação executiva para a IA");
  }
}

export function AbaDossieDaMarca({ orgId }: { orgId: string }) {
  const t = useT();
  const qc = useQueryClient();

  const consulta = useQuery({
    queryKey: ["marca", "dossie", orgId],
    queryFn: async () =>
      (await apiClient.get<{ data: RespostaDossie }>("/api/v1/marca/dossie")).data,
  });

  const [purpose, setPurpose] = useState("");
  const [positioning, setPositioning] = useState("");
  const [brandPromise, setBrandPromise] = useState("");
  const [targetAudience, setTargetAudience] = useState("");
  const [archetype, setArchetype] = useState("");
  const [toneOfVoice, setToneOfVoice] = useState("");
  const [recommendedVocabulary, setRecommendedVocabulary] = useState("");
  const [forbiddenWords, setForbiddenWords] = useState("");
  const [keyDifferentials, setKeyDifferentials] = useState("");
  const [commonObjections, setCommonObjections] = useState("");
  const [socialProof, setSocialProof] = useState("");
  const [flagshipOffer, setFlagshipOffer] = useState("");
  const [defaultCta, setDefaultCta] = useState("");
  const [paleta, setPaleta] = useState<BrandPalette>(PALETA_INICIAL);
  const [tipografia, setTipografia] = useState<BrandTypography>(TIPOGRAFIA_INICIAL);
  const [hidratado, setHidratado] = useState(false);

  // Inicializa uma única vez por empresa, antes de mostrar os campos editáveis.
  // Atualizações da consulta não devem descartar o texto digitado.
  if (!hidratado && consulta.data) {
    const d = consulta.data.dossie;
    if (d) {
      setPurpose(d.purpose ?? "");
      setPositioning(d.positioning ?? "");
      setBrandPromise(d.brand_promise ?? "");
      setTargetAudience(d.target_audience ?? "");
      setArchetype(d.archetype ?? "");
      setToneOfVoice(d.tone_of_voice ?? "");
      setRecommendedVocabulary(d.recommended_vocabulary ?? "");
      setForbiddenWords(d.forbidden_words ?? "");
      setKeyDifferentials(d.key_differentials ?? "");
      setCommonObjections(d.common_objections ?? "");
      setSocialProof(d.social_proof ?? "");
      setFlagshipOffer(d.flagship_offer ?? "");
      setDefaultCta(d.default_cta ?? "");
      if (d.palette_json) setPaleta(d.palette_json);
      if (d.typography_json) setTipografia(d.typography_json);
    }
    setHidratado(true);
  }

  const carregarPresetELiving = () => {
    setPurpose(DOSSIE_ELIVING_PADRAO.purpose ?? "");
    setPositioning(DOSSIE_ELIVING_PADRAO.positioning ?? "");
    setBrandPromise(DOSSIE_ELIVING_PADRAO.brand_promise ?? "");
    setTargetAudience(DOSSIE_ELIVING_PADRAO.target_audience ?? "");
    setArchetype(DOSSIE_ELIVING_PADRAO.archetype ?? "");
    setToneOfVoice(DOSSIE_ELIVING_PADRAO.tone_of_voice ?? "");
    setRecommendedVocabulary(DOSSIE_ELIVING_PADRAO.recommended_vocabulary ?? "");
    setForbiddenWords(DOSSIE_ELIVING_PADRAO.forbidden_words ?? "");
    setKeyDifferentials(DOSSIE_ELIVING_PADRAO.key_differentials ?? "");
    setCommonObjections(DOSSIE_ELIVING_PADRAO.common_objections ?? "");
    setSocialProof(DOSSIE_ELIVING_PADRAO.social_proof ?? "");
    setFlagshipOffer(DOSSIE_ELIVING_PADRAO.flagship_offer ?? "");
    setDefaultCta(DOSSIE_ELIVING_PADRAO.default_cta ?? "");
    if (DOSSIE_ELIVING_PADRAO.palette_json) setPaleta(DOSSIE_ELIVING_PADRAO.palette_json);
    if (DOSSIE_ELIVING_PADRAO.typography_json) setTipografia(DOSSIE_ELIVING_PADRAO.typography_json);
    toast.success(t("Exemplo carregado no formulário. Revise os campos antes de salvar."));
  };

  const podeSalvar = hidratado && !consulta.isPending && !consulta.isError;

  type AcaoDossie = "aprovar" | "rascunho" | "pausar";
  const salvar = useMutation({
    mutationFn: async (acao: AcaoDossie) => {
      if (!hidratado || consulta.isPending || consulta.isError) {
        throw new Error(t("Aguarde o carregamento do dossiê antes de salvar."));
      }
      if (acao === "pausar") {
        return apiClient.put("/api/v1/marca/dossie", { approve: false });
      }
      return apiClient.put("/api/v1/marca/dossie", {
        purpose: purpose || null,
        positioning: positioning || null,
        brand_promise: brandPromise || null,
        target_audience: targetAudience || null,
        archetype: archetype || null,
        tone_of_voice: toneOfVoice || null,
        recommended_vocabulary: recommendedVocabulary || null,
        forbidden_words: forbiddenWords || null,
        key_differentials: keyDifferentials || null,
        common_objections: commonObjections || null,
        social_proof: socialProof || null,
        flagship_offer: flagshipOffer || null,
        default_cta: defaultCta || null,
        palette_json: paleta,
        typography_json: tipografia,
        approve: acao === "aprovar",
      });
    },
    onSuccess: (_res, acao) => {
      void qc.invalidateQueries({ queryKey: ["marca", "dossie", orgId] });
      toast.success(
        acao === "aprovar"
          ? t("Dossiê aprovado e ativo nos agentes de IA.")
          : acao === "pausar"
            ? t("Uso do dossiê na IA pausado. O formulário não foi salvo.")
            : t("Rascunho do dossiê salvo."),
      );
    },
    onError: showApiError,
  });

  const desabilitarSalvar = !podeSalvar || salvar.isPending;

  const handleSalvar = (acao: AcaoDossie) => {
    if (!podeSalvar || salvar.isPending) return;
    salvar.mutate(acao);
  };

  if (consulta.isPending) {
    return (
      <div
        className="flex max-w-4xl flex-col gap-6"
        data-testid="aba-dossie-marca"
        aria-busy="true"
      >
        <section className="rounded-lg border border-border bg-surface-elevated p-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="min-w-0 space-y-2">
              <Skeleton className="h-5 w-64 max-w-full" />
              <Skeleton className="h-3.5 w-80 max-w-full" />
            </div>
            <Skeleton className="h-8 w-44" />
          </div>
          <Skeleton className="mt-3 h-2 w-full rounded-full" />
        </section>

        <section className="grid gap-4 rounded-lg border border-border bg-surface-elevated p-4 md:grid-cols-2">
          {Array.from({ length: 6 }).map((_, idx) => (
            <div key={idx} className="space-y-2">
              <Skeleton className="h-3.5 w-32" />
              <Skeleton className="h-16 w-full" />
            </div>
          ))}
        </section>

        <p className="text-xs text-text-muted">{t("Carregando dossiê da marca…")}</p>
      </div>
    );
  }

  if (consulta.isError) {
    const detalheErro =
      consulta.error instanceof Error && consulta.error.message
        ? consulta.error.message
        : null;
    return (
      <div className="flex max-w-4xl flex-col gap-4" data-testid="aba-dossie-marca">
        <section
          role="alert"
          className="flex flex-col gap-3 rounded-lg border border-error/40 bg-error-bg p-4 text-sm"
        >
          <div className="space-y-1">
            <h2 className="font-semibold text-error-fg">
              {t("Não foi possível carregar o dossiê da marca")}
            </h2>
            <p className="text-xs text-text-muted">
              {t(
                "Para evitar a perda de dados já cadastrados, o salvamento fica bloqueado até que o dossiê seja carregado com sucesso.",
              )}
            </p>
            {detalheErro && <p className="text-xs text-error-fg">{detalheErro}</p>}
          </div>
          <div>
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={consulta.isFetching}
              onClick={() => void consulta.refetch()}
              data-testid="btn-tentar-novamente-dossie"
            >
              {t("Tentar novamente")}
            </Button>
          </div>
        </section>
      </div>
    );
  }

  const prontidao = consulta.data?.prontidao ?? {
    preenchidos: 0,
    total: 16 as const,
    aprovado: false,
    faltantes: [],
  };

  const pct = Math.round((prontidao.preenchidos / 16) * 100);

  return (
    <div className="flex max-w-4xl flex-col gap-6" data-testid="aba-dossie-marca">
      <section className="rounded-lg border border-border bg-surface-elevated p-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="text-base font-semibold tabular-nums">
              {t("Prontidão Estratégica da Marca")} ({prontidao.preenchidos}/16)
            </h2>
            <p className="text-xs text-text-muted">
              {prontidao.aprovado
                ? t("Aprovado — o dossiê está sendo injetado automaticamente nos agentes, rascunhos e prospecção.")
                : t("Enquanto não aprovado, este dossiê fica em rascunho e não altera o atendimento da IA.")}
            </p>
          </div>
          <AlertDialog>
            <AlertDialogTrigger asChild>
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={desabilitarSalvar}
                data-testid="btn-preset-eliving"
              >
                {t("Ver dossiê de exemplo")}
              </Button>
            </AlertDialogTrigger>
            <AlertDialogContent>
              <AlertDialogHeader>
                <AlertDialogTitle>{t("Usar o exemplo da eLiving?")}</AlertDialogTitle>
                <AlertDialogDescription>
                  {t("O exemplo substituirá os textos, as cores e a tipografia do formulário. Alterações não salvas serão perdidas. O dossiê gravado só muda quando você salvar.")}
                </AlertDialogDescription>
              </AlertDialogHeader>
              <p className="text-sm text-text-muted">{DOSSIE_ELIVING_PADRAO.purpose}</p>
              <AlertDialogFooter>
                <AlertDialogCancel>{t("Cancelar")}</AlertDialogCancel>
                <AlertDialogAction disabled={desabilitarSalvar} onClick={carregarPresetELiving}>
                  {t("Preencher formulário")}
                </AlertDialogAction>
              </AlertDialogFooter>
            </AlertDialogContent>
          </AlertDialog>
        </div>

        <div
          role="progressbar"
          aria-valuenow={prontidao.preenchidos}
          aria-valuemin={0}
          aria-valuemax={16}
          aria-label={t("Prontidão Estratégica da Marca")}
          className="mt-3 h-2 w-full overflow-hidden rounded-full bg-surface"
        >
          <div
            className="h-full rounded-full bg-accent transition-[width] duration-200 ease-out"
            style={{ width: `${pct}%` }}
          />
        </div>

        {prontidao.faltantes.length > 0 && (
          <div className="mt-3 flex flex-wrap gap-1.5">
            {prontidao.faltantes.map((item) => (
              <span
                key={item}
                className="rounded-full border border-border bg-surface px-2.5 py-0.5 text-xs text-text-muted"
              >
                {rotuloDoItem(item, t)}
              </span>
            ))}
          </div>
        )}
      </section>

      <section className="grid gap-4 rounded-lg border border-border bg-surface-elevated p-4 md:grid-cols-2">
        <label className="flex flex-col gap-1 text-xs text-text-muted">
          {t("Propósito da marca")}
          <textarea
            rows={3}
            value={purpose}
            onChange={(e) => setPurpose(e.target.value)}
            className="rounded-md border border-border bg-surface p-2 text-sm text-text focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring"
          />
        </label>
        <label className="flex flex-col gap-1 text-xs text-text-muted">
          {t("Posicionamento de mercado")}
          <textarea
            rows={3}
            value={positioning}
            onChange={(e) => setPositioning(e.target.value)}
            className="rounded-md border border-border bg-surface p-2 text-sm text-text focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring"
          />
        </label>
        <label className="flex flex-col gap-1 text-xs text-text-muted">
          {t("Promessa central")}
          <textarea
            rows={2}
            value={brandPromise}
            onChange={(e) => setBrandPromise(e.target.value)}
            className="rounded-md border border-border bg-surface p-2 text-sm text-text focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring"
          />
        </label>
        <label className="flex flex-col gap-1 text-xs text-text-muted">
          {t("Público-alvo")}
          <textarea
            rows={2}
            value={targetAudience}
            onChange={(e) => setTargetAudience(e.target.value)}
            className="rounded-md border border-border bg-surface p-2 text-sm text-text focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring"
          />
        </label>
        <label className="flex flex-col gap-1 text-xs text-text-muted">
          {t("Arquétipo")}
          <input
            type="text"
            value={archetype}
            onChange={(e) => setArchetype(e.target.value)}
            className="rounded-md border border-border bg-surface p-2 text-sm text-text focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring"
          />
        </label>
        <label className="flex flex-col gap-1 text-xs text-text-muted">
          {t("Tom de voz")}
          <input
            type="text"
            value={toneOfVoice}
            onChange={(e) => setToneOfVoice(e.target.value)}
            className="rounded-md border border-border bg-surface p-2 text-sm text-text focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring"
          />
        </label>
        <label className="flex flex-col gap-1 text-xs text-text-muted">
          {t("Vocabulário recomendado")}
          <textarea
            rows={2}
            value={recommendedVocabulary}
            onChange={(e) => setRecommendedVocabulary(e.target.value)}
            className="rounded-md border border-border bg-surface p-2 text-sm text-text focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring"
          />
        </label>
        <label className="flex flex-col gap-1 text-xs text-text-muted">
          {t("Termos proibidos")}
          <textarea
            rows={2}
            value={forbiddenWords}
            onChange={(e) => setForbiddenWords(e.target.value)}
            className="rounded-md border border-border bg-surface p-2 text-sm text-text focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring"
          />
        </label>
        <label className="flex flex-col gap-1 text-xs text-text-muted">
          {t("Diferenciais competitivos")}
          <textarea
            rows={2}
            value={keyDifferentials}
            onChange={(e) => setKeyDifferentials(e.target.value)}
            className="rounded-md border border-border bg-surface p-2 text-sm text-text focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring"
          />
        </label>
        <label className="flex flex-col gap-1 text-xs text-text-muted">
          {t("Objeções comuns")}
          <textarea
            rows={2}
            value={commonObjections}
            onChange={(e) => setCommonObjections(e.target.value)}
            className="rounded-md border border-border bg-surface p-2 text-sm text-text focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring"
          />
        </label>
        <label className="flex flex-col gap-1 text-xs text-text-muted">
          {t("Provas sociais")}
          <textarea
            rows={2}
            value={socialProof}
            onChange={(e) => setSocialProof(e.target.value)}
            className="rounded-md border border-border bg-surface p-2 text-sm text-text focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring"
          />
        </label>
        <label className="flex flex-col gap-1 text-xs text-text-muted">
          {t("Oferta principal")}
          <textarea
            rows={2}
            value={flagshipOffer}
            onChange={(e) => setFlagshipOffer(e.target.value)}
            className="rounded-md border border-border bg-surface p-2 text-sm text-text focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring"
          />
        </label>
        <label className="flex flex-col gap-1 text-xs text-text-muted md:col-span-2">
          {t("Chamada padrão (CTA)")}
          <input
            type="text"
            value={defaultCta}
            onChange={(e) => setDefaultCta(e.target.value)}
            className="rounded-md border border-border bg-surface p-2 text-sm text-text focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring"
          />
        </label>
      </section>

      <section className="rounded-lg border border-border bg-surface-elevated p-4">
        <h3 className="mb-3 text-sm font-semibold">{t("Paleta cromática (8 cores)")}</h3>
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
          <label className="flex flex-col gap-1 text-xs text-text-muted">
            {t("Primária")}
            <input
              type="color"
              value={paleta.primary}
              onChange={(e) => setPaleta({ ...paleta, primary: e.target.value })}
              className="h-9 w-full cursor-pointer rounded-md border border-border bg-surface p-1"
            />
          </label>
          <label className="flex flex-col gap-1 text-xs text-text-muted">
            {t("Secundária")}
            <input
              type="color"
              value={paleta.secondary}
              onChange={(e) => setPaleta({ ...paleta, secondary: e.target.value })}
              className="h-9 w-full cursor-pointer rounded-md border border-border bg-surface p-1"
            />
          </label>
          <label className="flex flex-col gap-1 text-xs text-text-muted">
            {t("Destaque")}
            <input
              type="color"
              value={paleta.accent}
              onChange={(e) => setPaleta({ ...paleta, accent: e.target.value })}
              className="h-9 w-full cursor-pointer rounded-md border border-border bg-surface p-1"
            />
          </label>
          <label className="flex flex-col gap-1 text-xs text-text-muted">
            {t("Superfície")}
            <input
              type="color"
              value={paleta.surface}
              onChange={(e) => setPaleta({ ...paleta, surface: e.target.value })}
              className="h-9 w-full cursor-pointer rounded-md border border-border bg-surface p-1"
            />
          </label>
          <label className="flex flex-col gap-1 text-xs text-text-muted">
            {t("Fundo")}
            <input
              type="color"
              value={paleta.background}
              onChange={(e) => setPaleta({ ...paleta, background: e.target.value })}
              className="h-9 w-full cursor-pointer rounded-md border border-border bg-surface p-1"
            />
          </label>
          <label className="flex flex-col gap-1 text-xs text-text-muted">
            {t("Texto")}
            <input
              type="color"
              value={paleta.text}
              onChange={(e) => setPaleta({ ...paleta, text: e.target.value })}
              className="h-9 w-full cursor-pointer rounded-md border border-border bg-surface p-1"
            />
          </label>
          <label className="flex flex-col gap-1 text-xs text-text-muted">
            {t("Sucesso")}
            <input
              type="color"
              value={paleta.success}
              onChange={(e) => setPaleta({ ...paleta, success: e.target.value })}
              className="h-9 w-full cursor-pointer rounded-md border border-border bg-surface p-1"
            />
          </label>
          <label className="flex flex-col gap-1 text-xs text-text-muted">
            {t("Alerta")}
            <input
              type="color"
              value={paleta.warning}
              onChange={(e) => setPaleta({ ...paleta, warning: e.target.value })}
              className="h-9 w-full cursor-pointer rounded-md border border-border bg-surface p-1"
            />
          </label>
        </div>

        <div className="mt-4 grid gap-3 sm:grid-cols-2">
          <label className="flex flex-col gap-1 text-xs text-text-muted">
            {t("Fonte de títulos")}
            <input
              type="text"
              value={tipografia.heading_font}
              onChange={(e) => setTipografia({ ...tipografia, heading_font: e.target.value })}
              className="rounded-md border border-border bg-surface p-2 text-sm text-text focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring"
            />
          </label>
          <label className="flex flex-col gap-1 text-xs text-text-muted">
            {t("Fonte de leitura")}
            <input
              type="text"
              value={tipografia.body_font}
              onChange={(e) => setTipografia({ ...tipografia, body_font: e.target.value })}
              className="rounded-md border border-border bg-surface p-2 text-sm text-text focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring"
            />
          </label>
        </div>
      </section>

      <div className="flex flex-wrap items-center gap-3">
        {prontidao.aprovado ? (
          <AlertDialog>
            <AlertDialogTrigger asChild>
              <Button type="button" variant="outline" disabled={desabilitarSalvar}>
                {t("Salvar rascunho")}
              </Button>
            </AlertDialogTrigger>
            <AlertDialogContent>
              <AlertDialogHeader>
                <AlertDialogTitle>{t("Salvar rascunho e pausar o uso na IA?")}</AlertDialogTitle>
                <AlertDialogDescription>
                  {t("O rascunho substituirá a versão aprovada. Os agentes deixarão de usar o dossiê até uma nova aprovação.")}
                </AlertDialogDescription>
              </AlertDialogHeader>
              <AlertDialogFooter>
                <AlertDialogCancel>{t("Cancelar")}</AlertDialogCancel>
                <AlertDialogAction disabled={desabilitarSalvar} onClick={() => handleSalvar("rascunho")}>
                  {t("Salvar e pausar")}
                </AlertDialogAction>
              </AlertDialogFooter>
            </AlertDialogContent>
          </AlertDialog>
        ) : (
          <Button type="button" variant="outline" disabled={desabilitarSalvar} onClick={() => handleSalvar("rascunho")}>
            {t("Salvar rascunho")}
          </Button>
        )}
        <Button
          type="button"
          disabled={desabilitarSalvar}
          onClick={() => handleSalvar("aprovar")}
          data-testid="btn-aprovar-dossie"
        >
          {t("Salvar e aprovar para a IA")}
        </Button>
        {prontidao.aprovado && (
          <Button
            type="button"
            variant="ghost"
            disabled={desabilitarSalvar}
            onClick={() => handleSalvar("pausar")}
          >
            {t("Pausar uso na IA")}
          </Button>
        )}
      </div>
    </div>
  );
}

