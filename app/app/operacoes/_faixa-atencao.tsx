"use client";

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
      className="flex flex-col gap-3 rounded-lg border border-border bg-surface-elevated/60 p-4"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h2 className="text-sm font-semibold">{t("Faixa de Atenção Imediata")}</h2>
          <p className="text-xs text-text-muted">
            {t("Prazos fiscais, renovações contratuais, licenças e entregas que pedem ação.")}
          </p>
        </div>
        <span
          className={`rounded-full px-2.5 py-0.5 text-xs font-medium tabular-nums ${
            atencao.total_alertas > 0
              ? "bg-amber-500/15 text-amber-600 dark:text-amber-400"
              : "bg-emerald-500/15 text-emerald-600 dark:text-emerald-400"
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
          className="flex flex-col items-start gap-1 rounded-md border border-border bg-surface p-3 text-left transition-colors hover:border-accent"
        >
          <span className="text-xs text-text-muted">{t("Obrigações e Impostos")}</span>
          <span className="text-lg font-semibold tabular-nums">
            {atencao.obrigacoes_vencidas + atencao.obrigacoes_proximos_7d}
          </span>
          <span className="text-xs text-text-muted">
            {atencao.obrigacoes_vencidas} {t("vencida(s)")} · {atencao.obrigacoes_proximos_7d}{" "}
            {t("em 7 dias")}
          </span>
        </button>

        <button
          type="button"
          onClick={() => onSelecionarAba("contratos")}
          className="flex flex-col items-start gap-1 rounded-md border border-border bg-surface p-3 text-left transition-colors hover:border-accent"
        >
          <span className="text-xs text-text-muted">{t("Contratos em Renovação")}</span>
          <span className="text-lg font-semibold tabular-nums">{atencao.contratos_renovacao}</span>
          <span className="text-xs text-text-muted">{t("Dentro do prazo de aviso prévio")}</span>
        </button>

        <button
          type="button"
          onClick={() => onSelecionarAba("ativos")}
          className="flex flex-col items-start gap-1 rounded-md border border-border bg-surface p-3 text-left transition-colors hover:border-accent"
        >
          <span className="text-xs text-text-muted">{t("Licenças e Domínios (15d)")}</span>
          <span className="text-lg font-semibold tabular-nums">{atencao.ativos_expirando_15d}</span>
          <span className="text-xs text-text-muted">{t("Expirando nos próximos 15 dias")}</span>
        </button>

        <button
          type="button"
          onClick={() => onSelecionarAba("entregas")}
          className="flex flex-col items-start gap-1 rounded-md border border-border bg-surface p-3 text-left transition-colors hover:border-accent"
        >
          <span className="text-xs text-text-muted">{t("Entregas em Atraso")}</span>
          <span className="text-lg font-semibold tabular-nums">{atencao.entregas_atrasadas}</span>
          <span className="text-xs text-text-muted">{t("Pendentes além do prazo")}</span>
        </button>
      </div>

      {atencao.itens_criticos.length > 0 ? (
        <div className="flex flex-wrap gap-2 pt-1">
          {atencao.itens_criticos.slice(0, 6).map((item) => (
            <button
              key={`${item.aba}-${item.id}`}
              type="button"
              onClick={() => onSelecionarAba(item.aba)}
              className={`inline-flex items-center gap-1.5 rounded-md border px-2.5 py-1 text-xs transition-colors ${
                item.severidade === "critico"
                  ? "border-red-500/30 bg-red-500/10 text-red-600 dark:text-red-400"
                  : "border-amber-500/30 bg-amber-500/10 text-amber-700 dark:text-amber-300"
              }`}
            >
              <span className="font-medium">{item.titulo}</span>
              <span className="tabular-nums opacity-80">({item.data_referencia})</span>
            </button>
          ))}
        </div>
      ) : null}
    </section>
  );
}

