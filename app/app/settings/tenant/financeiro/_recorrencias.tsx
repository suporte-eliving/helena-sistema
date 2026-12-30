"use client";
/**
 * OS LANÇAMENTOS QUE SE REPETEM.
 *
 * Aluguel, internet, contador. Sem isto a saída era lançar à mão todo mês — a
 * que se esquece em fevereiro e faz o relatório do mês parecer melhor do que foi.
 *
 * ⚠️ A TELA DIZ QUE NASCE PENDENTE, e não é detalhe de implementação: quem
 * cadastra um aluguel precisa saber que o sistema vai abrir a conta a pagar, não
 * dar a conta por paga. Sem essa frase, o saldo do mês pareceria errado e a
 * pessoa desconfiaria do número, que é pior do que desconfiar da frase.
 */
import { useRef, useState } from "react";

import { Button } from "@/components/ui/button";
import { useMoedaDaOrgAtiva } from "@/hooks/auth/AuthProvider";
import { useT } from "@/hooks/i18n/useT";
import { MOEDA_PADRAO, formatCents, parseReaisToCents } from "@/lib/money";

export type Recorrencia = {
  id: string;
  name: string;
  account_id: string;
  account_plan_id?: string | null;
  supplier_id?: string | null;
  direction: "in" | "out";
  amount_cents: number;
  /** A moeda da própria linha: o valor é escrito nela, nunca numa moeda fixa (#1531). */
  currency: string;
  day_of_month: number;
};

export type ContaDoCatalogo = {
  id: string;
  name: string;
  currency?: string;
  is_active?: boolean;
};
export type PlanoDoCatalogo = {
  id: string;
  code?: string | null;
  name: string;
  direction: "in" | "out";
};

export function Recorrencias({
  recorrencias,
  contas,
  planos = [],
  podeEditar,
  carregando,
  carregandoContas,
  erroLista,
  erroContas,
  repetindo,
  onRepetir,
  onCriar,
  onEditar,
  onInativar,
}: {
  recorrencias: Recorrencia[];
  contas: ContaDoCatalogo[];
  planos?: PlanoDoCatalogo[];
  podeEditar: boolean;
  carregando: boolean;
  carregandoContas?: boolean;
  erroLista?: boolean;
  erroContas?: boolean;
  repetindo?: boolean;
  onRepetir?: () => void;
  onCriar: (corpo: Record<string, unknown>) => Promise<unknown> | void;
  /** #2641: editar sem desativar-e-recriar — o corpo é o mesmo da criação. */
  onEditar: (
    id: string,
    corpo: Record<string, unknown>,
    aoSalvar: () => void,
  ) => Promise<unknown> | void;
  onInativar: (id: string) => void;
}) {
  const t = useT();
  const [nome, setNome] = useState("");
  const [valor, setValor] = useState("");
  const [dia, setDia] = useState("5");
  const [direcao, setDirecao] = useState<"in" | "out">("out");
  const [contaId, setContaId] = useState("");
  const [planoId, setPlanoId] = useState("");
  const [tinhaPlano, setTinhaPlano] = useState(false);
  const [edicao, setEdicao] = useState<Pick<Recorrencia, "id" | "currency"> | null>(null);
  const editandoId = edicao?.id;
  const [salvando, setSalvando] = useState(false);
  const envioEmCurso = useRef(false);
  const versaoDoFormulario = useRef(0);

  const limpar = () => {
    setNome("");
    setValor("");
    setDia("5");
    setDirecao("out");
    setContaId("");
    setPlanoId("");
    setTinhaPlano(false);
    setEdicao(null);
  };

  async function salvar(corpo: Record<string, unknown>) {
    if (envioEmCurso.current) return;
    envioEmCurso.current = true;
    setSalvando(true);
    const enviada = versaoDoFormulario.current;
    const aoSalvar = () => {
      // O usuário pode já estar preenchendo outro valor.
      if (versaoDoFormulario.current === enviada) limpar();
    };
    try {
      const resposta = editandoId
        ? onEditar(editandoId, corpo, aoSalvar)
        : onCriar(corpo);
      if (resposta) {
        await resposta;
        if (!editandoId) aoSalvar();
      }
    } catch {
      // O onError da mutação exibe a recusa. Preserve o rascunho para nova tentativa.
    } finally {
      envioEmCurso.current = false;
      setSalvando(false);
    }
  }

  // O servidor escolhe a moeda da empresa na criação. Na edição vale a do
  // molde, mesmo se a empresa já mudou de moeda ou a lista está em recarga.
  const moedaDaEmpresa = useMoedaDaOrgAtiva();
  const moeda = edicao?.currency ?? moedaDaEmpresa ?? MOEDA_PADRAO;
  // O catálogo fornece a moeda. Chamadores antigos podem passar uma lista já filtrada.
  const compativeis = contas.filter(
    (c) => c.is_active !== false && (c.currency === undefined || c.currency === moeda),
  );
  const contaValida = compativeis.some((c) => c.id === contaId);
  const indisponivel = carregandoContas || erroContas;
  const cents = parseReaisToCents(valor, moeda);
  const diaNumero = Number(dia);
  const diaValido = Number.isInteger(diaNumero) && diaNumero >= 1 && diaNumero <= 31;
  const pode =
    !indisponivel && contaValida && nome.trim().length >= 2 && cents !== null && cents > 0 && diaValido;

  return (
    <section className="space-y-3 rounded-xl border border-border bg-surface p-5">
      <h2 className="text-base font-semibold">{t("Todo mês")}</h2>
      <p className="text-sm text-text-muted">
        {t("Programe entradas e saídas mensais.")}
      </p>
      <p className="text-xs text-text-muted">
        {t(
          "Cada lançamento fica pendente até a confirmação no caixa. Desativar a recorrência preserva o histórico.",
        )}
      </p>

      {erroLista || (podeEditar && erroContas) ? (
        <div role="alert" className="space-y-1 text-sm">
          {erroLista && <p>{t("Não foi possível carregar os lançamentos recorrentes.")}</p>}
          {podeEditar && erroContas && <p>{t("Não foi possível carregar as contas financeiras.")}</p>}
          <Button variant="outline" disabled={repetindo} onClick={onRepetir}>
            {t("Tentar novamente")}
          </Button>
        </div>
      ) : null}

      {podeEditar ? (
        <div
          className="flex flex-wrap items-end gap-2"
          onChangeCapture={() => {
            versaoDoFormulario.current += 1;
          }}
        >
          <input
            aria-label={t("Nome do lançamento")}
            className="min-h-11 rounded-md border border-input bg-background px-3 py-2 text-sm text-foreground focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring"
            placeholder={t("Ex.: Aluguel")}
            value={nome}
            onChange={(e) => setNome(e.target.value)}
          />

          <select
            aria-label={t("Entrada ou saída")}
            className="min-h-11 rounded-md border border-input bg-background px-3 py-2 text-sm text-foreground focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring"
            value={direcao}
            onChange={(e) => {
              setDirecao(e.target.value as "in" | "out");
              setPlanoId("");
            }}
          >
            <option value="out">{t("Saída")}</option>
            <option value="in">{t("Entrada")}</option>
          </select>

          <select
            aria-label={t("Conta")}
            className="min-h-11 rounded-md border border-input bg-background px-3 py-2 text-sm text-foreground focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring"
            value={contaValida ? contaId : ""}
            disabled={indisponivel || compativeis.length === 0}
            onChange={(e) => setContaId(e.target.value)}
          >
            <option value="">{carregandoContas ? t("Carregando...") : t("Escolha a conta")}</option>
            {compativeis.map((c) => (
              <option key={c.id} value={c.id}>
                {c.name} ({moeda})
              </option>
            ))}
          </select>

          {planos.length > 0 ? (
            <select
              aria-label={t("Plano de contas")}
              className="min-h-11 rounded-md border border-input bg-background px-3 py-2 text-sm text-foreground focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring"
              value={planoId}
              onChange={(e) => setPlanoId(e.target.value)}
            >
              <option value="">{t("Plano de contas (opcional)")}</option>
              {planos
                .filter((p) => p.direction === direcao)
                .map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.code ? `${p.code} · ${p.name}` : p.name}
                  </option>
                ))}
            </select>
          ) : null}

          <label className="flex flex-col gap-1 text-xs text-text-muted">
            {t("Valor")} ({moeda})
            <input
              aria-label={t("Valor")}
              className="min-h-11 w-28 rounded-md border border-input bg-background px-3 py-2 text-sm tabular-nums text-foreground focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring"
              placeholder="0,00"
              inputMode="decimal"
              value={valor}
              onChange={(e) => setValor(e.target.value)}
            />
          </label>

          <label className="flex flex-col gap-1 text-xs text-text-muted">
            {t("Dia do mês")}
            <input
              className="min-h-11 w-20 rounded-md border border-input bg-background px-3 py-2 text-sm tabular-nums text-foreground focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring"
              inputMode="numeric"
              value={dia}
              onChange={(e) => setDia(e.target.value)}
            />
          </label>

          <Button
            className="min-h-11"
            disabled={!pode || salvando}
            aria-busy={salvando}
            onClick={() => {
              const corpo: Record<string, unknown> = {
                name: nome.trim(),
                account_id: contaId,
                direction: direcao,
                amount_cents: cents,
                day_of_month: diaNumero,
                ...(planoId
                  ? { account_plan_id: planoId }
                  : editandoId && tinhaPlano
                    ? { account_plan_id: null }
                    : {}),
              };
              void salvar(corpo);
            }}
          >
            {salvando ? t("Salvando...") : editandoId ? t("Salvar") : t("Adicionar")}
          </Button>
          {editandoId ? (
            <Button variant="ghost" className="min-h-11" disabled={salvando} onClick={limpar}>
              {t("Cancelar")}
            </Button>
          ) : null}

          {!indisponivel && (compativeis.length === 0 || (contaId && !contaValida)) ? (
            <p className="w-full text-sm" role="status">
              {compativeis.length === 0
                ? t("Nenhuma conta ativa nesta moeda.")
                : t("Escolha uma conta ativa na moeda do lançamento.")}{" "}
              ({moeda})
            </p>
          ) : null}
          {/*
            O aviso do dia 31 aparece só quando alguém escolhe um dia que não
            existe em todo mês. Dizer isso sempre seria ruído; dizer na hora
            evita a dúvida de "vai pular fevereiro?".
          */}
          {diaValido && diaNumero > 28 ? (
            <p className="w-full text-xs text-text-muted">
              {t("Nos meses mais curtos, cai no último dia do mês.")}
            </p>
          ) : null}
        </div>
      ) : null}

      {carregando ? (
        <p className="text-sm text-text-muted">{t("Carregando...")}</p>
      ) : recorrencias.length === 0 ? (
        erroLista ? null : <p className="text-sm text-text-muted">{t("Nenhum lançamento recorrente.")}</p>
      ) : (
        <ul className="divide-y divide-border">
          {recorrencias.map((r) => (
            <li
              key={r.id}
              className="flex flex-wrap items-center justify-between gap-2 py-2 text-sm first:pt-0 last:pb-0"
            >
              <span className="tabular-nums">
                {r.name} · {r.direction === "out" ? t("Saída") : t("Entrada")} ·{" "}
                {formatCents(r.amount_cents, r.currency)} · {t("dia")} {r.day_of_month}
              </span>
              {podeEditar ? (
                <span className="flex items-center gap-1">
                  <Button
                    variant="ghost"
                    className="min-h-11"
                    disabled={salvando}
                    onClick={() => {
                      // Preenche o MESMO formulário da criação com o
                      // lançamento escolhido; o Salvar manda o PATCH (#2641).
                      setNome(r.name);
                      setDirecao(r.direction);
                      setContaId(r.account_id);
                      setPlanoId(r.account_plan_id ?? "");
                      setTinhaPlano(Boolean(r.account_plan_id));
                      setValor((r.amount_cents / 100).toFixed(2).replace(".", ","));
                      setDia(String(r.day_of_month));
                      setEdicao({ id: r.id, currency: r.currency });
                    }}
                  >
                    {t("Editar")}
                  </Button>
                  <button
                    type="button"
                    aria-label={t("Desativar recorrência")}
                    disabled={salvando}
                    onClick={() => onInativar(r.id)}
                    className="inline-flex min-h-9 items-center justify-center rounded-md px-2 text-xs font-medium text-text-muted transition-colors hover:bg-muted hover:text-text focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring"
                  >
                    {t("Desativar")}
                  </button>
                </span>
              ) : null}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
