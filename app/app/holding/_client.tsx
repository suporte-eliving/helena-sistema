"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { flushSync } from "react-dom";
import { toast } from "sonner";

import { setActiveOrg } from "@/app/actions/shell/setActiveOrg";
import { KpiMetricCard } from "@/components/charts";
import { showApiError } from "@/components/feedback/ApiErrorToast";
import { useOrganizationTransition } from "@/components/shell/OrganizationTransitionProvider";
import { Button } from "@/components/ui/button";
import { useT } from "@/hooks/i18n/useT";
import { apiClient } from "@/lib/api/client";
import type { Role } from "@/lib/auth/types";
import { ROLE_RANK } from "@/lib/auth/types";
import { blocosPorMoedaGenerico } from "@/lib/financeiro/gerencial";
import {
  mascararValorPrivado,
  UNIDADES_HOLDING_PADRAO,
  type EmpresaConsolidadaItem,
  type TotaisHoldingMoeda,
} from "@/lib/holding/consolidado";
import { formatCents } from "@/lib/money";
import { ArrowRight, Buildings, Eye, EyeSlash, Plus, Trash } from "@/lib/ui/icons";

type GrupoHolding = {
  id: string;
  name: string;
  slug: string;
  owner_user_id: string;
  created_at: string;
};

type VinculoHolding = {
  holding_id: string;
  organization_id: string;
  unit_code: string;
  unit_label: string;
  theme_hex: string;
  display_order: number;
  is_personal_context: boolean;
};

type ConsolidadoRpc = {
  holding_id: string;
  de: string;
  ate: string;
  excluidas_pessoais: number;
  ia_total_usd_cents: number;
  por_moeda: Record<string, TotaisHoldingMoeda>;
  empresas: EmpresaConsolidadaItem[];
};

type RespostaHolding = {
  groups: GrupoHolding[];
  active_holding_id: string | null;
  links: VinculoHolding[];
  consolidado: ConsolidadoRpc | null;
};

type OrgResumo = {
  organization_id: string;
  organization_name: string;
  role: Role;
};

function datasPadrao(): { de: string; ate: string } {
  const hoje = new Date().toISOString().slice(0, 10);
  return { de: `${hoje.slice(0, 7)}-01`, ate: hoje };
}

export function HoldingClient({
  organizacoes,
  activeOrgId,
  podeVincular,
  moedaPadrao,
}: {
  organizacoes: OrgResumo[];
  activeOrgId: string;
  podeVincular: boolean;
  moedaPadrao: string;
}) {
  const t = useT();
  const qc = useQueryClient();
  const transicao = useOrganizationTransition();

  const padrao = datasPadrao();
  const [de, setDe] = useState(padrao.de);
  const [ate, setAte] = useState(padrao.ate);
  const [holdingIdEscolhido, setHoldingIdEscolhido] = useState<string>("");
  const [modoPrivacidade, setModoPrivacidade] = useState(false);

  // Criação de grupo
  const [nomeHolding, setNomeHolding] = useState("Grupo eLiving");

  // Formulário de vínculo de unidade
  const [orgAlvo, setOrgAlvo] = useState(activeOrgId);
  const [unitCode, setUnitCode] = useState<string>(UNIDADES_HOLDING_PADRAO[0].unit_code);
  const [unitLabel, setUnitLabel] = useState<string>(UNIDADES_HOLDING_PADRAO[0].unit_label);
  const [themeHex, setThemeHex] = useState<string>(UNIDADES_HOLDING_PADRAO[0].theme_hex);
  const [displayOrder, setDisplayOrder] = useState<number>(UNIDADES_HOLDING_PADRAO[0].display_order);
  const [contextoPessoal, setContextoPessoal] = useState(false);
  const [trocandoOrg, setTrocandoOrg] = useState(false);

  const consulta = useQuery({
    queryKey: ["holding", holdingIdEscolhido || "padrao", de, ate],
    queryFn: async () => {
      const qs = new URLSearchParams({ de, ate });
      if (holdingIdEscolhido) qs.set("holding_id", holdingIdEscolhido);
      return (await apiClient.get<{ data: RespostaHolding }>(`/api/v1/holding?${qs.toString()}`))
        .data;
    },
  });

  const recarregar = () => {
    void qc.invalidateQueries({ queryKey: ["holding"] });
  };

  const criarGrupo = useMutation({
    mutationFn: () => apiClient.post("/api/v1/holding", { name: nomeHolding.trim() }),
    onSuccess: () => {
      recarregar();
      toast.success(t("Grupo de Holding criado."));
    },
    onError: showApiError,
  });

  const vincularEmpresa = useMutation({
    mutationFn: (holdingId: string) =>
      apiClient.post("/api/v1/holding", {
        holding_id: holdingId,
        organization_id: orgAlvo,
        unit_code: unitCode.trim().toUpperCase(),
        unit_label: unitLabel.trim(),
        theme_hex: themeHex,
        display_order: displayOrder,
        is_personal_context: contextoPessoal,
      }),
    onSuccess: () => {
      recarregar();
      toast.success(t("Unidade vinculada à Holding."));
    },
    onError: showApiError,
  });

  const desvincularEmpresa = useMutation({
    mutationFn: ({ holdingId, orgId }: { holdingId: string; orgId: string }) =>
      apiClient.delete(`/api/v1/holding?holding_id=${holdingId}&organization_id=${orgId}`),
    onSuccess: () => {
      recarregar();
      toast.success(t("Unidade removida da Holding."));
    },
    onError: showApiError,
  });

  const aplicarPresetUnidade = (codigo: string) => {
    const preset = UNIDADES_HOLDING_PADRAO.find((u) => u.unit_code === codigo);
    if (!preset) return;
    setUnitCode(preset.unit_code);
    setUnitLabel(preset.unit_label);
    setThemeHex(preset.theme_hex);
    setDisplayOrder(preset.display_order);
  };

  const abrirUnidade = async (orgId: string) => {
    if (orgId === activeOrgId) {
      window.location.assign("/app/faturamento");
      return;
    }
    flushSync(() => {
      setTrocandoOrg(true);
      transicao.begin(t("Carregando organização…"));
    });
    try {
      const res = await setActiveOrg(orgId);
      if (!res.ok) throw new Error(res.error);
      window.location.assign("/app/faturamento");
    } catch {
      transicao.cancel();
      setTrocandoOrg(false);
      toast.error(
        t("Não foi possível trocar de organização. Seu acesso pode ter mudado. Tente novamente."),
      );
    }
  };

  const formatarPrivado = (cents: number, moeda: string) =>
    mascararValorPrivado(formatCents(cents, moeda), modoPrivacidade);

  if (consulta.isLoading) {
    return (
      <div className="rounded-lg border border-border bg-surface p-6 text-sm text-text-muted shadow-xs">
        {t("Consolidando indicadores das empresas da Holding…")}
      </div>
    );
  }

  if (consulta.isError || !consulta.data) {
    return (
      <div className="rounded-lg border border-[color:var(--color-error)]/30 bg-[color:var(--color-error-bg)] p-6 text-sm text-[color:var(--color-error-fg)]">
        {t("Não foi possível carregar o consolidado da Holding.")}
      </div>
    );
  }

  const grupos = consulta.data.groups;
  const holdingAtivaId = consulta.data.active_holding_id;
  const consolidado = consulta.data.consolidado;
  const vinculos = consulta.data.links;

  if (grupos.length === 0 || !holdingAtivaId) {
    return (
      <section
        className="flex max-w-2xl flex-col gap-4 rounded-lg border border-border bg-surface p-6 shadow-xs"
        data-testid="holding-vazia"
      >
        <div className="flex items-center gap-3">
          <Buildings size={24} weight="duotone" className="text-accent" aria-hidden />
          <div>
            <h2 className="text-base font-semibold text-text">{t("Estruturar Grupo Empresarial")}</h2>
            <p className="text-xs text-text-muted">
              {t(
                "Configure a visão consolidada da eLiving para acompanhar saldo, resultado e consumo de IA sem misturar moedas ou contas pessoais.",
              )}
            </p>
          </div>
        </div>

        {podeVincular ? (
          <form
            onSubmit={(e) => {
              e.preventDefault();
              criarGrupo.mutate();
            }}
            className="flex flex-wrap items-end gap-3 pt-2"
          >
            <label className="flex min-w-[260px] flex-1 flex-col gap-1 text-xs font-medium text-text-muted">
              {t("Nome da Holding")}
              <input
                type="text"
                value={nomeHolding}
                onChange={(e) => setNomeHolding(e.target.value)}
                required
                className="rounded-md border border-border bg-surface-elevated/70 px-3 py-2 text-sm text-text transition-colors focus-visible:border-accent focus-visible:bg-surface focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring"
              />
            </label>
            <Button type="submit" disabled={criarGrupo.isPending} data-testid="btn-criar-holding">
              <Plus size={16} aria-hidden />
              {t("Criar Holding")}
            </Button>
          </form>
        ) : (
          <p className="text-xs text-text-muted">
            {t("Peça a um administrador da organização para criar a Holding e vincular as empresas.")}
          </p>
        )}
      </section>
    );
  }

  const empresas = consolidado?.empresas ?? [];
  const blocosMoeda = blocosPorMoedaGenerico<TotaisHoldingMoeda>(
    consolidado?.por_moeda,
    {
      saldo_contas_cents: 0,
      entradas_cents: 0,
      saidas_cents: 0,
      resultado_cents: 0,
      faturado_comandas_cents: 0,
      empresas_count: 0,
    },
    moedaPadrao,
  );

  const rankingReceita = [...empresas].sort((a, b) => b.entradas_cents - a.entradas_cents);
  const rankingIa = [...empresas].sort((a, b) => b.ia_cost_usd_cents - a.ia_cost_usd_cents);
  const orgsAdministraveis = organizacoes.filter((o) => ROLE_RANK[o.role] >= ROLE_RANK.admin);

  return (
    <div className="flex flex-col gap-6" data-testid="holding-painel">
      {/* Barra superior de filtros e privacidade */}
      <section className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-border bg-surface px-4 py-3 shadow-xs">
        <div className="flex flex-wrap items-center gap-3">
          {grupos.length > 1 && (
            <label className="flex items-center gap-2 text-xs font-medium text-text-muted">
              <span>{t("Grupo")}</span>
              <select
                value={holdingAtivaId}
                onChange={(e) => setHoldingIdEscolhido(e.target.value)}
                className="rounded-md border border-border bg-surface-elevated/70 px-3 py-1.5 text-sm text-text transition-colors focus-visible:border-accent focus-visible:bg-surface focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring max-md:min-h-11"
              >
                {grupos.map((g) => (
                  <option key={g.id} value={g.id}>
                    {g.name}
                  </option>
                ))}
              </select>
            </label>
          )}

          <label className="flex items-center gap-2 text-xs font-medium text-text-muted">
            <span>{t("De")}</span>
            <input
              type="date"
              value={de}
              onChange={(e) => setDe(e.target.value)}
              className="rounded-md border border-border bg-surface-elevated/70 px-2.5 py-1.5 text-sm text-text tabular-nums transition-colors focus-visible:border-accent focus-visible:bg-surface focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring max-md:min-h-11"
            />
          </label>
          <label className="flex items-center gap-2 text-xs font-medium text-text-muted">
            <span>{t("Até")}</span>
            <input
              type="date"
              value={ate}
              onChange={(e) => setAte(e.target.value)}
              className="rounded-md border border-border bg-surface-elevated/70 px-2.5 py-1.5 text-sm text-text tabular-nums transition-colors focus-visible:border-accent focus-visible:bg-surface focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring max-md:min-h-11"
            />
          </label>
        </div>

        <div className="flex flex-wrap items-center gap-3">
          {(consolidado?.excluidas_pessoais ?? 0) > 0 && (
            <span className="text-xs text-text-muted tabular-nums">
              {consolidado?.excluidas_pessoais} {t("carteira(s) pessoal(is) isolada(s)")}
            </span>
          )}
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={() => setModoPrivacidade((v) => !v)}
            data-testid="btn-modo-privacidade"
          >
            {modoPrivacidade ? <Eye size={16} aria-hidden /> : <EyeSlash size={16} aria-hidden />}
            {modoPrivacidade ? t("Mostrar valores") : t("Modo privacidade")}
          </Button>
        </div>
      </section>

      {/* Totais consolidados por moeda + Consumo de IA */}
      {blocosMoeda.map(([moeda, tot]) => (
        <section key={moeda} className="flex flex-col gap-3">
          <div className="flex items-baseline justify-between gap-2">
            <h2 className="text-sm font-semibold text-text tabular-nums">
              {t("Consolidado em")} {moeda}{" "}
              <span className="font-normal text-text-muted">
                ({tot.empresas_count} {t("empresa(s)")})
              </span>
            </h2>
          </div>

          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-5">
            <KpiMetricCard
              label={t("Saldo em Contas")}
              value={formatarPrivado(tot.saldo_contas_cents, moeda)}
              tone="default"
            />
            <KpiMetricCard
              label={t("Entradas Pagas")}
              value={formatarPrivado(tot.entradas_cents, moeda)}
              tone="success"
            />
            <KpiMetricCard
              label={t("Saídas Pagas")}
              value={formatarPrivado(tot.saidas_cents, moeda)}
              tone="warning"
            />
            <KpiMetricCard
              label={t("Resultado de Caixa")}
              value={formatarPrivado(tot.resultado_cents, moeda)}
              tone={tot.resultado_cents >= 0 ? "accent" : "error"}
              prominent
            />
            <KpiMetricCard
              label={t("Consumo IA Consolidado")}
              value={formatarPrivado(consolidado?.ia_total_usd_cents ?? 0, "USD")}
              tone="info"
            />
          </div>
        </section>
      ))}

      {/* Grade das Unidades de Negócio */}
      <section className="flex flex-col gap-3">
        <h2 className="text-base font-semibold tracking-tight text-text">
          {t("Unidades de Negócio Vinculadas")}
        </h2>

        {empresas.length === 0 ? (
          <p className="rounded-lg border border-dashed border-border bg-surface p-6 text-center text-sm text-text-muted">
            {t("Nenhuma empresa vinculada ainda. Vincule abaixo as organizações da Holding.")}
          </p>
        ) : (
          <div className="grid gap-4 md:grid-cols-2">
            {empresas.map((emp) => (
              <article
                key={emp.organization_id}
                className="flex flex-col justify-between gap-4 rounded-lg border border-border bg-surface p-4 shadow-xs"
                style={{ borderLeftWidth: "3px", borderLeftColor: emp.theme_hex }}
              >
                <div className="flex items-start justify-between gap-3">
                  <div className="min-w-0">
                    <div className="flex items-center gap-2 text-xs text-text-muted">
                      <span className="font-mono font-medium text-text-muted">
                        {emp.unit_code}
                      </span>
                      <span aria-hidden>·</span>
                      <span>{emp.currency}</span>
                    </div>
                    <h3 className="mt-0.5 truncate text-base font-semibold text-text">
                      {emp.unit_label}
                    </h3>
                    <p className="truncate text-xs text-text-muted">{emp.organization_name}</p>
                  </div>

                  <div className="flex shrink-0 items-center gap-1">
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      disabled={trocandoOrg}
                      onClick={() => {
                        void abrirUnidade(emp.organization_id);
                      }}
                    >
                      {t("Abrir financeiro")}
                      <ArrowRight size={14} aria-hidden />
                    </Button>
                    {podeVincular && (
                      <Button
                        type="button"
                        variant="ghost"
                        size="sm"
                        aria-label={t("Remover unidade da Holding")}
                        onClick={() =>
                          desvincularEmpresa.mutate({
                            holdingId: holdingAtivaId,
                            orgId: emp.organization_id,
                          })
                        }
                      >
                        <Trash size={14} aria-hidden />
                      </Button>
                    )}
                  </div>
                </div>

                <div className="grid grid-cols-2 gap-3 border-t border-border/70 pt-3 text-xs sm:grid-cols-4">
                  <div>
                    <span className="text-text-muted">{t("Saldo")}</span>
                    <p className="mt-0.5 text-sm font-semibold text-text tabular-nums">
                      {formatarPrivado(emp.saldo_contas_cents, emp.currency)}
                    </p>
                  </div>
                  <div>
                    <span className="text-text-muted">{t("Entradas")}</span>
                    <p className="mt-0.5 text-sm font-semibold text-[color:var(--color-success-fg)] tabular-nums">
                      {formatarPrivado(emp.entradas_cents, emp.currency)}
                    </p>
                  </div>
                  <div>
                    <span className="text-text-muted">{t("Resultado")}</span>
                    <p
                      className={`mt-0.5 text-sm font-semibold tabular-nums ${
                        emp.resultado_cents >= 0
                          ? "text-[color:var(--color-success-fg)]"
                          : "text-[color:var(--color-error-fg)]"
                      }`}
                    >
                      {formatarPrivado(emp.resultado_cents, emp.currency)}
                    </p>
                  </div>
                  <div>
                    <span className="text-text-muted">{t("Consumo IA")}</span>
                    <p className="mt-0.5 text-sm font-semibold text-text tabular-nums">
                      {formatarPrivado(emp.ia_cost_usd_cents, "USD")}
                    </p>
                  </div>
                </div>
              </article>
            ))}
          </div>
        )}
      </section>

      {/* Rankings Executivos */}
      {empresas.length > 1 && (
        <section className="grid gap-4 md:grid-cols-2">
          <div className="rounded-lg border border-border bg-surface p-4 shadow-xs">
            <h3 className="mb-3 border-b border-border/60 pb-2 text-sm font-semibold text-text">
              {t("Ranking de Entradas no Período")}
            </h3>
            <ol className="divide-y divide-border/50">
              {rankingReceita.map((emp, idx) => (
                <li
                  key={emp.organization_id}
                  className="flex items-center justify-between gap-3 py-2 text-sm first:pt-0 last:pb-0"
                >
                  <span className="min-w-0 truncate text-text">
                    <span className="mr-2 text-xs font-medium text-text-muted tabular-nums">
                      #{idx + 1}
                    </span>
                    {emp.unit_label}
                  </span>
                  <span className="shrink-0 font-medium text-text tabular-nums">
                    {formatarPrivado(emp.entradas_cents, emp.currency)}
                  </span>
                </li>
              ))}
            </ol>
          </div>

          <div className="rounded-lg border border-border bg-surface p-4 shadow-xs">
            <h3 className="mb-3 border-b border-border/60 pb-2 text-sm font-semibold text-text">
              {t("Ranking de Investimento em IA")}
            </h3>
            <ol className="divide-y divide-border/50">
              {rankingIa.map((emp, idx) => (
                <li
                  key={emp.organization_id}
                  className="flex items-center justify-between gap-3 py-2 text-sm first:pt-0 last:pb-0"
                >
                  <span className="min-w-0 truncate text-text">
                    <span className="mr-2 text-xs font-medium text-text-muted tabular-nums">
                      #{idx + 1}
                    </span>
                    {emp.unit_label}
                  </span>
                  <span className="shrink-0 font-medium text-text tabular-nums">
                    {formatarPrivado(emp.ia_cost_usd_cents, "USD")}
                  </span>
                </li>
              ))}
            </ol>
          </div>
        </section>
      )}

      {/* Formulário de vínculo de empresas (Admin) */}
      {podeVincular && (
        <section className="max-w-5xl rounded-lg border border-border bg-surface p-5 shadow-xs">
          <div className="mb-4 flex flex-wrap items-start justify-between gap-3 border-b border-border/60 pb-3">
            <div>
              <h3 className="text-sm font-semibold text-text">
                {t("Vincular ou Configurar Unidade")}
              </h3>
              <p className="text-xs text-text-muted">
                {t(
                  "Use o código oficial BIZ-004 (eLiving) ou personalize o identificador da unidade.",
                )}
              </p>
            </div>
            <div className="flex flex-wrap gap-1.5">
              {UNIDADES_HOLDING_PADRAO.map((preset) => (
                <Button
                  key={preset.unit_code}
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={() => aplicarPresetUnidade(preset.unit_code)}
                >
                  {preset.unit_code} · {preset.unit_label}
                </Button>
              ))}
            </div>
          </div>

          <form
            onSubmit={(e) => {
              e.preventDefault();
              vincularEmpresa.mutate(holdingAtivaId);
            }}
            className="grid gap-3.5 md:grid-cols-5"
          >
            <label className="flex flex-col gap-1 text-xs font-medium text-text-muted md:col-span-2">
              {t("Organização")}
              <select
                value={orgAlvo}
                onChange={(e) => setOrgAlvo(e.target.value)}
                className="rounded-md border border-border bg-surface-elevated/70 px-3 py-2 text-sm text-text transition-colors focus-visible:border-accent focus-visible:bg-surface focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring"
              >
                {(orgsAdministraveis.length > 0 ? orgsAdministraveis : organizacoes).map((o) => (
                  <option key={o.organization_id} value={o.organization_id}>
                    {o.organization_name}
                  </option>
                ))}
              </select>
            </label>

            <label className="flex flex-col gap-1 text-xs font-medium text-text-muted">
              {t("Código da unidade")}
              <input
                type="text"
                value={unitCode}
                onChange={(e) => setUnitCode(e.target.value)}
                required
                className="rounded-md border border-border bg-surface-elevated/70 px-3 py-2 text-sm text-text transition-colors focus-visible:border-accent focus-visible:bg-surface focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring"
              />
            </label>

            <label className="flex flex-col gap-1 text-xs font-medium text-text-muted">
              {t("Rótulo executivo")}
              <input
                type="text"
                value={unitLabel}
                onChange={(e) => setUnitLabel(e.target.value)}
                required
                className="rounded-md border border-border bg-surface-elevated/70 px-3 py-2 text-sm text-text transition-colors focus-visible:border-accent focus-visible:bg-surface focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring"
              />
            </label>

            <label className="flex flex-col gap-1 text-xs font-medium text-text-muted">
              {t("Cor de identificação")}
              <input
                type="color"
                value={themeHex}
                onChange={(e) => setThemeHex(e.target.value)}
                className="h-9 w-full cursor-pointer rounded-md border border-border bg-surface p-1 focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring"
              />
            </label>

            <label className="flex items-center gap-2 text-xs text-text-muted md:col-span-3">
              <input
                type="checkbox"
                checked={contextoPessoal}
                onChange={(e) => setContextoPessoal(e.target.checked)}
                className="size-4 rounded-sm border-border accent-accent"
              />
              {t(
                "Carteira pessoal (isolar e excluir automaticamente dos totais consolidados da Holding)",
              )}
            </label>

            <div className="flex items-center justify-end gap-3 md:col-span-2">
              <span className="text-xs text-text-muted tabular-nums">
                {vinculos.length} {t("vínculo(s) registrado(s)")}
              </span>
              <Button type="submit" size="sm" disabled={vincularEmpresa.isPending}>
                {t("Salvar vínculo")}
              </Button>
            </div>
          </form>
        </section>
      )}
    </div>
  );
}
