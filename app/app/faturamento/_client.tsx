"use client";
/**
 * O faturamento na tela.
 *
 * ⚠️ NENHUM NÚMERO É CALCULADO AQUI. Todos vêm prontos de
 * `fn_relatorio_financeiro`, e isso é o desenho: somar na tela o que a API
 * devolve paginado é como um relatório passa a mentir sem ninguém perceber. Esta
 * tela formata e dispõe; ela não faz conta.
 *
 * A única exceção é a porcentagem de cada forma de pagamento sobre o faturado, e
 * ela é uma razão entre dois números que já vieram somados — não uma segunda
 * apuração dos mesmos dados.
 *
 * ⚠️ MOEDAS DIFERENTES NÃO SE SOMAM (#1531). Com lançamentos ou comandas em mais
 * de uma moeda no período, cada moeda ganha o seu bloco — cartões, ticket
 * médio e listas —, com os números que o relatório já devolve separados em
 * `por_moeda`. A ordem dos blocos é a única decisão da tela, e ela não é uma
 * conta: a moeda da organização primeiro, as demais em ordem alfabética.
 */
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import Link from "next/link";
import { Fragment, useState } from "react";
import { z } from "zod";
import {
  Bar,
  BarChart,
  CartesianGrid,
  Cell,
  Pie,
  PieChart,
  ReferenceLine,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";

import {
  CHART_AXIS_TICK,
  CHART_COLORS,
  CHART_CURSOR_BAR,
  CHART_GRID_PROPS,
  ChartCard,
  ChartTooltip,
  corDaSerie,
} from "@/components/charts";
import { avisarFalhaDeCriacao } from "@/app/app/_components/useIntencaoDeCriacao";
import { showApiError } from "@/components/feedback/ApiErrorToast";
import { Button } from "@/components/ui/button";
import { useT } from "@/hooks/i18n/useT";
import { diaDeHojeLocal } from "@/lib/ai/pacing-knobs";
import { caminhoDosLancamentos, erroDoPeriodo, type PendenciasDre } from "@/lib/financeiro/gerencial";
import { apiDoFaturamento } from "./_api";
import { rotuloDoContato } from "@/lib/contacts/rotulo-do-contato";
import { formatCents } from "@/lib/money";
import { CalendarBlank, Gear } from "@/lib/ui/icons";

import { AbaDreGerencial } from "./_dre";
import { AbaFluxoProjetado } from "./_fluxo-projetado";
import { AbaGatewaysPagamento } from "./_gateways-pagamento";
import {
  ListaDeLancamentos,
  type Conta,
  type FornecedorOpcao,
  type Lancamento,
  type PlanoResumo,
} from "./_lancamentos";
import { AbaOrcamento } from "./_orcamento";
import { rotuloDoMembro } from "@/lib/users/rotulo-do-atendente";

type Forma = { nome: string; quantidade: number; total_cents: number };
type Profissional = { attendant_user_id: string | null; itens: number; comissao_cents: number };
type Servico = { nome: string; quantidade: number; total_cents: number };
type Cliente = { contact_id: string; comandas: number; total_cents: number };

/** O que o relatório devolve no topo e, com as mesmas chaves, para cada moeda. */
type Totais = {
  entradas_cents: number;
  saidas_cents: number;
  saldo_cents: number;
  comandas_finalizadas: number;
  comandas_estornadas: number;
  faturado_cents: number;
  ticket_medio_cents: number;
  por_forma: Forma[];
  por_profissional: Profissional[];
  por_servico: Servico[];
  por_cliente: Cliente[];
};

type Relatorio = Totais & {
  de: string;
  ate: string;
  por_moeda?: Record<string, Totais>;
};

/** O formato de `/api/v1/team/assignable`: o nome vem em `full_name`. */
type Pessoa = { user_id: string; full_name: string | null };

/**
 * O período padrão do relatório no calendário de quem usa a tela (#2935).
 * `toISOString()` dava o dia UTC: depois das 21h em Brasília o "até" pulava para
 * amanhã e, no último dia do mês, o "dia 1º" saltava para o mês seguinte. O
 * `primeiroDoMes` é derivado do MESMO `hoje` local, então os dois andam juntos.
 */
export const hoje = () => diaDeHojeLocal();
export const primeiroDoMes = () => `${hoje().slice(0, 7)}-01`;

/**
 * Um bloco por moeda, na ordem de `formatSomaPorMoeda` (lib/money.ts): a moeda
 * da organização primeiro, as demais em ordem alfabética do código ISO —
 * determinística, para o bloco não trocar de lugar a cada recarga.
 *
 * Sem `por_moeda` (período vazio, ou o banco ainda sem a migration 0444), um
 * bloco só com os números do topo na moeda da organização. Numa organização em
 * real é a tela de antes; em outra moeda, não.
 *
 * ponytail: nenhuma rota grava `currency` em comanda, lançamento ou recorrência
 * — as linhas nascem 'BRL' pelo default da coluna, a mesma classe de defeito que
 * a 0400 corrigiu para os negócios nascidos da conversa. Até a escrita herdar `organizations.currency`,
 * uma organização em outra moeda vê o período com movimento em R$ e o vazio na
 * moeda dela (e, sem a 0444, os totais em BRL saem com o símbolo dela). Teto
 * conhecido; o upgrade é a escrita herdar a moeda, e este fallback fica certo.
 */
function blocosPorMoeda(r: Relatorio, moedaDaOrg: string): Array<[string, Totais]> {
  const blocos = Object.entries(r.por_moeda ?? {});
  if (blocos.length === 0) return [[moedaDaOrg, r]];
  return blocos.sort(([a], [b]) =>
    a === moedaDaOrg ? -1 : b === moedaDaOrg ? 1 : a.localeCompare(b),
  );
}

type AbaFinanceira =
  | "visao_geral"
  | "dre"
  | "orcamento"
  | "fluxo_projetado"
  | "gateways_pagamento";

export function Faturamento({
  podeLancar,
  podeGerirOrcamento = false,
  acessoGateways = null,
  orgIdGateways,
  moedaDaOrg,
  moduloOperacoesAtivo = false,
}: {
  podeLancar: boolean;
  podeGerirOrcamento?: boolean;
  acessoGateways?: "gestao" | "leitura" | null;
  orgIdGateways?: string;
  moedaDaOrg: string;
  moduloOperacoesAtivo?: boolean;
}) {
  const t = useT();
  const qc = useQueryClient();
  const orgId = orgIdGateways;
  const apiClient = apiDoFaturamento(orgId);
  const [abaEscolhida, mudarPara] = useState<AbaFinanceira>("visao_geral");
  const [classificacao, setClassificacao] = useState<PendenciasDre | null>(null);
  const [regimeDaDre, setRegimeDaDre] = useState<PendenciasDre["regime"]>("competencia");

  function setAba(destino: AbaFinanceira) {
    setClassificacao(null);
    mudarPara(destino);
  }

  const aba = abaEscolhida === "gateways_pagamento" && !acessoGateways ? "visao_geral" : abaEscolhida;
  const [de, setDe] = useState(primeiroDoMes);
  const [ate, setAte] = useState(hoje);
  const erroPeriodo = erroDoPeriodo(de, ate, t);
  const verLista = aba === "visao_geral" && !erroPeriodo;
  const verResumo = verLista && !classificacao;

  const relatorio = useQuery({
    enabled: verResumo,
    queryKey: ["relatorio", "financeiro", orgId, de, ate],
    queryFn: async () =>
      (
        await apiClient.get<{ data: Relatorio }>(
          `/api/v1/reports/financeiro?de=${de}&ate=${ate}`,
        )
      ).data,
  });

  // Os nomes de quem atendeu não vêm do relatório: ele devolve o id, e juntar
  // aqui evita que a função no banco precise conhecer a tabela de equipe.
  const equipe = useQuery({
    enabled: verResumo,
    queryKey: ["team", "assignable", orgId],
    queryFn: async () => (await apiClient.get<{ data: Pessoa[] }>("/api/v1/team/assignable")).data,
  });

  const nomeDe = (id: string | null) => {
    if (!id) return t("Sem responsável");
    const p = (equipe.data ?? []).find((x) => x.user_id === id);
    return p ? rotuloDoMembro(p, t) : t("Sem responsável");
  };

  // Os nomes dos clientes, pelo mesmo motivo dos da equipe: o relatório devolve
  // id, e resolver aqui evita que a função no banco precise conhecer contatos.
  const contatos = useQuery({
    enabled: verResumo,
    queryKey: ["contacts", "para-relatorio", orgId],
    queryFn: async () =>
      (
        await apiClient.get<{ data: Array<{ id: string; display_name: string | null; name: string | null }> }>(
          "/api/v1/contacts?limit=100",
        )
      ).data,
  });

  const nomeDoContato = (id: string) =>
    rotuloDoContato(
      (contatos.data ?? []).find((x) => x.id === id),
      t,
    );

  const lancamentos = useQuery({
    enabled: verLista,
    queryKey: ["lancamentos", orgId, de, ate, classificacao],
    queryFn: async () =>
      (
        await apiClient.get<{ data: Lancamento[] }>(
          caminhoDosLancamentos(de, ate, classificacao),
        )
      ).data,
  });

  const contas = useQuery({
    enabled: verLista,
    queryKey: ["financeiro", "catalogo", "contas", orgId],
    queryFn: async () =>
      (await apiClient.get<{ data: Conta[] }>("/api/v1/financeiro/catalogo/contas")).data,
  });

  const planos = useQuery({
    enabled: verLista && podeLancar,
    queryKey: ["financeiro", "catalogo", "planos_de_conta", orgId],
    queryFn: async () =>
      (await apiClient.get<{ data: PlanoResumo[] }>("/api/v1/financeiro/catalogo/planos_de_conta"))
        .data,
  });

  const fornecedores = useQuery({
    enabled: verLista && moduloOperacoesAtivo,
    queryKey: ["operacoes", "fornecedores", "ativos", orgId],
    queryFn: async () =>
      (
        await apiClient.get<{ data: FornecedorOpcao[] }>(
          "/api/v1/operacoes/fornecedores?ativos=true",
        )
      ).data,
  });

  // O RELATÓRIO ENTRA NA INVALIDAÇÃO junto com a lista, e não só ela: lançar uma
  // saída muda o saldo do período, e deixar o cartão com o número velho seria a
  // tela se contradizendo a três centímetros de distância.
  const recarregar = async () => {
    await Promise.all([
      qc.invalidateQueries({ queryKey: ["lancamentos"] }),
      qc.invalidateQueries({ queryKey: ["relatorio", "financeiro"] }),
      qc.invalidateQueries({ queryKey: ["relatorio", "dre"] }),
      qc.invalidateQueries({ queryKey: ["relatorio", "orcamento"] }),
      qc.invalidateQueries({ queryKey: ["relatorio", "fluxo-projetado"] }),
    ]);
  };

  const criar = useMutation({
    mutationFn: async ({ corpo, idempotencyKey }: { corpo: Record<string, unknown>; idempotencyKey: string }) => {
      const resposta = await apiClient.post<{ data: Partial<Lancamento> }>(
        "/api/v1/financeiro/lancamentos", corpo, { retryOn503: false, idempotencyKey },
      );
      const item = resposta?.data;
      if (
        !item || !z.string().uuid().safeParse(item.id).success ||
        item.currency !== moedaDaOrg || item.amount_cents !== corpo.amount_cents ||
        item.direction !== corpo.direction || item.entry_date !== corpo.entry_date ||
        item.status !== corpo.status
      ) {
        throw new Error(t("Não foi possível confirmar a gravação. Confira os lançamentos antes de repetir."));
      }
      return item;
    },
    onSuccess: recarregar,
    onError: (erro) => {
      avisarFalhaDeCriacao(erro);
      void recarregar();
    },
  });

  const pagar = useMutation({
    mutationFn: (id: string) =>
      apiClient.patch(`/api/v1/financeiro/lancamentos/${id}`, { pay: true }),
    onSuccess: recarregar,
    onError: showApiError,
  });

  const classificar = useMutation({
    mutationFn: ({ id, corpo }: { id: string; corpo: Record<string, unknown> }) =>
      apiClient.patch(`/api/v1/financeiro/lancamentos/${id}`, corpo),
    onSuccess: recarregar,
    onError: showApiError,
  });

  const remover = useMutation({
    mutationFn: (id: string) => apiClient.delete(`/api/v1/financeiro/lancamentos/${id}`),
    onSuccess: recarregar,
    onError: showApiError,
  });

  const r = verResumo && relatorio.isSuccess ? relatorio.data : undefined;
  const blocos = r ? blocosPorMoeda(r, moedaDaOrg) : [];
  const variasMoedas = blocos.length > 1;

  return (
    <div className="flex flex-col gap-5">
      <nav
        aria-label={t("Visões do financeiro")}
        className="flex flex-wrap items-center gap-1.5 rounded-lg border border-border bg-surface p-1.5 shadow-xs"
      >
        <button
          type="button"
          onClick={() => setAba("visao_geral")}
          data-testid="aba-btn-visao-geral"
          aria-pressed={aba === "visao_geral"}
          className={`rounded-md px-3.5 py-2 text-sm font-medium transition-[color,background-color,box-shadow,transform] duration-150 ease-out active:scale-[0.98] focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring max-md:min-h-11 ${
            aba === "visao_geral"
              ? "bg-surface-elevated text-text shadow-xs ring-1 ring-border/80"
              : "text-text-muted hover:bg-surface-elevated/60 hover:text-text"
          }`}
        >
          {t("Visão Geral")}
        </button>
        <button
          type="button"
          onClick={() => setAba("dre")}
          data-testid="aba-btn-dre"
          aria-pressed={aba === "dre"}
          className={`rounded-md px-3.5 py-2 text-sm font-medium transition-[color,background-color,box-shadow,transform] duration-150 ease-out active:scale-[0.98] focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring max-md:min-h-11 ${
            aba === "dre"
              ? "bg-surface-elevated text-text shadow-xs ring-1 ring-border/80"
              : "text-text-muted hover:bg-surface-elevated/60 hover:text-text"
          }`}
        >
          {t("DRE Gerencial")}
        </button>
        <button
          type="button"
          onClick={() => setAba("orcamento")}
          data-testid="aba-btn-orcamento"
          aria-pressed={aba === "orcamento"}
          className={`rounded-md px-3.5 py-2 text-sm font-medium transition-[color,background-color,box-shadow,transform] duration-150 ease-out active:scale-[0.98] focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring max-md:min-h-11 ${
            aba === "orcamento"
              ? "bg-surface-elevated text-text shadow-xs ring-1 ring-border/80"
              : "text-text-muted hover:bg-surface-elevated/60 hover:text-text"
          }`}
        >
          {t("Orçamento (Orçado × Realizado)")}
        </button>
        <button
          type="button"
          onClick={() => setAba("fluxo_projetado")}
          data-testid="aba-btn-fluxo-projetado"
          aria-pressed={aba === "fluxo_projetado"}
          className={`rounded-md px-3.5 py-2 text-sm font-medium transition-[color,background-color,box-shadow,transform] duration-150 ease-out active:scale-[0.98] focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring max-md:min-h-11 ${
            aba === "fluxo_projetado"
              ? "bg-surface-elevated text-text shadow-xs ring-1 ring-border/80"
              : "text-text-muted hover:bg-surface-elevated/60 hover:text-text"
          }`}
        >
          {t("Fluxo de Caixa Projetado")}
        </button>
        {acessoGateways ? (
          <button
            type="button"
            onClick={() => setAba("gateways_pagamento")}
            data-testid="aba-btn-gateways-pagamento"
            aria-pressed={aba === "gateways_pagamento"}
            className={`rounded-md px-3.5 py-2 text-sm font-medium transition-[color,background-color,box-shadow,transform] duration-150 ease-out active:scale-[0.98] focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring max-md:min-h-11 ${
              aba === "gateways_pagamento"
                ? "bg-surface-elevated text-text shadow-xs ring-1 ring-border/80"
                : "text-text-muted hover:bg-surface-elevated/60 hover:text-text"
            }`}
          >
            {t("Gateways de Pagamento")}
          </button>
        ) : null}
        <Link
          href="/app/settings/tenant/financeiro"
          className="ml-auto inline-flex items-center gap-1.5 rounded-md border border-border bg-surface-elevated/70 px-3 py-2 text-xs font-medium text-text-muted transition-[color,background-color,border-color] duration-150 ease-out hover:border-border-strong hover:bg-surface-elevated hover:text-text focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring max-md:min-h-11"
        >
          <Gear size={14} aria-hidden />
          {t("Contas e categorias")}
        </Link>
      </nav>

      {aba === "visao_geral" || aba === "dre" ? (
        <form onSubmit={(e) => e.preventDefault()} className="flex flex-wrap items-center gap-3 rounded-lg border border-border bg-surface px-4 py-3 shadow-xs">
          <div className="flex items-center gap-2 pr-1 text-xs font-medium text-text-muted">
            <CalendarBlank size={15} aria-hidden className="text-accent" />
            <span>{t("Período")}</span>
          </div>
          <label className="flex items-center gap-2 text-xs font-medium text-text-muted">
            <span>{t("De")}</span>
            <input
              type="date"
              value={de}
              required
              aria-invalid={Boolean(erroPeriodo)}
              aria-describedby={erroPeriodo ? "periodo-invalido" : undefined}
              data-testid="periodo-de"
              onChange={(e) => setDe(e.target.value)}
              className="rounded-md border border-border bg-surface-elevated/70 px-2.5 py-1.5 text-sm text-text tabular-nums transition-colors focus-visible:border-accent focus-visible:bg-surface focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring max-md:min-h-11"
            />
          </label>
          <label className="flex items-center gap-2 text-xs font-medium text-text-muted">
            <span>{t("Até")}</span>
            <input
              type="date"
              value={ate}
              required
              aria-invalid={Boolean(erroPeriodo)}
              aria-describedby={erroPeriodo ? "periodo-invalido" : undefined}
              data-testid="periodo-ate"
              onChange={(e) => setAte(e.target.value)}
              className="rounded-md border border-border bg-surface-elevated/70 px-2.5 py-1.5 text-sm text-text tabular-nums transition-colors focus-visible:border-accent focus-visible:bg-surface focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring max-md:min-h-11"
            />
          </label>
        </form>
      ) : null}

      {(aba === "dre" || aba === "visao_geral") && erroPeriodo ? (
        <p id="periodo-invalido" role="alert" className="rounded-lg border border-border bg-surface p-4 text-sm text-[color:var(--color-error-fg)]">
          {erroPeriodo}
        </p>
      ) : aba === "dre" ? (
        <AbaDreGerencial
          orgId={orgId}
          podeClassificar={podeLancar}
          regimeInicial={regimeDaDre}
          onMudarRegime={setRegimeDaDre}
          de={de}
          ate={ate}
          moedaDaOrg={moedaDaOrg}
          onIrParaClassificacao={(filtro) => {
            setClassificacao(filtro);
            mudarPara("visao_geral");
          }}
        />
      ) : aba === "orcamento" ? (
        <AbaOrcamento orgId={orgId} moedaDaOrg={moedaDaOrg} podeGerirOrcamento={podeGerirOrcamento} />
      ) : aba === "fluxo_projetado" ? (
        <AbaFluxoProjetado orgId={orgId} moedaDaOrg={moedaDaOrg} />
      ) : aba === "gateways_pagamento" ? (
        <AbaGatewaysPagamento
          key={(orgIdGateways ?? "") + ":" + acessoGateways}
          orgId={orgIdGateways}
          moedaDaOrg={moedaDaOrg}
          podeGerir={acessoGateways === "gestao"}
        />
      ) : (
        <>
          {classificacao ? (
            <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-border bg-surface px-4 py-3">
              <p role="status" className="text-sm font-medium text-text" data-testid="recorte-dre">
                {t("Pendências da DRE")} · {classificacao.moeda} ·{" "}
                {classificacao.regime === "caixa" ? t("Caixa") : t("Competência")}
              </p>
              <div className="flex flex-wrap gap-2">
                <Button type="button" variant="outline" size="sm" onClick={() => setAba("visao_geral")}>
                  {t("Ver todos os lançamentos")}
                </Button>
                <Button type="button" size="sm" onClick={() => setAba("dre")}>
                  {t("Voltar à DRE")}
                </Button>
              </div>
            </div>
          ) : relatorio.isError ? (
            <div role="alert" className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-[color:var(--color-error)]/30 bg-[color:var(--color-error-bg)] px-4 py-3 text-sm text-[color:var(--color-error-fg)]">
              {t("Não foi possível carregar o período.")}
              <Button type="button" variant="outline" disabled={relatorio.isFetching} onClick={() => void relatorio.refetch()}>
                {t("Tentar novamente")}
              </Button>
            </div>
          ) : null}

          {variasMoedas ? (
            <p className="rounded-lg border border-border bg-surface-elevated/60 px-4 py-2.5 text-sm text-text-muted">
              {t("Moedas diferentes não se somam: cada uma tem o seu bloco.")}
            </p>
          ) : null}

          {/*
            Com UMA moeda o bloco entra sem moldura nem título: a tela fica
            exatamente como era. A moldura só aparece quando há o que separar.
          */}
          {blocos.map(([moeda, totais], i) => {
            const bloco = (
              <BlocoDaMoeda
                moeda={moeda}
                totais={totais}
                comAviso={i === 0}
                nomeDe={nomeDe}
                nomeDoContato={nomeDoContato}
              />
            );
            return variasMoedas ? (
              <section
                key={moeda}
                data-testid={`bloco-${moeda}`}
                className="flex flex-col gap-4 border-t border-border pt-5 first:border-t-0 first:pt-0"
              >
                <div className="flex items-baseline justify-between gap-2">
                  <h2 className="text-base font-semibold tracking-tight text-text">{moeda}</h2>
                </div>
                {bloco}
              </section>
            ) : (
              <Fragment key={moeda}>{bloco}</Fragment>
            );
          })}

          <ListaDeLancamentos
            regimeDaClassificacao={classificacao?.regime}
            lancamentos={lancamentos.data ?? []}
            estadoLista={lancamentos.isError ? "erro" : lancamentos.isPending ? "carregando" : "pronta"}
            onTentarNovamente={() => void lancamentos.refetch()}
            contas={contas.data ?? []}
            planos={planos.data ?? []}
            fornecedores={fornecedores.data ?? []}
            moeda={moedaDaOrg}
            podeLancar={podeLancar}
            onCriar={(corpo, idempotencyKey) => criar.mutateAsync({ corpo, idempotencyKey })}
            onPagar={(id) => pagar.mutateAsync(id)}
            onRemover={(id) => remover.mutateAsync(id)}
            onClassificar={(id, corpo) => classificar.mutate({ id, corpo })}
          />
        </>
      )}
    </div>
  );
}

/**
 * Os números de UMA moeda: cartões, resumo, gráficos comparativos e as quatro listas.
 *
 * ⚠️ Todo valor aqui é da moeda do bloco, inclusive a porcentagem de cada forma
 * de pagamento, que é sobre o faturado DESTA moeda. Dividir o real pelo
 * faturado das duas moedas juntas seria a soma entre moedas voltando por
 * outra porta.
 */
function BlocoDaMoeda({
  moeda,
  totais,
  comAviso,
  nomeDe,
  nomeDoContato,
}: {
  moeda: string;
  totais: Totais;
  comAviso: boolean;
  nomeDe: (id: string | null) => string;
  nomeDoContato: (id: string) => string;
}) {
  const t = useT();

  const temMovimento =
    totais.entradas_cents > 0 || totais.saidas_cents > 0 || totais.por_forma.length > 0;

  const dadosFluxo = [
    {
      nome: t("Entradas"),
      valor: totais.entradas_cents,
      cor: CHART_COLORS.success,
    },
    {
      nome: t("Saídas"),
      valor: totais.saidas_cents,
      cor: CHART_COLORS.error,
    },
    {
      nome: t("Saldo líquido"),
      valor: totais.saldo_cents,
      cor: totais.saldo_cents < 0 ? CHART_COLORS.error : CHART_COLORS.accent,
    },
  ];

  const dadosFormas = totais.por_forma.map((f, idx) => ({
    nome: f.nome,
    valor: f.total_cents,
    quantidade: f.quantidade,
    percentual:
      totais.faturado_cents > 0 ? Math.round((f.total_cents / totais.faturado_cents) * 100) : 0,
    cor: corDaSerie(idx),
  }));

  const maxServico = Math.max(...totais.por_servico.map((s) => s.total_cents), 1);
  const maxCliente = Math.max(...totais.por_cliente.map((c) => c.total_cents), 1);
  const maxComissao = Math.max(...totais.por_profissional.map((p) => p.comissao_cents), 1);

  return (
    <>
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <Cartao
          titulo={t("Entrou")}
          valor={formatCents(totais.entradas_cents, moeda)}
          destaque
          tom="entrada"
        />
        <Cartao
          titulo={t("Saiu")}
          valor={formatCents(totais.saidas_cents, moeda)}
          tom="saida"
        />
        <Cartao
          titulo={t("Saldo")}
          valor={formatCents(totais.saldo_cents, moeda)}
          destaque
          tom={totais.saldo_cents < 0 ? "saldo-negativo" : "saldo-positivo"}
        />
        <Cartao
          titulo={t("Ticket médio")}
          valor={formatCents(totais.ticket_medio_cents, moeda)}
          tom="neutro"
        />
      </div>

      <div className="flex flex-col gap-1 rounded-lg border border-border/80 bg-surface-elevated/50 px-4 py-2.5">
        <p className="text-sm font-medium text-text" data-testid="resumo-de-comandas">
          {totais.comandas_finalizadas} {t("comanda(s) finalizada(s)")}
          {totais.comandas_estornadas > 0
            ? `, ${totais.comandas_estornadas} ${t("estornada(s)")}`
            : ""}
          {" · "}
          <span className="tabular-nums">{formatCents(totais.faturado_cents, moeda)}</span>{" "}
          {t("faturado")}
        </p>

        {/*
          ⚠️ O FATURADO E O QUE ENTROU PODEM DIFERIR, e isso não é defeito: uma
          comanda fechada hoje pode ter lançamento com data de amanhã, e um
          lançamento manual (aluguel, material) não veio de comanda nenhuma.
          Comparar os dois é erro de leitura, e o aviso existe para que ninguém
          passe a tarde procurando a diferença. Com várias moedas, ele entra só no
          primeiro bloco: repetido em cada um, viraria ruído que ninguém lê.
        */}
        {comAviso ? (
          <p className="text-xs text-text-muted">
            {t(
              "O faturado soma comandas; o que entrou soma lançamentos pagos. Os dois não precisam bater.",
            )}
          </p>
        ) : null}
      </div>

      {temMovimento ? (
        <div className="grid gap-4 lg:grid-cols-2">
          <ChartCard
            title={t("Entradas × Saídas × Saldo")}
            description={t("Comparativo consolidado do período")}
          >
            <div className="h-56 w-full">
              <ResponsiveContainer width="100%" height="100%">
                <BarChart data={dadosFluxo} margin={{ top: 8, right: 12, bottom: 0, left: 4 }}>
                  <CartesianGrid {...CHART_GRID_PROPS} />
                  <XAxis
                    dataKey="nome"
                    tick={CHART_AXIS_TICK}
                    tickLine={false}
                    axisLine={false}
                  />
                  <YAxis
                    tick={CHART_AXIS_TICK}
                    tickLine={false}
                    axisLine={false}
                    width={78}
                    tickFormatter={(v: number) => formatCents(v, moeda)}
                  />
                  <ReferenceLine
                    y={0}
                    stroke={CHART_COLORS.borderStrong}
                    strokeDasharray="3 3"
                  />
                  <Tooltip
                    cursor={CHART_CURSOR_BAR}
                    content={<ChartTooltip valueFormatter={(v) => formatCents(v, moeda)} />}
                  />
                  <Bar
                    dataKey="valor"
                    name={t("Valor")}
                    radius={[6, 6, 0, 0]}
                    maxBarSize={56}
                  >
                    {dadosFluxo.map((item) => (
                      <Cell key={item.nome} fill={item.cor} />
                    ))}
                  </Bar>
                </BarChart>
              </ResponsiveContainer>
            </div>
          </ChartCard>

          <ChartCard
            title={t("Distribuição por forma de pagamento")}
            description={t("Participação sobre o faturado em comandas")}
          >
            {dadosFormas.length === 0 ? (
              <div className="flex h-56 items-center justify-center rounded-md border border-dashed border-border/80 bg-surface-elevated/30 px-4 text-center text-sm text-text-muted">
                {t("Sem formas de pagamento registradas no período.")}
              </div>
            ) : (
              <div className="grid items-center gap-4 sm:grid-cols-[minmax(0,180px)_1fr]">
                <div className="mx-auto h-48 w-full max-w-[190px]">
                  <ResponsiveContainer width="100%" height="100%">
                    <PieChart>
                      <Pie
                        data={dadosFormas}
                        dataKey="valor"
                        nameKey="nome"
                        cx="50%"
                        cy="50%"
                        innerRadius="58%"
                        outerRadius="84%"
                        paddingAngle={dadosFormas.length > 1 ? 2 : 0}
                        stroke={CHART_COLORS.surface}
                        strokeWidth={2}
                      >
                        {dadosFormas.map((entry) => (
                          <Cell key={entry.nome} fill={entry.cor} />
                        ))}
                      </Pie>
                      <Tooltip
                        content={<ChartTooltip valueFormatter={(v) => formatCents(v, moeda)} />}
                      />
                    </PieChart>
                  </ResponsiveContainer>
                </div>

                <ul className="flex flex-col gap-2">
                  {dadosFormas.map((entry) => (
                    <li
                      key={entry.nome}
                      className="flex items-center justify-between gap-3 rounded-md px-2 py-1 text-xs transition-colors hover:bg-surface-elevated/60"
                    >
                      <span className="flex min-w-0 items-center gap-2">
                        <span
                          aria-hidden
                          className="h-2.5 w-2.5 shrink-0 rounded-full"
                          style={{ backgroundColor: entry.cor }}
                        />
                        <span className="truncate font-medium text-text">
                          {`${entry.nome} · ${
                            totais.faturado_cents > 0 ? `${entry.percentual}%` : "—"
                          }`}
                        </span>
                      </span>
                      <span className="shrink-0 font-semibold tabular-nums text-text-muted">
                        {formatCents(entry.valor, moeda)}
                      </span>
                    </li>
                  ))}
                </ul>
              </div>
            )}
          </ChartCard>
        </div>
      ) : null}

      <div className="grid gap-4 lg:grid-cols-2">
        <Tabela
          titulo={t("Por forma de pagamento")}
          vazio={t("Nenhuma comanda no período.")}
          colunas={[
            { rotulo: t("Forma de pagamento"), direita: false },
            { rotulo: t("Quantidade"), direita: true },
            { rotulo: t("Total"), direita: true },
            { rotulo: "%", direita: true },
          ]}
        >
          {totais.por_forma.map((f, idx) => {
            const pct =
              totais.faturado_cents > 0
                ? Math.round((f.total_cents / totais.faturado_cents) * 100)
                : 0;
            return (
              <tr
                key={f.nome}
                className="border-b border-border/50 transition-colors last:border-b-0 hover:bg-surface-elevated/40"
              >
                <td className="py-2.5 pr-3 font-medium text-text">{f.nome}</td>
                <td className="py-2.5 pr-3 text-right text-text-muted tabular-nums">
                  {f.quantidade}
                </td>
                <td className="py-2.5 pr-3 text-right tabular-nums">
                  <span>{formatCents(f.total_cents, moeda)}</span>
                  <div
                    aria-hidden
                    className="mt-1 ml-auto h-1 w-20 overflow-hidden rounded-full bg-surface-elevated"
                  >
                    <div
                      className="h-full rounded-full transition-[width] duration-300"
                      style={{
                        width: `${Math.min(100, Math.max(0, pct))}%`,
                        backgroundColor: corDaSerie(idx),
                      }}
                    />
                  </div>
                </td>
                <td className="py-2.5 text-right text-xs font-medium text-text-muted tabular-nums">
                  {totais.faturado_cents > 0 ? `${pct}%` : "—"}
                </td>
              </tr>
            );
          })}
        </Tabela>

        <Tabela
          titulo={t("Serviços que mais faturaram")}
          vazio={t("Nenhum item no período.")}
          colunas={[
            { rotulo: t("Serviço"), direita: false },
            { rotulo: t("Quantidade"), direita: true },
            { rotulo: t("Total"), direita: true },
          ]}
        >
          {totais.por_servico.map((sv) => {
            const pct = Math.round((sv.total_cents / maxServico) * 100);
            return (
              <tr
                key={sv.nome}
                className="border-b border-border/50 transition-colors last:border-b-0 hover:bg-surface-elevated/40"
              >
                <td className="py-2.5 pr-3 font-medium text-text">{sv.nome}</td>
                <td className="py-2.5 pr-3 text-right text-text-muted tabular-nums">
                  {sv.quantidade}
                </td>
                <td className="py-2.5 text-right tabular-nums">
                  <span>{formatCents(sv.total_cents, moeda)}</span>
                  <div
                    aria-hidden
                    className="mt-1 ml-auto h-1 w-24 overflow-hidden rounded-full bg-surface-elevated"
                  >
                    <div
                      className="h-full rounded-full transition-[width] duration-300"
                      style={{
                        width: `${Math.min(100, Math.max(0, pct))}%`,
                        backgroundColor: CHART_COLORS.accent,
                      }}
                    />
                  </div>
                </td>
              </tr>
            );
          })}
        </Tabela>

        <Tabela
          titulo={t("Clientes que mais gastaram")}
          vazio={t("Nenhum cliente no período.")}
          colunas={[
            { rotulo: t("Cliente"), direita: false },
            { rotulo: t("Comandas"), direita: true },
            { rotulo: t("Total"), direita: true },
          ]}
        >
          {totais.por_cliente.map((c) => {
            const pct = Math.round((c.total_cents / maxCliente) * 100);
            return (
              <tr
                key={c.contact_id}
                className="border-b border-border/50 transition-colors last:border-b-0 hover:bg-surface-elevated/40"
              >
                <td className="py-2.5 pr-3 font-medium text-text">{nomeDoContato(c.contact_id)}</td>
                <td className="py-2.5 pr-3 text-right text-text-muted tabular-nums">
                  {c.comandas}
                </td>
                <td className="py-2.5 text-right tabular-nums">
                  <span>{formatCents(c.total_cents, moeda)}</span>
                  <div
                    aria-hidden
                    className="mt-1 ml-auto h-1 w-24 overflow-hidden rounded-full bg-surface-elevated"
                  >
                    <div
                      className="h-full rounded-full transition-[width] duration-300"
                      style={{
                        width: `${Math.min(100, Math.max(0, pct))}%`,
                        backgroundColor: CHART_COLORS.info,
                      }}
                    />
                  </div>
                </td>
              </tr>
            );
          })}
        </Tabela>

        <Tabela
          titulo={t("Comissão por pessoa")}
          vazio={t("Nenhuma comissão no período.")}
          colunas={[
            { rotulo: t("Profissional"), direita: false },
            { rotulo: t("Quantidade"), direita: true },
            { rotulo: t("Comissão"), direita: true },
          ]}
        >
          {totais.por_profissional.map((p) => {
            const pct = Math.round((p.comissao_cents / maxComissao) * 100);
            return (
              <tr
                key={p.attendant_user_id ?? "sem"}
                className="border-b border-border/50 transition-colors last:border-b-0 hover:bg-surface-elevated/40"
              >
                <td className="py-2.5 pr-3 font-medium text-text">{nomeDe(p.attendant_user_id)}</td>
                <td className="py-2.5 pr-3 text-right text-text-muted tabular-nums">{p.itens}</td>
                <td className="py-2.5 text-right tabular-nums">
                  <span>{formatCents(p.comissao_cents, moeda)}</span>
                  <div
                    aria-hidden
                    className="mt-1 ml-auto h-1 w-24 overflow-hidden rounded-full bg-surface-elevated"
                  >
                    <div
                      className="h-full rounded-full transition-[width] duration-300"
                      style={{
                        width: `${Math.min(100, Math.max(0, pct))}%`,
                        backgroundColor: CHART_COLORS.success,
                      }}
                    />
                  </div>
                </td>
              </tr>
            );
          })}
        </Tabela>
      </div>
    </>
  );
}

type TomCartao = "neutro" | "entrada" | "saida" | "saldo-positivo" | "saldo-negativo";

function Cartao({
  titulo,
  valor,
  destaque,
  tom = "neutro",
}: {
  titulo: string;
  valor: string;
  destaque?: boolean;
  tom?: TomCartao;
}) {
  const corValor =
    tom === "entrada"
      ? "text-[color:var(--color-success-fg)]"
      : tom === "saldo-negativo"
        ? "text-[color:var(--color-error-fg)]"
        : tom === "saldo-positivo"
          ? "text-accent"
          : "text-text";

  return (
    <div
      className={`flex flex-col justify-between gap-2 rounded-lg border border-border bg-surface p-4 shadow-xs ${
        destaque ? "bg-surface-elevated/55" : ""
      }`}
    >
      <p className="text-xs font-medium text-text-muted">{titulo}</p>
      <p
        className={`tabular-nums tracking-tight ${
          destaque ? "text-2xl font-semibold" : "text-xl font-semibold"
        } ${corValor}`}
      >
        {valor}
      </p>
    </div>
  );
}

function Tabela({
  titulo,
  vazio,
  colunas,
  children,
}: {
  titulo: string;
  vazio: string;
  colunas: Array<{ rotulo: string; direita: boolean }>;
  children: React.ReactNode;
}) {
  const temLinha = Array.isArray(children) ? children.length > 0 : Boolean(children);
  return (
    <section className="rounded-lg border border-border bg-surface p-4 shadow-xs">
      <h2 className="mb-3 border-b border-border/60 pb-2 text-sm font-semibold tracking-tight text-text">
        {titulo}
      </h2>
      {temLinha ? (
        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead>
              <tr className="border-b border-border/70 text-xs font-medium text-text-muted">
                {colunas.map((col, idx) => (
                  <th
                    key={`${col.rotulo}-${idx}`}
                    scope="col"
                    className={`pb-2 ${col.direita ? "text-right" : "text-left"} ${
                      idx < colunas.length - 1 ? "pr-3" : ""
                    }`}
                  >
                    {col.rotulo}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>{children}</tbody>
          </table>
        </div>
      ) : (
        <p className="py-4 text-center text-sm text-text-muted">{vazio}</p>
      )}
    </section>
  );
}
