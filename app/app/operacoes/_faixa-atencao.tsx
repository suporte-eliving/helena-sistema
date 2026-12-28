"use client";

import { DataCivil } from "@/components/ui/data-civil";
import { useT } from "@/hooks/i18n/useT";
import type { ResumoAtencaoOperacional } from "@/lib/operacoes/schemas";

export type AbaOperacional =
  | "fornecedores"
  | "obrigacoes"
  | "contratos"
  | "ativos"
  | "entregas"
  | "societario";

export function FaixaAtencaoOperacional({
  atencao,
  onSelecionarAba,
}: {
  atencao: ResumoAtencaoOperacional;
  onSelecionarAba: (aba: AbaOperacional) => void;
}) {
  const t = useT();

  return (
    <section
      data-testid="faixa-atencao-operacional"
      className="flex flex-col gap-3"
    >
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <div>
          <h2 className="text-sm font-semibold text-text">{t("Faixa de Atenção Imediata")}</h2>
          <p className="text-xs text-text-muted">
            {t("Prazos fiscais, renovações contratuais, licenças e entregas que pedem ação.")}
          </p>
        </div>
        <span
          className={`rounded-md px-2.5 py-1 text-xs font-medium tabular-nums ${
            atencao.total_alertas > 0
              ? "bg-[color:var(--color-warning-bg)] text-[color:var(--color-warning-fg)]"
              : "bg-[color:var(--color-success-bg)] text-[color:var(--color-success-fg)]"
          }`}
        >
          {atencao.total_alertas > 0
            ? `${atencao.total_alertas} ${t("alerta(s) ativo(s)")}`
            : t("Operação em dia")}
        </span>
      </div>

      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <button
          type="button"
          onClick={() => onSelecionarAba("obrigacoes")}
          className="flex flex-col items-start justify-between gap-1.5 rounded-lg border border-border bg-surface p-4 text-left shadow-xs transition-[border-color,background-color,transform] duration-150 ease-out hover:border-border-strong hover:bg-surface-elevated/40 active:scale-[0.98] focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring"
        >
          <span className="text-xs font-medium text-text-muted">{t("Obrigações e Impostos")}</span>
          <span
            className={`text-xl font-semibold tracking-tight tabular-nums ${
              atencao.obrigacoes_vencidas > 0 ? "text-[color:var(--color-error-fg)]" : "text-text"
            }`}
          >
            {atencao.obrigacoes_vencidas + atencao.obrigacoes_proximos_7d}
          </span>
          <span className="text-xs text-text-muted tabular-nums">
            {atencao.obrigacoes_vencidas} {t("vencida(s)")} · {atencao.obrigacoes_proximos_7d}{" "}
            {t("em 7 dias")}
          </span>
        </button>

        <button
          type="button"
          onClick={() => onSelecionarAba("contratos")}
          className="flex flex-col items-start justify-between gap-1.5 rounded-lg border border-border bg-surface p-4 text-left shadow-xs transition-[border-color,background-color,transform] duration-150 ease-out hover:border-border-strong hover:bg-surface-elevated/40 active:scale-[0.98] focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring"
        >
          <span className="text-xs font-medium text-text-muted">
            {t("Contratos em Renovação")}
          </span>
          <span className="text-xl font-semibold tracking-tight text-text tabular-nums">
            {atencao.contratos_renovacao}
          </span>
          <span className="text-xs text-text-muted">{t("Dentro do prazo de aviso prévio")}</span>
        </button>

        <button
          type="button"
          onClick={() => onSelecionarAba("ativos")}
          className="flex flex-col items-start justify-between gap-1.5 rounded-lg border border-border bg-surface p-4 text-left shadow-xs transition-[border-color,background-color,transform] duration-150 ease-out hover:border-border-strong hover:bg-surface-elevated/40 active:scale-[0.98] focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring"
        >
          <span className="text-xs font-medium text-text-muted">
            {t("Licenças e Domínios (15d)")}
          </span>
          <span className="text-xl font-semibold tracking-tight text-text tabular-nums">
            {atencao.ativos_expirando_15d}
          </span>
          <span className="text-xs text-text-muted">{t("Expirando nos próximos 15 dias")}</span>
        </button>

        <button
          type="button"
          onClick={() => onSelecionarAba("entregas")}
          className="flex flex-col items-start justify-between gap-1.5 rounded-lg border border-border bg-surface p-4 text-left shadow-xs transition-[border-color,background-color,transform] duration-150 ease-out hover:border-border-strong hover:bg-surface-elevated/40 active:scale-[0.98] focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring"
        >
          <span className="text-xs font-medium text-text-muted">{t("Entregas em Atraso")}</span>
          <span
            className={`text-xl font-semibold tracking-tight tabular-nums ${
              atencao.entregas_atrasadas > 0 ? "text-[color:var(--color-warning-fg)]" : "text-text"
            }`}
          >
            {atencao.entregas_atrasadas}
          </span>
          <span className="text-xs text-text-muted">{t("Pendentes além do prazo")}</span>
        </button>
      </div>

      {atencao.itens_criticos.length > 0 ? (
        <div className="flex flex-wrap gap-2">
          {atencao.itens_criticos.slice(0, 6).map((item) => (
            <button
              key={`${item.aba}-${item.id}`}
              type="button"
              onClick={() => onSelecionarAba(item.aba)}
              className={`inline-flex items-center gap-1.5 rounded-md border px-2.5 py-1 text-xs transition-[opacity,transform] duration-150 ease-out hover:opacity-90 active:scale-[0.98] focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring ${
                item.severidade === "critico"
                  ? "border-[color:var(--color-error)]/30 bg-[color:var(--color-error-bg)] text-[color:var(--color-error-fg)]"
                  : "border-[color:var(--color-warning)]/30 bg-[color:var(--color-warning-bg)] text-[color:var(--color-warning-fg)]"
              }`}
            >
              <span className="font-medium">{item.titulo}</span>
              <span className="tabular-nums opacity-85">(<DataCivil valor={item.data_referencia} />)</span>
            </button>
          ))}
        </div>
      ) : null}
    </section>
  );
}

