"use client";
/**
 * Lançamentos do período, incluindo os manuais, as vendas, os estornos e as recorrências.
 *
 * Até a rota existir, `financial_entries` só nascia da finalização de comanda, e
 * o cartão "Saiu" do relatório logo acima era zero para sempre: não havia como
 * registrar aluguel, material ou salário. Metade do financeiro existia.
 *
 * ⚠️ O BOTÃO DE APAGAR SÓ APARECE EM LANÇAMENTO PENDENTE E MANUAL, e isso
 * espelha a rota de propósito. Pago é história, e o que veio de comanda pertence
 * à comanda — mostrar o botão e deixar a recusa para o servidor ensinaria a
 * pessoa a tentar o que nunca vai funcionar.
 */
import Link from "next/link";
import { useRef, useState } from "react";

import { AvisoDaIntencao, resultadoDaFalha, useIntencaoDeCriacao } from "@/app/app/_components/useIntencaoDeCriacao";
import { useFocoDaConferencia } from "@/app/app/_components/useFocoDaConferencia";
import {
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { DataCivil } from "@/components/ui/data-civil";
import { useT } from "@/hooks/i18n/useT";
import { diaDeHojeLocal } from "@/lib/ai/pacing-knobs";
import { formatCents, parseReaisToCents } from "@/lib/money";

export type Lancamento = {
  id: string;
  vinculado_obrigacao?: boolean;
  account_plan_id?: string | null;
  competence_date?: string | null;
  due_date?: string | null;
  supplier_id?: string | null;
  direction: "in" | "out";
  amount_cents: number;
  /** A moeda da própria linha: o valor é escrito nela, nunca numa moeda fixa (#1531). */
  currency: string;
  description: string | null;
  entry_date: string;
  paid_at?: string | null;
  status: "pending" | "paid";
  origin: string;
};

export type Conta = { id: string; name: string; currency: string; is_active: boolean };
export type PlanoResumo = {
  id: string;
  code?: string | null;
  name: string;
  direction: "in" | "out";
};
export type FornecedorOpcao = { id: string; legal_name: string };

/**
 * O dia de HOJE no calendário de quem usa a tela (#2935) — a data que o campo
 * "data" do lançamento novo recebe. `toISOString()` dava o dia UTC, e depois das
 * 21h em Brasília o lançamento nascia com a data de AMANHÃ.
 */
export const hoje = () => diaDeHojeLocal();

export function ListaDeLancamentos({
  lancamentos,
  estadoLista = "pronta",
  onTentarNovamente,
  contas,
  planos = [],
  fornecedores = [],
  moeda,
  podeLancar,
  regimeDaClassificacao,
  onCriar,
  onPagar,
  onRemover,
  onClassificar,
}: {
  lancamentos: Lancamento[];
  estadoLista?: "carregando" | "erro" | "pronta";
  onTentarNovamente?: () => void;
  contas: Conta[];
  planos?: PlanoResumo[];
  fornecedores?: FornecedorOpcao[];
  /**
   * A moeda em que o valor é digitado (#3367): a da organização, que é a régua
   * do valor digitado. A linha que nasce daqui é GRAVADA nessa mesma moeda
   * (#3379) — a rota resolve `organizations.currency` no servidor. As linhas já
   * gravadas seguem a `currency` da própria linha (#1531).
   */
  moeda: string;
  podeLancar: boolean;
  regimeDaClassificacao?: "competencia" | "caixa";
  onCriar: (corpo: Record<string, unknown>, idempotencyKey: string) => void | Promise<unknown>;
  onPagar: (id: string) => void | Promise<unknown>;
  onRemover: (id: string) => void | Promise<unknown>;
  onClassificar?: (id: string, corpo: Record<string, unknown>) => void;
}) {
  const t = useT();
  const [descricao, setDescricao] = useState("");
  const [valor, setValor] = useState("");
  const [direcao, setDirecao] = useState<"in" | "out">("out");
  const [contaId, setContaId] = useState("");
  const [planoId, setPlanoId] = useState("");
  const [fornecedorId, setFornecedorId] = useState("");
  const [data, setData] = useState(hoje);
  const [competencia, setCompetencia] = useState("");
  const [vencimento, setVencimento] = useState("");
  const [jaPago, setJaPago] = useState(true);
  const [salvando, setSalvando] = useState(false);
  const gravando = useRef(false);
  const intencao = useIntencaoDeCriacao("lancamento", contaId);
  const { conferir } = intencao;
  const { aviso: avisoRef, envio: envioRef } = useFocoDaConferencia(conferir);
  const [confirmacao, setConfirmacao] = useState<{
    item: Lancamento;
    remover: boolean;
    origem: HTMLButtonElement;
  } | null>(null);
  const [executando, setExecutando] = useState(false);
  const emCurso = useRef(false);

  async function confirmar() {
    if (!confirmacao || emCurso.current) return;
    emCurso.current = true;
    setExecutando(true);
    try {
      const acao = confirmacao.remover ? onRemover : onPagar;
      await acao(confirmacao.item.id);
    } catch {
      // O onError da mutação já apresenta o erro da API. Não repetir a ação automaticamente.
    } finally {
      setConfirmacao(null);
      setExecutando(false);
      emCurso.current = false;
    }
  }

  const planosCompativeis = planos.filter((p) => p.direction === direcao);
  const nomeDoPlano = (id?: string | null) => {
    if (!id) return null;
    const achado = planos.find((p) => p.id === id);
    if (!achado) return null;
    return achado.code ? `${achado.code} · ${achado.name}` : achado.name;
  };
  const nomeDoFornecedor = (id?: string | null) => {
    if (!id) return null;
    return fornecedores.find((f) => f.id === id)?.legal_name ?? null;
  };

  // Digitado na moeda da organização, viram centavos aqui (#3367): em dólar
  // `1,300` é mil e trezentos, e em real continua um e trinta. `parseReaisToCents`
  // devolve null no que não é dinheiro, e o botão fica desabilitado — em vez de
  // mandar NaN para uma rota que escreve no extrato.
  const cents = parseReaisToCents(valor, moeda);
  const compativeis = contas.filter((c) => c.is_active && c.currency === moeda);
  const contaAtual = compativeis.some((c) => c.id === contaId);
  const pode =
    podeLancar && !salvando && !intencao.bloqueado && descricao.trim().length > 0 && cents !== null && contaAtual;

  const podeMovimentar = podeLancar && !regimeDaClassificacao;
  return (
    <section className="rounded-lg border border-border bg-surface p-4 shadow-xs">
      <h2 className="mb-3 border-b border-border/60 pb-2 text-sm font-semibold tracking-tight text-text">
        {regimeDaClassificacao ? t("Lançamentos sem plano de contas") : t("Lançamentos do período")}
      </h2>

      {podeMovimentar ? (
        <form
          inert={salvando}
          aria-busy={salvando}
          className="mb-4 grid gap-3 border-b border-border pb-4 sm:grid-cols-2 lg:grid-cols-4 xl:grid-cols-6"
          onSubmit={async (e) => {
            e.preventDefault();
            if (!pode || gravando.current) return;
            const envio = intencao.iniciar();
            if (!envio) return;
            gravando.current = true;
            setSalvando(true);
            try {
              await onCriar({
                account_id: contaId,
                direction: direcao,
                amount_cents: cents,
                description: descricao.trim(),
                entry_date: data,
                status: jaPago ? "paid" : "pending",
                ...(planoId ? { account_plan_id: planoId } : {}),
                ...(direcao === "out" && fornecedorId ? { supplier_id: fornecedorId } : {}),
                ...(competencia ? { competence_date: competencia } : {}),
                ...(vencimento ? { due_date: vencimento } : {}),
              }, envio.id);
              envio.concluir("liberar");
              setDescricao("");
              setValor("");
              setPlanoId("");
              setFornecedorId("");
              setCompetencia("");
              setVencimento("");
            } catch (erro) {
              envio.concluir(resultadoDaFalha(erro));
            } finally {
              gravando.current = false;
              setSalvando(false);
            }
          }}
        >
          <label className="flex flex-col gap-1 text-xs font-medium text-text-muted">
            {t("Tipo")}
            <select
              value={direcao}
              data-testid="lancamento-direcao"
              onChange={(e) => {
                const novaDirecao = e.target.value as "in" | "out";
                setDirecao(novaDirecao);
                setPlanoId("");
                if (novaDirecao === "in") setFornecedorId("");
              }}
              className="rounded-md border border-border bg-surface-elevated/70 px-2.5 py-2 text-sm text-text transition-colors focus-visible:border-accent focus-visible:bg-surface focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-hidden max-md:min-h-11"
            >
              <option value="out">{t("Saída")}</option>
              <option value="in">{t("Entrada")}</option>
            </select>
          </label>

          <label className="flex flex-col gap-1 text-xs font-medium text-text-muted">
            {t("Conta")} · {moeda}
            <select
              value={contaAtual ? contaId : ""}
              data-testid="lancamento-conta"
              onChange={(e) => setContaId(e.target.value)}
              className="rounded-md border border-border bg-surface-elevated/70 px-2.5 py-2 text-sm text-text transition-colors focus-visible:border-accent focus-visible:bg-surface focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-hidden max-md:min-h-11"
            >
              <option value="">{t("Escolha")}</option>
              {compativeis.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name}
                </option>
              ))}
            </select>
            {contas.length > 0 && compativeis.length === 0 && (
              <span role="status">{t("Nenhuma conta cadastrada.")} ({moeda})</span>
            )}
          </label>

          {planos.length > 0 ? (
            <label className="flex flex-col gap-1 text-xs font-medium text-text-muted sm:col-span-2">
              {t("Plano de contas")}
              <select
                value={planoId}
                data-testid="lancamento-plano"
                onChange={(e) => setPlanoId(e.target.value)}
                className="w-full min-w-0 rounded-md border border-border bg-surface-elevated/70 px-2.5 py-2 text-sm text-text transition-colors focus-visible:border-accent focus-visible:bg-surface focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-hidden max-md:min-h-11"
              >
                <option value="">{t("Sem plano (classificar depois)")}</option>
                {planosCompativeis.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.code ? `${p.code} · ${p.name}` : p.name}
                  </option>
                ))}
              </select>
            </label>
          ) : null}

          {direcao === "out" && fornecedores.length > 0 ? (
            <label className="flex flex-col gap-1 text-xs font-medium text-text-muted sm:col-span-2">
              {t("Fornecedor (opcional)")}
              <select
                value={fornecedorId}
                data-testid="lancamento-fornecedor"
                onChange={(e) => setFornecedorId(e.target.value)}
                className="w-full min-w-0 rounded-md border border-border bg-surface-elevated/70 px-2.5 py-2 text-sm text-text transition-colors focus-visible:border-accent focus-visible:bg-surface focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-hidden max-md:min-h-11"
              >
                <option value="">{t("Sem vínculo direto")}</option>
                {fornecedores.map((f) => (
                  <option key={f.id} value={f.id}>
                    {f.legal_name}
                  </option>
                ))}
              </select>
            </label>
          ) : null}

          <label className="flex flex-col gap-1 text-xs font-medium text-text-muted sm:col-span-2">
            {t("Descrição")}
            <input
              value={descricao}
              data-testid="lancamento-descricao"
              onChange={(e) => setDescricao(e.target.value)}
              className="rounded-md border border-border bg-surface-elevated/70 px-2.5 py-2 text-sm text-text transition-colors focus-visible:border-accent focus-visible:bg-surface focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-hidden max-md:min-h-11"
            />
          </label>

          <label className="flex flex-col gap-1 text-xs font-medium text-text-muted">
            {t("Valor")}
            <input
              value={valor}
              inputMode="decimal"
              placeholder="0,00"
              data-testid="lancamento-valor"
              onChange={(e) => setValor(e.target.value)}
              className="rounded-md border border-border bg-surface-elevated/70 px-2.5 py-2 text-right text-sm text-text tabular-nums transition-colors focus-visible:border-accent focus-visible:bg-surface focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-hidden max-md:min-h-11"
            />
          </label>

          <label className="flex flex-col gap-1 text-xs font-medium text-text-muted">
            {t("Data")}
            <input
              type="date"
              value={data}
              data-testid="lancamento-data"
              onChange={(e) => setData(e.target.value)}
              className="rounded-md border border-border bg-surface-elevated/70 px-2.5 py-2 text-sm text-text tabular-nums transition-colors focus-visible:border-accent focus-visible:bg-surface focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-hidden max-md:min-h-11"
            />
          </label>

          {planos.length > 0 ? (
            <>
              <label className="flex flex-col gap-1 text-xs font-medium text-text-muted">
                {t("Competência")}
                <input
                  type="date"
                  value={competencia}
                  data-testid="lancamento-competencia"
                  onChange={(e) => setCompetencia(e.target.value)}
                  className="rounded-md border border-border bg-surface-elevated/70 px-2.5 py-2 text-sm text-text tabular-nums transition-colors focus-visible:border-accent focus-visible:bg-surface focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-hidden max-md:min-h-11"
                />
              </label>

              <label className="flex flex-col gap-1 text-xs font-medium text-text-muted">
                {t("Vencimento")}
                <input
                  type="date"
                  value={vencimento}
                  data-testid="lancamento-vencimento"
                  onChange={(e) => setVencimento(e.target.value)}
                  className="rounded-md border border-border bg-surface-elevated/70 px-2.5 py-2 text-sm text-text tabular-nums transition-colors focus-visible:border-accent focus-visible:bg-surface focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-hidden max-md:min-h-11"
                />
              </label>
            </>
          ) : null}

          <div className="flex flex-wrap items-center justify-between gap-3 self-end sm:col-span-2">
            <label className="flex items-center gap-2 text-xs font-medium text-text-muted max-md:min-h-11">
              <input
                type="checkbox"
                checked={jaPago}
                data-testid="lancamento-ja-pago"
                onChange={(e) => setJaPago(e.target.checked)}
                className="size-4 rounded-sm border-border accent-accent"
              />
              {t("Já pago")}
            </label>

            <Button ref={envioRef} type="submit" disabled={!pode} data-testid="incluir-lancamento">
              {salvando ? t("Aguarde…") : t("Lançar")}
            </Button>
          </div>
          {conferir ? (
            <div ref={avisoRef} tabIndex={-1} role="alert" className="col-span-full flex flex-wrap items-center gap-3 text-sm text-destructive">
              {t("Não foi possível confirmar a gravação. Confira os lançamentos antes de repetir.")}
              <Button type="button" variant="outline" disabled={estadoLista !== "pronta"} onClick={intencao.confirmar}>
                {t("Conferi a lista")}
              </Button>
            </div>
          ) : null}
          <AvisoDaIntencao controle={intencao} />
        </form>
      ) : null}

      {estadoLista === "erro" ? (
        <div
          role="alert"
          className="flex flex-wrap items-center justify-between gap-3 py-3 text-sm text-[color:var(--color-error-fg)]"
        >
          <p>{t("Não foi possível carregar os dados.")}</p>
          <Button type="button" variant="outline" onClick={onTentarNovamente}>
            {t("Tentar novamente")}
          </Button>
        </div>
      ) : estadoLista === "carregando" ? (
        <p role="status" className="py-4 text-center text-sm text-text-muted">
          {t("Carregando dados…")}
        </p>
      ) : lancamentos.length === 0 ? (
        <p className="py-4 text-center text-sm text-text-muted">
          {regimeDaClassificacao ? t("Nenhuma pendência para classificar neste período.") : t("Nenhum lançamento no período.")}
        </p>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full text-sm max-md:block">
            <thead className="max-md:hidden">
              <tr className="border-b border-border text-left text-xs font-medium text-text-muted">
                <th scope="col" className="pr-3 pb-2">
                  {t("Data")}
                </th>
                <th scope="col" className="pr-3 pb-2">
                  {t("Descrição")}
                </th>
                <th scope="col" className="pr-3 pb-2 text-right">
                  {t("Valor")}
                </th>
                <th scope="col" className="pr-3 pb-2 text-right">
                  {t("Situação")}
                </th>
                {podeMovimentar ? (
                  <th scope="col" className="pb-2 text-right">
                    {t("Ações")}
                  </th>
                ) : null}
              </tr>
            </thead>
            <tbody className="max-md:block">
              {lancamentos.map((l) => (
                <tr
                  key={l.id}
                  className="border-b border-border/50 transition-colors last:border-b-0 hover:bg-surface-elevated/40 max-md:flex max-md:flex-wrap max-md:items-center max-md:gap-x-3 max-md:py-2"
                >
                  <td className="py-2 pr-3 whitespace-nowrap text-text-muted tabular-nums">
                    <DataCivil valor={regimeDaClassificacao === "caixa"
                      ? (l.paid_at?.slice(0, 10) || l.entry_date)
                      : regimeDaClassificacao === "competencia" ? (l.competence_date || l.entry_date) : l.entry_date} />
                  </td>
                  <td className="py-2 pr-3 max-md:order-first max-md:basis-full">
                    <span className="font-medium text-text">{l.description ?? "—"}</span>
                    {l.origin !== "manual" ? (
                      <span className="ml-2 text-xs text-text-muted">
                        {l.origin === "recurring"
                          ? t("recorrente")
                          : l.origin === "reversal"
                            ? t("estorno")
                            : l.origin === "sale"
                              ? t("de comanda")
                              : t("automático")}
                      </span>
                    ) : null}
                    {nomeDoFornecedor(l.supplier_id) ? (
                      <span className="ml-2 text-xs text-text-muted">
                        · {nomeDoFornecedor(l.supplier_id)}
                      </span>
                    ) : null}
                    {nomeDoPlano(l.account_plan_id) ? (
                      <span className="ml-2 text-xs text-text-muted">
                        · {nomeDoPlano(l.account_plan_id)}
                      </span>
                    ) : podeLancar &&
                      onClassificar &&
                      planos.length > 0 &&
                      !l.vinculado_obrigacao ? (
                      <select
                        aria-label={t("Classificar plano de contas")}
                        value=""
                        onChange={(e) => {
                          if (e.target.value) {
                            onClassificar(l.id, { account_plan_id: e.target.value });
                          }
                        }}
                        className="ml-2 rounded-md border border-border bg-surface-elevated px-2 py-0.5 text-xs text-text-muted transition-colors focus-visible:border-accent focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-hidden"
                      >
                        <option value="">{t("+ Plano de contas")}</option>
                        {planos
                          .filter((p) => p.direction === l.direction)
                          .map((p) => (
                            <option key={p.id} value={p.id}>
                              {p.code ? `${p.code} · ${p.name}` : p.name}
                            </option>
                          ))}
                      </select>
                    ) : null}
                  </td>
                  <td
                    className={`py-2 pr-3 text-right font-medium whitespace-nowrap tabular-nums ${
                      l.direction === "in" ? "text-[color:var(--color-success-fg)]" : "text-text"
                    }`}
                  >
                    {l.direction === "out" ? "-" : "+"}
                    {formatCents(l.amount_cents, l.currency)}
                  </td>
                  <td className="py-2 pr-3 text-right text-xs whitespace-nowrap text-text-muted">
                    {l.status === "paid" ? t("pago") : t("pendente")}
                  </td>
                  {podeMovimentar ? (
                    <td className="py-2 text-right whitespace-nowrap max-md:ml-auto md:w-24">
                      {l.status === "pending" && l.vinculado_obrigacao ? (
                        <Link
                          className="inline-flex min-h-11 items-center rounded-sm text-xs font-medium whitespace-normal text-accent hover:underline focus-visible:ring-2 focus-visible:ring-ring"
                          href="/app/operacoes?aba=obrigacoes"
                        >
                          {t("Obrigações e Impostos")}
                        </Link>
                      ) : l.status === "pending" ? (
                        <div className="inline-flex items-center justify-end">
                          <button
                            type="button"
                            onClick={(e) =>
                              setConfirmacao({ item: l, remover: false, origem: e.currentTarget })
                            }
                            className="rounded-sm text-xs font-medium text-accent transition-colors hover:underline focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-hidden max-md:inline-flex max-md:min-h-11 max-md:min-w-11 max-md:items-center max-md:justify-center"
                            data-testid={`pagar-${l.id}`}
                          >
                            {t("Pagar")}
                          </button>
                          {l.origin === "manual" ? (
                            <button
                              type="button"
                              aria-label={t("Remover lançamento")}
                              onClick={(e) =>
                                setConfirmacao({ item: l, remover: true, origem: e.currentTarget })
                              }
                              className="ml-2 rounded-sm px-1 text-text-muted transition-colors hover:text-[color:var(--color-error-fg)] focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-hidden max-md:inline-flex max-md:min-h-11 max-md:min-w-11 max-md:items-center max-md:justify-center"
                            >
                              ×
                            </button>
                          ) : null}
                        </div>
                      ) : null}
                    </td>
                  ) : null}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {confirmacao ? (
        <AlertDialog
          open
          onOpenChange={(aberto) => {
            if (!aberto && !emCurso.current) setConfirmacao(null);
          }}
        >
          <AlertDialogContent
            onCloseAutoFocus={(event) => {
              if (confirmacao.origem.isConnected) {
                event.preventDefault();
                confirmacao.origem.focus();
              }
            }}
          >
            <AlertDialogHeader>
              <AlertDialogTitle>
                {confirmacao.remover ? t("Confirmar remoção") : t("Pagar no caixa")}
              </AlertDialogTitle>
              <AlertDialogDescription className="break-words">
                {confirmacao.item.description ?? "—"} · <DataCivil valor={confirmacao.item.entry_date} /> ·{" "}
                {formatCents(confirmacao.item.amount_cents, confirmacao.item.currency)}
                {confirmacao.remover ? ` · ${t("Esta ação não pode ser desfeita.")}` : null}
              </AlertDialogDescription>
            </AlertDialogHeader>
            <AlertDialogFooter>
              <AlertDialogCancel disabled={executando}>{t("Cancelar")}</AlertDialogCancel>
              <Button
                type="button"
                variant={confirmacao.remover ? "destructive" : "primary"}
                disabled={executando}
                onClick={() => void confirmar()}
              >
                {executando ? t("Aguarde…") : confirmacao.remover ? t("Remover") : t("Confirmar")}
              </Button>
            </AlertDialogFooter>
          </AlertDialogContent>
        </AlertDialog>
      ) : null}
    </section>
  );
}
