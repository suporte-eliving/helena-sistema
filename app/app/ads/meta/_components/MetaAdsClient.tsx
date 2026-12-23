"use client";

import { useMemo, useState } from "react";
import { Activity, Eye, RefreshCw, Users, Wallet } from "lucide-react";
import {
  Bar,
  BarChart,
  CartesianGrid,
  Cell,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";

import {
  CHART_AXIS_TICK,
  CHART_COLORS,
  CHART_CURSOR_BAR,
  ChartCard,
  ChartTooltip,
  type ChartTooltipItem,
  KpiMetricCard,
  corDaSerie,
} from "@/components/charts";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import { useMetaAdAccounts, useMetaCampaigns } from "@/hooks/ads/useMetaAds";
import { useTagDeIdioma } from "@/hooks/i18n/useLocaleDeData";
import { useT } from "@/hooks/i18n/useT";
import { ApiError } from "@/lib/api/types";
import type { Idioma } from "@/lib/i18n/idiomas";
import type { LinhaDeCampanha } from "@/lib/plataformas-de-anuncio/types";

import { TabelaDeCampanhas } from "./TabelaDeCampanhas";

/**
 * O corpo da tela: escolher conta, escolher período, atualizar, ler.
 *
 * ─── Por que a falha aparece com FRASE, e não como "erro ao carregar" ───────
 *
 * Invariante 6 da doutrina de restrição de canal: caminho de falha visível. As
 * quatro causas reais desta tela pedem ações OPOSTAS de quem lê — colar um
 * token novo, refazer o token com outro escopo, esperar a cota voltar, ou
 * avisar quem mantém o sistema. Um texto genérico faria quem esbarrou na cota
 * ir gerar credencial nova (que não conserta e ainda gasta o tempo dele), e
 * quem está com o token expirado ficar recarregando a página.
 *
 * O `code` vem do `ApiError` do apiClient; as classes são as de
 * `lib/plataformas-de-anuncio/types.ts` e a tradução para HTTP está em
 * `app/api/v1/ads/meta/_falha.ts`.
 */

const MENSAGEM_POR_CODIGO: Record<string, string> = {
  ads_token_invalido:
    "A plataforma recusou o token de acesso — ele expirou ou foi revogado. Gere um novo em Configurações › Meta Ads.",
  ads_permissao_insuficiente:
    "O token não tem permissão de leitura de anúncios (ads_read), ou não alcança esta conta. Refaça o token no Meta for Developers marcando essa permissão.",
  ads_limite_de_chamadas:
    "A plataforma limitou as chamadas por excesso de consultas. Espere alguns minutos antes de atualizar de novo.",
  ads_campo_invalido:
    "A plataforma recusou um campo desta consulta. Isso é um problema do sistema, não da sua conta — avise quem mantém a instalação.",
  ads_sem_conexao: "Nenhuma conta de anúncios conectada.",
  ads_cifra_indisponivel:
    "A chave de criptografia da instalação não está disponível, então o token guardado não pode ser lido. Isso é configuração do servidor.",
  upstream_unavailable: "Não consegui falar com a plataforma agora. Tente atualizar em instantes.",
  forbidden_role: "Seu papel não permite ver os dados de anúncios.",
};

/**
 * `account_status` da plataforma → português.
 *
 * Mostrado ao lado do nome no seletor porque uma conta com pendência devolve
 * tabela VAZIA, e sem esta etiqueta a tela pareceria quebrada. A conta "Astra
 * Mídia: Antigo" da instalação sondada está exatamente nesse estado.
 */
const STATUS_DA_CONTA: Record<number, string> = {
  1: "",
  2: "desativada",
  3: "pendência de cobrança",
  7: "em análise de risco",
  8: "aguardando pagamento",
  9: "em período de carência",
  100: "encerramento pendente",
  101: "encerrada",
};

function comoData(d: Date): string {
  return d.toISOString().slice(0, 10);
}

/** Ontem — nunca hoje. O dia corrente está incompleto e a plataforma ainda o reprocessa. */
function ontem(): Date {
  return new Date(Date.now() - 24 * 60 * 60 * 1000);
}

function haDias(dias: number): { de: string; ate: string } {
  const fim = ontem();
  const inicio = new Date(fim.getTime() - (dias - 1) * 24 * 60 * 60 * 1000);
  return { de: comoData(inicio), ate: comoData(fim) };
}

const PERSONALIZADO = "personalizado";
const TRACO = "—";

interface DadoTopCampanha {
  campanhaId: string;
  nomeCompleto: string;
  nomeCurto: string;
  gasto: number;
  impressoes: number | null;
  ctr: number | null;
  resultadoValor: number | null;
  cor: string;
}

function somaOuNulo(valores: Array<number | null>): { total: number | null; medidos: number } {
  let total = 0;
  let medidos = 0;
  for (const valor of valores) {
    if (valor !== null && Number.isFinite(valor)) {
      total += valor;
      medidos += 1;
    }
  }
  return { total: medidos > 0 ? total : null, medidos };
}

function formatarMoeda(valor: number, moeda: string, locale: string): string {
  return valor.toLocaleString(locale, {
    style: "currency",
    currency: moeda,
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });
}

function formatarMoedaCompacta(valor: number, moeda: string, locale: string): string {
  return valor.toLocaleString(locale, {
    style: "currency",
    currency: moeda,
    notation: valor >= 10_000 ? "compact" : "standard",
    maximumFractionDigits: valor >= 10_000 ? 1 : 0,
  });
}

function truncarRotulo(texto: string, limite = 28): string {
  if (texto.length <= limite) return texto;
  return `${texto.slice(0, limite - 1).trimEnd()}…`;
}

function TooltipCampanha({
  active,
  payload,
  moeda,
  tagDoIdioma,
  rotuloGasto,
  rotuloImpressoes,
  rotuloCtr,
  rotuloResultado,
}: {
  active?: boolean;
  payload?: ReadonlyArray<{ payload?: DadoTopCampanha }>;
  moeda: string;
  tagDoIdioma: string;
  rotuloGasto: string;
  rotuloImpressoes: string;
  rotuloCtr: string;
  rotuloResultado: string;
}) {
  const item = payload?.[0]?.payload;
  if (!active || !item) return null;

  const itens: ChartTooltipItem[] = [
    { name: rotuloGasto, value: item.gasto, color: item.cor, dataKey: "gasto" },
  ];
  if (item.impressoes !== null) {
    itens.push({
      name: rotuloImpressoes,
      value: item.impressoes,
      color: CHART_COLORS.info,
      dataKey: "impressoes",
    });
  }
  if (item.ctr !== null) {
    itens.push({
      name: rotuloCtr,
      value: item.ctr,
      color: CHART_COLORS.warning,
      dataKey: "ctr",
    });
  }
  if (item.resultadoValor !== null) {
    itens.push({
      name: rotuloResultado,
      value: item.resultadoValor,
      color: CHART_COLORS.success,
      dataKey: "resultado",
    });
  }

  return (
    <ChartTooltip
      active={active}
      label={item.nomeCompleto}
      payload={itens}
      valueFormatter={(valor, _nome, dataKey) => {
        if (dataKey === "gasto") {
          return formatarMoeda(valor, moeda, tagDoIdioma);
        }
        if (dataKey === "ctr") {
          return `${valor.toLocaleString(tagDoIdioma, {
            minimumFractionDigits: 2,
            maximumFractionDigits: 2,
          })}%`;
        }
        return valor.toLocaleString(tagDoIdioma, { maximumFractionDigits: 0 });
      }}
    />
  );
}

interface Props {
  contaPadrao: string | null;
  idioma: Idioma;
}

export function MetaAdsClient({ contaPadrao }: Props) {
  const t = useT();
  // O carimbo "lido em" é uma DATA, e data segue o idioma de quem lê — fixar
  // "pt-BR" deixaria a tela em espanhol com a hora em português.
  const tagDoIdioma = useTagDeIdioma();

  const [conta, setConta] = useState<string | null>(contaPadrao);
  const [preset, setPreset] = useState<string>("7");
  const [intervalo, setIntervalo] = useState(() => haDias(7));

  const contas = useMetaAdAccounts(true);

  // O `?? []` precisa de `useMemo` próprio: sem ele, cada render cria um array
  // NOVO, a dependência do memo abaixo muda sempre e o memo deixa de memoizar —
  // o que o `react-hooks/exhaustive-deps` aponta e que aqui teria efeito real,
  // já que o cálculo abaixo varre a lista.
  const listaDeContas = useMemo(() => contas.data?.data.contas ?? [], [contas.data]);

  // A conta efetiva: a escolhida, a padrão gravada, ou a primeira ATIVA da
  // lista. Cair na primeira ativa e não na primeira da lista evita abrir a tela
  // numa conta com pendência de cobrança, que devolveria tabela vazia e passaria
  // a impressão de integração quebrada.
  const contaEfetiva = useMemo(() => {
    if (conta) return conta;
    if (contaPadrao) return contaPadrao;
    const ativa = listaDeContas.find((c) => c.status === 1);
    return ativa?.id ?? listaDeContas[0]?.id ?? null;
  }, [conta, contaPadrao, listaDeContas]);

  const moeda = listaDeContas.find((c) => c.id === contaEfetiva)?.moeda ?? "BRL";

  const campanhas = useMetaCampaigns({
    contaId: contaEfetiva,
    de: intervalo.de,
    ate: intervalo.ate,
  });

  const listaDeCampanhas = useMemo<LinhaDeCampanha[]>(
    () => campanhas.data?.data.campanhas ?? [],
    [campanhas.data],
  );

  const resumoExecutivo = useMemo(() => {
    const totalCampanhas = listaDeCampanhas.length;
    const gasto = somaOuNulo(listaDeCampanhas.map((c) => c.gasto));
    const impressoes = somaOuNulo(listaDeCampanhas.map((c) => c.impressoes));
    const alcance = somaOuNulo(listaDeCampanhas.map((c) => c.alcance));
    const ativas = listaDeCampanhas.filter((c) => c.veiculacao === "ACTIVE").length;

    const topPorGasto: DadoTopCampanha[] = listaDeCampanhas
      .filter((c): c is LinhaDeCampanha & { gasto: number } => c.gasto !== null && c.gasto > 0)
      .sort((a, b) => b.gasto - a.gasto)
      .slice(0, 8)
      .map((c, idx) => ({
        campanhaId: c.campanhaId,
        nomeCompleto: c.nome,
        nomeCurto: truncarRotulo(c.nome),
        gasto: c.gasto,
        impressoes: c.impressoes,
        ctr: c.ctr,
        resultadoValor: c.resultado.valor,
        cor: corDaSerie(idx),
      }));

    return {
      totalCampanhas,
      gasto,
      impressoes,
      alcance,
      ativas,
      topPorGasto,
    };
  }, [listaDeCampanhas]);

  function trocarPreset(valor: string) {
    setPreset(valor);
    if (valor !== PERSONALIZADO) setIntervalo(haDias(Number(valor)));
  }

  function mensagemDeErro(erro: unknown): string {
    if (erro instanceof ApiError) {
      return t(MENSAGEM_POR_CODIGO[erro.code] ?? "Não consegui carregar os dados agora.");
    }
    return t("Não consegui carregar os dados agora.");
  }

  const erro = contas.error ?? campanhas.error;
  const carregando = contas.isLoading || campanhas.isFetching;
  const alturaGraficoTop = Math.max(216, resumoExecutivo.topPorGasto.length * 40 + 28);

  return (
    <div className="flex flex-col gap-5">
      <div className="rounded-xl border border-border bg-surface p-4 shadow-xs">
        <div className="flex flex-wrap items-end gap-3">
          <div className="flex w-full flex-col gap-1.5 sm:w-auto">
            <Label htmlFor="conta" className="text-xs font-medium text-text-muted">
              {t("Conta de anúncios")}
            </Label>
            <Select
              value={contaEfetiva ?? ""}
              onValueChange={setConta}
              disabled={listaDeContas.length === 0}
            >
              <SelectTrigger id="conta" className="w-full bg-surface sm:w-72">
                <SelectValue placeholder={t("Carregando…")} />
              </SelectTrigger>
              <SelectContent>
                {listaDeContas.map((c) => {
                  const aviso = STATUS_DA_CONTA[c.status];
                  return (
                    <SelectItem key={c.id} value={c.id}>
                      {c.nome}
                      {aviso ? ` — ${t(aviso)}` : ""}
                    </SelectItem>
                  );
                })}
              </SelectContent>
            </Select>
          </div>

          <div className="flex w-full flex-col gap-1.5 sm:w-auto">
            <Label htmlFor="periodo" className="text-xs font-medium text-text-muted">
              {t("Período")}
            </Label>
            <Select value={preset} onValueChange={trocarPreset}>
              <SelectTrigger id="periodo" className="w-full bg-surface sm:w-52">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="7">{t("Últimos 7 dias")}</SelectItem>
                <SelectItem value="14">{t("Últimos 14 dias")}</SelectItem>
                <SelectItem value="30">{t("Últimos 30 dias")}</SelectItem>
                <SelectItem value="90">{t("Últimos 90 dias")}</SelectItem>
                <SelectItem value={PERSONALIZADO}>{t("Personalizado")}</SelectItem>
              </SelectContent>
            </Select>
          </div>

          {preset === PERSONALIZADO && (
            <>
              <div className="flex w-full flex-col gap-1.5 sm:w-auto">
                <Label htmlFor="de" className="text-xs font-medium text-text-muted">
                  {t("De")}
                </Label>
                <Input
                  id="de"
                  type="date"
                  className="w-full bg-surface tabular-nums sm:w-40"
                  value={intervalo.de}
                  max={intervalo.ate}
                  onChange={(e) => setIntervalo((i) => ({ ...i, de: e.target.value }))}
                />
              </div>
              <div className="flex w-full flex-col gap-1.5 sm:w-auto">
                <Label htmlFor="ate" className="text-xs font-medium text-text-muted">
                  {t("Até")}
                </Label>
                <Input
                  id="ate"
                  type="date"
                  className="w-full bg-surface tabular-nums sm:w-40"
                  value={intervalo.ate}
                  min={intervalo.de}
                  max={comoData(ontem())}
                  onChange={(e) => setIntervalo((i) => ({ ...i, ate: e.target.value }))}
                />
              </div>
            </>
          )}

          {/*
            `disabled` enquanto busca não é polimento: cada clique gasta 2 chamadas
            na plataforma (campanhas + insights), e a conta sondada está em
            `development_access`, cuja cota é justa. Um botão clicável durante a
            busca convida ao clique repetido que provoca o próprio rate limit.
          */}
          <Button
            onClick={() => campanhas.refetch()}
            disabled={carregando || !contaEfetiva}
            className="w-full sm:ml-auto sm:w-auto"
          >
            <RefreshCw
              className={`h-4 w-4 ${carregando ? "animate-spin" : ""}`}
              aria-hidden="true"
            />
            {carregando ? t("Atualizando…") : t("Atualizar")}
          </Button>
        </div>
      </div>

      {erro && (
        <div
          role="alert"
          className="rounded-lg border border-[color:var(--color-error)]/35 bg-[color:var(--color-error-bg)] p-4 text-sm text-[color:var(--color-error-fg)]"
        >
          <p className="font-medium">{mensagemDeErro(erro)}</p>
          {erro instanceof ApiError && (
            // O id da requisição vai junto: é o que liga esta tela ao log do
            // servidor quando alguém precisar investigar.
            <p className="mt-1 text-xs text-text-muted">
              {t("Código")}: {erro.code} · {t("Requisição")}: {erro.requestId}
            </p>
          )}
        </div>
      )}

      {campanhas.data && !erro && (
        <>
          {listaDeCampanhas.length > 0 && (
            <section className="flex flex-col gap-4">
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-4">
                <KpiMetricCard
                  label={t("Total investido")}
                  value={
                    resumoExecutivo.gasto.total !== null
                      ? formatarMoeda(resumoExecutivo.gasto.total, moeda, tagDoIdioma)
                      : TRACO
                  }
                  hint={`${resumoExecutivo.gasto.medidos} ${t("de")} ${resumoExecutivo.totalCampanhas} ${t("com gasto no período")}`}
                  icon={<Wallet className="h-4 w-4" />}
                  tone="accent"
                  prominent
                />

                <KpiMetricCard
                  label={t("Impressões")}
                  value={
                    resumoExecutivo.impressoes.total !== null
                      ? resumoExecutivo.impressoes.total.toLocaleString(tagDoIdioma, {
                          maximumFractionDigits: 0,
                        })
                      : TRACO
                  }
                  hint={`${resumoExecutivo.impressoes.medidos} ${t("de")} ${resumoExecutivo.totalCampanhas} ${t("com entrega no período")}`}
                  icon={<Eye className="h-4 w-4" />}
                  tone="info"
                />

                <KpiMetricCard
                  label={t("Alcance")}
                  value={
                    resumoExecutivo.alcance.total !== null
                      ? resumoExecutivo.alcance.total.toLocaleString(tagDoIdioma, {
                          maximumFractionDigits: 0,
                        })
                      : TRACO
                  }
                  hint={`${resumoExecutivo.alcance.medidos} ${t("de")} ${resumoExecutivo.totalCampanhas} ${t("campanhas")}`}
                  icon={<Users className="h-4 w-4" />}
                  tone="default"
                />

                <KpiMetricCard
                  label={t("Campanhas ativas")}
                  value={`${resumoExecutivo.ativas} / ${resumoExecutivo.totalCampanhas}`}
                  hint={`${Math.round((resumoExecutivo.ativas / resumoExecutivo.totalCampanhas) * 100)}% ${t("em veiculação")}`}
                  icon={<Activity className="h-4 w-4" />}
                  tone={resumoExecutivo.ativas > 0 ? "success" : "default"}
                />
              </div>

              <ChartCard
                title={t("Top campanhas por valor gasto")}
                description={t("Comparativo das principais campanhas por investimento no período")}
              >
                {resumoExecutivo.topPorGasto.length === 0 ? (
                  <div className="flex h-44 items-center justify-center rounded-md border border-dashed border-border/80 bg-surface-elevated/30 px-4 text-center text-sm text-text-muted">
                    {t("Sem gasto registrado no período.")}
                  </div>
                ) : (
                  <div className="w-full" style={{ height: alturaGraficoTop }}>
                    <ResponsiveContainer width="100%" height="100%" minWidth={0}>
                      <BarChart
                        data={resumoExecutivo.topPorGasto}
                        layout="vertical"
                        margin={{ top: 4, right: 20, bottom: 4, left: 4 }}
                      >
                        <CartesianGrid
                          strokeDasharray="3 3"
                          horizontal={false}
                          stroke={CHART_COLORS.border}
                          strokeOpacity={0.7}
                        />
                        <XAxis
                          type="number"
                          tick={CHART_AXIS_TICK}
                          tickLine={false}
                          axisLine={false}
                          tickFormatter={(v: number) => formatarMoedaCompacta(v, moeda, tagDoIdioma)}
                        />
                        <YAxis
                          type="category"
                          dataKey="nomeCurto"
                          width={176}
                          tick={CHART_AXIS_TICK}
                          tickLine={false}
                          axisLine={false}
                        />
                        <Tooltip
                          cursor={CHART_CURSOR_BAR}
                          content={(tooltipProps) => (
                            <TooltipCampanha
                              active={tooltipProps.active}
                              payload={
                                tooltipProps.payload as ReadonlyArray<{
                                  payload?: DadoTopCampanha;
                                }>
                              }
                              moeda={moeda}
                              tagDoIdioma={tagDoIdioma}
                              rotuloGasto={t("Valor Gasto")}
                              rotuloImpressoes={t("Impressões")}
                              rotuloCtr={t("CTR")}
                              rotuloResultado={t("Resultado")}
                            />
                          )}
                        />
                        <Bar
                          dataKey="gasto"
                          name={t("Valor Gasto")}
                          radius={[0, 6, 6, 0]}
                          maxBarSize={24}
                        >
                          {resumoExecutivo.topPorGasto.map((item) => (
                            <Cell key={item.campanhaId} fill={item.cor} />
                          ))}
                        </Bar>
                      </BarChart>
                    </ResponsiveContainer>
                  </div>
                )}
              </ChartCard>
            </section>
          )}

          <TabelaDeCampanhas
            linhas={listaDeCampanhas}
            moeda={moeda}
            avisos={campanhas.data.data.avisos}
          />
          {/*
            Sem carimbo, uma tabela que falhou ao atualizar é visualmente
            idêntica a uma recém-atualizada — e a promessa desta tela é
            justamente "número de agora".
          */}
          <p className="text-xs tabular-nums text-text-muted">
            {t("Período")}: {intervalo.de} {t("a")} {intervalo.ate} · {t("lido em")}{" "}
            {new Date(campanhas.data.data.lido_em).toLocaleString(tagDoIdioma)}
          </p>
        </>
      )}

      {campanhas.isLoading && !erro && (
        <div className="flex flex-col gap-4">
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-4">
            {Array.from({ length: 4 }).map((_, idx) => (
              <div
                key={idx}
                className="flex flex-col gap-2.5 rounded-lg border border-border bg-surface p-4 shadow-xs"
              >
                <Skeleton className="h-3.5 w-24" />
                <Skeleton className="h-7 w-32" />
                <Skeleton className="h-3 w-28" />
              </div>
            ))}
          </div>
          <div className="rounded-lg border border-border bg-surface p-4 shadow-xs">
            <Skeleton className="mb-3 h-4 w-48" />
            <Skeleton className="h-44 w-full" />
          </div>
          <p className="text-sm text-text-muted">{t("Carregando campanhas…")}</p>
        </div>
      )}
    </div>
  );
}
