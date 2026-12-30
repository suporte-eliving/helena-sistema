"use client";

import { useTagDeIdioma } from "@/hooks/i18n/useLocaleDeData";
import * as React from "react";
import Link from "next/link";
import {
  Area,
  AreaChart,
  CartesianGrid,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";

import {
  CHART_AXIS_TICK,
  CHART_COLORS,
  CHART_CURSOR_LINE,
  CHART_GRID_PROPS,
  CHART_SERIES_PALETTE,
  ChartCard,
  ChartTooltip,
  HorizontalBarRow,
  KpiMetricCard,
  type ChartTooltipItem,
  type KpiTone,
} from "@/components/charts";
import { Badge, type BadgeProps } from "@/components/ui/badge";
import { Card } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Skeleton } from "@/components/ui/skeleton";
import { EvolutionGaps } from "@/components/ai/EvolutionGaps";
import { EvolutionTimeline } from "@/components/ai/EvolutionTimeline";
import { useEvolution } from "@/hooks/ai/useEvolution";
import type { EvolutionPayload } from "@/lib/ai/evolution/aggregate";
import { useT } from "@/hooks/i18n/useT";
import {
  Brain,
  CalendarBlank,
  CheckCircle,
  FlowArrow,
  Lightbulb,
  PuzzlePiece,
  Receipt,
  Users,
  WarningOctagon,
  XCircle,
} from "@/lib/ui/icons";

/**
 * O painel responde UMA pergunta do dono do negócio: "o que meu agente aprendeu
 * este mês, e o que melhorou?". Por isso a tela é uma narrativa em quatro
 * blocos, nesta ordem — aprendeu → fez → mudou o resultado → o que ainda trava —
 * e não uma grade de indicadores.
 *
 * Regra de escrita: TODO número leva uma frase dizendo o que ele significa.
 * Quem construiu o sistema entende "handoff rate"; o dono da clínica entende
 * "casos que precisaram de uma pessoa". A tela é escrita para o segundo.
 */

// DÓLAR: `outcome.cost_cents` vem de `llm_calls`, que `pricing.ts` grava em centavo de USD.
const usd = new Intl.NumberFormat("pt-BR", { style: "currency", currency: "USD" });

/**
 * O bloco se chama "o que MUDOU", mas o payload traz um período só — não há
 * comparação embutida. Em vez de prometer uma variação que a tela não calcula,
 * a descrição diz como o dono do negócio consegue a comparação com as próprias
 * mãos. Prometer a mais é o defeito que esta fase passou o dia consertando.
 */
const DESCRICAO_RESULTADO =
  "O que aconteceu com os seus negócios neste período. Para saber se melhorou, mude as datas acima e compare com o mês anterior.";

/**
 * Os três primeiros números deste bloco vêm de `lead_state_transitions`, e o
 * ÚNICO escritor dessa tabela no repo é a máquina de estados do agente
 * (`lib/agent-engine/agent/lead-state.ts`). Atendente arrastando cartão no
 * Kanban não gera linha nenhuma ali. Sem esta ressalva, um mês em que a equipe
 * fechou doze negócios na mão apareceria como "0" num bloco chamado "o que
 * mudou no resultado" — e o dono do negócio concluiria que o mês foi zero.
 *
 * O vocabulário também é deliberado: o bloco 4 usa "funil"/"etapa" para
 * `crm_pipelines`/`crm_stages` e "passo do atendimento" para o estado do agente.
 * Chamar isto de "avanço no funil" faria a mesma tela dizer que os cartões
 * andaram e que os cartões não andam.
 */
const SIGNIFICA_GANHOS =
  "Clientes que o agente marcou como fechados. Negócio que a sua equipe fechou na mão, movendo o cartão no quadro, não entra aqui.";
const SIGNIFICA_PERDIDOS =
  "Clientes que o agente marcou como perdidos — contraponto necessário, porque ganhos sem perdidos ao lado enganam. Também não conta o que a sua equipe marcou na mão.";
/**
 * "Avanço" prometeria DIREÇÃO, e o dado não tem: `stage_transitions` é o total
 * de transições, e o grafo do funil do agente permite `qualquer → lost`. Num mês
 * de 1 ganho e 5 perdas, 6 das transições seriam justamente os desfechos — e 5
 * delas, perdas contadas como avanço. A redação neutra é a única fiel.
 */
const SIGNIFICA_MUDANCAS =
  "Quantas vezes o agente registrou que um cliente mudou de passo no atendimento — o sinal de que a conversa andou, e não só aconteceu. Inclui as mudanças para fechado e para perdido, então não leia como só progresso. Cartão movido à mão no quadro não entra aqui.";

/**
 * O numerador soma DUAS fontes com garantias diferentes: o runtime atual
 * deduplica por episódio aberto; o antigo só ignora repetição dentro de 5s com a
 * mesma razão. "Conta uma vez só" seria verdade para metade do número, e "modo
 * antigo do sistema" seria jargão que o dono da clínica não sabe se o afeta — a
 * frase entrega a CONSEQUÊNCIA (leia como estimativa) e para por aí.
 */
const SIGNIFICA_AJUDA =
  "Conversas que o agente passou para um atendente humano, a cada 100 mensagens recebidas. Leia como estimativa: no geral o mesmo caso conta uma vez só, mesmo que o cliente peça ajuda várias vezes, mas em parte dos atendimentos ele pode contar mais de uma.";

/**
 * Uma ajuda em 5.000 mensagens é 0,02 a cada 100 — com uma casa decimal isso
 * vira "0", que lê como "nunca precisou de gente". É o mesmo zero lisonjeiro
 * dos outros números do bloco, só que produzido pelo formatador. Exportada por
 * ser o único jeito de alcançar o ramo `< 0,1`: a org de prova não o produz.
 */
export function taxaDeAjuda(rate: number, t: (texto: string) => string = (texto) => texto): string {
  if (rate <= 0) return "0";
  const porCem = rate * 100;
  if (porCem < 0.1) return t("menos de 0,1 a cada 100");
  return `${porCem.toLocaleString("pt-BR", { maximumFractionDigits: 1 })} ${t("a cada 100")}`;
}

/**
 * Sem atendimento nenhum no período, "0 casos precisaram de uma pessoa" LÊ como
 * "sua IA deu conta de tudo" — a mentira mais lisonjeira que este bloco poderia
 * contar, e a mais fácil de acreditar. O zero continua lá (é o valor certo); o
 * que muda é a frase que diz do que ele é feito.
 */
const DESCRICAO_RESULTADO_SEM_ATIVIDADE =
  "Não houve atendimento neste período, então os zeros abaixo querem dizer \"nada aconteceu\", e não \"foi mal\". Mude as datas acima para um período com movimento.";

/**
 * A escolha da descrição olha SÓ `messages_received`, e recebe o `outcome`
 * inteiro de propósito: é o que torna sabotável — se alguém voltar a somar
 * `cost_cents` aqui, o teste fica vermelho.
 *
 * O guarda anterior usava custo como SUBSTITUTO de "houve atendimento", e
 * substituto não é evidência: `llm_calls` inclui `connection_test` (script de
 * ops) e as chamadas do flywheel, cujo cron julga turnos PASSADOS e carimba o
 * custo no dia em que rodou. Num período sem atendimento nenhum, o custo do cron
 * apagaria justamente a ressalva que existe para impedir a leitura lisonjeira.
 * O fato exato já era calculado na rota; só faltava chegar ao payload.
 */
export function descricaoResultado(
  outcome: EvolutionPayload["outcome"],
  t: (texto: string) => string = (texto) => texto,
): string {
  return t(outcome.messages_received > 0 ? DESCRICAO_RESULTADO : DESCRICAO_RESULTADO_SEM_ATIVIDADE);
}

function num(n: number): string {
  return n.toLocaleString("pt-BR");
}

function diaCurto(s: string, idioma: string): string {
  return new Date(`${s}T00:00:00Z`).toLocaleDateString(idioma, {
    day: "2-digit",
    month: "2-digit",
    timeZone: "UTC",
  });
}

function Bloco({
  passo,
  titulo,
  descricao,
  children,
  testId,
}: {
  passo: string;
  titulo: string;
  descricao: string;
  children: React.ReactNode;
  testId: string;
}) {
  return (
    <section className="flex flex-col gap-4" data-testid={testId}>
      <div className="flex items-start gap-3 border-b border-border/60 pb-3">
        <span
          aria-hidden="true"
          className="mt-0.5 inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-md border border-border bg-surface-elevated text-xs font-semibold tabular-nums text-text-muted"
        >
          {passo}
        </span>
        <div className="min-w-0 space-y-0.5">
          <h2 className="text-base font-semibold tracking-tight text-text">{titulo}</h2>
          <p className="text-sm leading-relaxed text-text-muted">{descricao}</p>
        </div>
      </div>
      {children}
    </section>
  );
}

function StatCard({
  rotulo,
  valor,
  significa,
  tone = "default",
  icon,
}: {
  rotulo: string;
  valor: string;
  /** O que o número quer dizer. Nunca opcional: número sozinho não informa. */
  significa: string;
  tone?: KpiTone;
  icon?: React.ReactNode;
}) {
  return (
    <KpiMetricCard
      label={rotulo}
      value={valor}
      hint={significa}
      tone={tone}
      icon={icon}
      prominent
    />
  );
}

/**
 * Estado vazio que ENSINA. Um traço mudo aqui seria falha de produto: num tenant
 * recém-instalado o vazio é a REGRA, não a exceção, e é a primeira coisa que o
 * dono do negócio vê. Então o vazio diz o que é aquilo, por que está vazio, e
 * qual é a tela onde ele deixa de estar.
 */
function Vazio({
  texto,
  acoes,
}: {
  texto: string;
  acoes?: Array<{ href: string; label: string }>;
}) {
  return (
    <div className="flex flex-col items-start gap-2.5 rounded-md border border-dashed border-border/70 bg-surface-elevated/30 p-3.5">
      <p className="text-sm leading-relaxed text-text-muted">{texto}</p>
      {acoes && acoes.length > 0 && (
        <div className="flex flex-wrap gap-x-4 gap-y-1.5">
          {acoes.map((a) => (
            <Link
              key={a.href}
              href={a.href}
              className="rounded-xs text-sm font-medium text-accent underline underline-offset-4 transition-colors hover:text-accent-hover focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring"
            >
              {a.label}
            </Link>
          ))}
        </div>
      )}
    </div>
  );
}

function GraficoDiario({
  titulo,
  significa,
  dados,
  cor,
  badgeVariant = "neutral",
  vazio,
}: {
  titulo: string;
  significa: string;
  dados: Array<{ day: string; value: number }>;
  cor: string;
  badgeVariant?: BadgeProps["variant"];
  vazio: React.ReactNode;
}) {
  const uid = React.useId().replace(/:/g, "");
  const gradId = `evolution-area-${uid}`;
  const tagDoIdioma = useTagDeIdioma();
  const t = useT();
  const temDado = dados.some((p) => p.value > 0);
  const total = dados.reduce((acc, p) => acc + p.value, 0);
  const pico = dados.reduce((max, p) => Math.max(max, p.value), 0);

  return (
    <ChartCard
      title={titulo}
      description={significa}
      action={
        temDado ? (
          <div className="flex flex-wrap items-center gap-1.5">
            <Badge variant={badgeVariant} className="tabular-nums">
              {t("Total")}: {num(total)}
            </Badge>
            <Badge variant="neutral" className="tabular-nums">
              {t("Pico")}: {num(pico)}
            </Badge>
          </div>
        ) : null
      }
    >
      {!temDado ? (
        vazio
      ) : (
        <div className="w-full">
          <ResponsiveContainer width="100%" height={184}>
            <AreaChart data={dados} margin={{ top: 6, right: 8, bottom: 0, left: 0 }}>
              <defs>
                <linearGradient id={gradId} x1="0" y1="0" x2="0" y2="1">
                  <stop offset="5%" stopColor={cor} stopOpacity={0.22} />
                  <stop offset="95%" stopColor={cor} stopOpacity={0} />
                </linearGradient>
              </defs>
              <CartesianGrid {...CHART_GRID_PROPS} />
              <XAxis
                dataKey="day"
                tickFormatter={(v) => diaCurto(String(v), tagDoIdioma)}
                tick={CHART_AXIS_TICK}
                tickLine={false}
                axisLine={false}
                interval="preserveStartEnd"
              />
              <YAxis
                tick={CHART_AXIS_TICK}
                tickLine={false}
                axisLine={false}
                allowDecimals={false}
                tickFormatter={num}
                width={36}
              />
              <Tooltip
                cursor={CHART_CURSOR_LINE}
                content={({ active, payload: items, label }) => (
                  <ChartTooltip
                    active={active}
                    payload={items as ReadonlyArray<ChartTooltipItem> | undefined}
                    label={label}
                    labelFormatter={(l) => diaCurto(String(l), tagDoIdioma)}
                    valueFormatter={(val) => num(val)}
                  />
                )}
              />
              <Area
                type="monotone"
                dataKey="value"
                name={t("no dia")}
                stroke={cor}
                strokeWidth={2}
                fill={`url(#${gradId})`}
                dot={false}
                activeDot={{ r: 4, fill: cor, strokeWidth: 2, stroke: CHART_COLORS.surface }}
              />
            </AreaChart>
          </ResponsiveContainer>
        </div>
      )}
    </ChartCard>
  );
}

function Ranking({
  titulo,
  significa,
  contagem,
  cor = CHART_COLORS.accent,
  vazio,
}: {
  titulo: string;
  significa: string;
  contagem: Record<string, number>;
  cor?: string;
  vazio: React.ReactNode;
}) {
  const t = useT();
  const linhas = Object.entries(contagem)
    .sort((a, b) => b[1] - a[1])
    .slice(0, 8);
  const maior = linhas[0]?.[1] ?? 0;
  const total = Object.values(contagem).reduce((acc, qtd) => acc + qtd, 0);

  return (
    <ChartCard
      title={titulo}
      description={significa}
      action={
        linhas.length > 0 ? (
          <Badge variant="neutral" className="tabular-nums">
            {t("Total")}: {num(total)}
          </Badge>
        ) : null
      }
    >
      {linhas.length === 0 ? (
        vazio
      ) : (
        <ul className="flex flex-col gap-3">
          {linhas.map(([nome, qtd]) => (
            <li key={nome}>
              <HorizontalBarRow
                label={<span title={nome}>{nome}</span>}
                valueLabel={num(qtd)}
                secondaryLabel={total > 0 ? `${Math.round((qtd / total) * 100)}%` : undefined}
                percent={maior > 0 ? Math.max(4, (qtd / maior) * 100) : 0}
                color={cor}
              />
            </li>
          ))}
        </ul>
      )}
    </ChartCard>
  );
}

function Carregando() {
  const t = useT();
  return (
    <div
      className="flex flex-col gap-8"
      data-testid="evolution-carregando"
      role="status"
      aria-busy="true"
    >
      <span className="sr-only">{t("Carregando…")}</span>
      <div className="flex flex-col gap-4">
        <div className="flex items-center gap-3 border-b border-border/60 pb-3">
          <Skeleton className="h-6 w-6 rounded-md" />
          <div className="space-y-1.5">
            <Skeleton className="h-4 w-48" />
            <Skeleton className="h-3.5 w-80 max-w-full" />
          </div>
        </div>
        <div className="grid gap-3 sm:grid-cols-3">
          {Array.from({ length: 3 }).map((_, i) => (
            <Card key={i} className="flex flex-col gap-2.5 p-4">
              <Skeleton className="h-3.5 w-32" />
              <Skeleton className="h-7 w-16" />
              <Skeleton className="h-3 w-full" />
            </Card>
          ))}
        </div>
        <Card className="flex flex-col gap-3 p-5">
          <Skeleton className="h-4 w-52" />
          <Skeleton className="h-3 w-72 max-w-full" />
          <div className="space-y-2.5 pt-1">
            {Array.from({ length: 3 }).map((_, i) => (
              <Skeleton key={i} className="h-10 w-full rounded-md" />
            ))}
          </div>
        </Card>
      </div>

      <div className="flex flex-col gap-4">
        <div className="flex items-center gap-3 border-b border-border/60 pb-3">
          <Skeleton className="h-6 w-6 rounded-md" />
          <div className="space-y-1.5">
            <Skeleton className="h-4 w-36" />
            <Skeleton className="h-3.5 w-72 max-w-full" />
          </div>
        </div>
        <div className="grid gap-4 lg:grid-cols-3">
          {Array.from({ length: 3 }).map((_, i) => (
            <Card key={i} className="flex flex-col gap-4 p-5">
              <div className="flex items-start justify-between gap-2">
                <div className="space-y-1.5">
                  <Skeleton className="h-4 w-36" />
                  <Skeleton className="h-3 w-48" />
                </div>
                <Skeleton className="h-5 w-16 rounded-full" />
              </div>
              <Skeleton className="h-44 w-full rounded-md" />
            </Card>
          ))}
        </div>
      </div>
    </div>
  );
}

export function EvolutionClient({ defaultRange }: { defaultRange: { from: string; to: string } }) {
  const t = useT();
  const [from, setFrom] = React.useState(defaultRange.from);
  const [to, setTo] = React.useState(defaultRange.to);
  const q = useEvolution({ from, to });

  return (
    <div className="flex flex-col gap-8">
      <Card className="flex flex-col gap-4 border-border/80 bg-surface p-4 shadow-xs sm:flex-row sm:items-end sm:justify-between">
        <div className="flex items-start gap-3">
          <span
            aria-hidden="true"
            className="mt-0.5 inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-md border border-border bg-surface-elevated text-text-muted"
          >
            <CalendarBlank size={16} aria-hidden="true" />
          </span>
          <div className="min-w-0 space-y-0.5">
            <p className="text-sm font-semibold text-text">{t("Período analisado")}</p>
            <p className="text-xs leading-relaxed text-text-muted">
              {t(
                "Todos os números desta página são só deste intervalo. Mude as datas para comparar um mês com o outro.",
              )}
            </p>
          </div>
        </div>
        <div className="flex flex-wrap items-end gap-3">
          <div className="space-y-1">
            <Label htmlFor="evolution-de" className="text-xs font-medium text-text-muted">
              {t("De")}
            </Label>
            <Input
              id="evolution-de"
              type="date"
              value={from}
              max={to}
              className="tabular-nums"
              onChange={(e) => setFrom(e.target.value)}
            />
          </div>
          <div className="space-y-1">
            <Label htmlFor="evolution-ate" className="text-xs font-medium text-text-muted">
              {t("Até")}
            </Label>
            <Input
              id="evolution-ate"
              type="date"
              value={to}
              min={from}
              className="tabular-nums"
              onChange={(e) => setTo(e.target.value)}
            />
          </div>
        </div>
      </Card>

      {q.error ? (
        <Card
          className="flex items-start gap-3 border-error/30 bg-error-bg/40 p-5 text-sm text-text"
          data-testid="evolution-erro"
        >
          <WarningOctagon size={18} className="mt-0.5 shrink-0 text-error-fg" aria-hidden />
          <p className="leading-relaxed">
            {t(
              "Não conseguimos carregar os números agora. Recarregue a página em alguns instantes — se continuar assim, avise quem cuida da sua instalação.",
            )}
          </p>
        </Card>
      ) : !q.data ? (
        <Carregando />
      ) : (
        <Conteudo payload={q.data} />
      )}
    </div>
  );
}

function Conteudo({ payload }: { payload: NonNullable<ReturnType<typeof useEvolution>["data"]> }) {
  const t = useT();
  const { learned, activity, outcome, gaps } = payload;

  const soma = (s: Array<{ value: number }>) => s.reduce((a, p) => a + p.value, 0);
  // Contagens SEPARADAS, não um booleano só: cada frase de "nada travando" é uma
  // afirmação sobre uma fonte diferente, e um guarda único as autorizaria todas
  // com a evidência de uma. Ver o comentário em EvolutionGaps.
  const buscas = soma(activity.series.knowledge_searches);
  const decisoes = soma(activity.series.router_decisions);

  return (
    <>
      <Bloco
        passo="01"
        testId="bloco-aprendeu"
        titulo={t("O que seu agente aprendeu")}
        descricao={t("Tudo o que entrou na cabeça dele neste período, e de onde veio.")}
      >
        <div className="grid gap-3 sm:grid-cols-3">
          <StatCard
            rotulo={t("Regras que você ensinou")}
            valor={num(learned.memory_entries)}
            significa={t(
              "Instruções publicadas na Memória da IA. Valem para toda conversa, de todos os agentes.",
            )}
            tone="accent"
            icon={<Brain size={16} aria-hidden="true" />}
          />
          <StatCard
            rotulo={t("Melhorias que você aprovou")}
            valor={num(learned.proposals_applied)}
            significa={t(
              "Sugestões que o sistema tirou dos próprios atendimentos e que você revisou e aceitou.",
            )}
            tone="warning"
            icon={<Lightbulb size={16} aria-hidden="true" />}
          />
          <StatCard
            rotulo={t("Habilidades instaladas")}
            valor={num(learned.skills_installed)}
            significa={t(
              "Skills que o agente passou a carregar quando a conversa pede — por exemplo, fechar um agendamento.",
            )}
            tone="info"
            icon={<PuzzlePiece size={16} aria-hidden="true" />}
          />
        </div>
        <ChartCard
          title={t("Linha do tempo do aprendizado")}
          description={t(
            "Cada linha é uma coisa nova que o agente passou a saber, na ordem em que aconteceu.",
          )}
          action={
            learned.timeline.length > 0 ? (
              <Badge variant="neutral" className="tabular-nums">
                {t("Total")}: {num(learned.timeline.length)}
              </Badge>
            ) : null
          }
        >
          {learned.timeline.length === 0 ? (
            // Um só texto, e não dois: a linha do tempo é montada das MESMAS três
            // fontes dos três contadores acima, então `timeline.length === 0` é
            // equivalente a "os três contadores são zero". O ramo "aprendeu algo
            // mas não tem data" era inalcançável.
            <Vazio
              texto={t(
                "Seu agente ainda não aprendeu nada neste período. Ele aprende de três jeitos: você publica uma regra na Memória da IA, aprova uma sugestão de melhoria na aba Propostas do agente, ou instala uma habilidade em Skills da IA.",
              )}
              acoes={[
                { href: "/app/ai/memory", label: t("Publicar uma regra") },
                { href: "/app/ai/agents", label: t("Ver sugestões de melhoria") },
                { href: "/app/ai/skills", label: t("Instalar uma habilidade") },
              ]}
            />
          ) : (
            <EvolutionTimeline items={learned.timeline} />
          )}
        </ChartCard>
      </Bloco>

      <Bloco
        passo="02"
        testId="bloco-fez"
        titulo={t("O que ele fez")}
        descricao={t("O trabalho do dia a dia: quantas vezes ele usou cada recurso que você deu a ele.")}
      >
        <div className="grid gap-4 lg:grid-cols-3">
          <GraficoDiario
            titulo={t("Habilidades usadas")}
            significa={t(
              "Quantas vezes o agente puxou uma habilidade especializada para dar conta da conversa.",
            )}
            dados={activity.series.skill_activations}
            cor={CHART_COLORS.accent}
            badgeVariant="default"
            vazio={
              <Vazio
                texto={t(
                  "Nenhuma habilidade foi usada. Ou o agente ainda não tem nenhuma instalada, ou as conversas do período não pediram nenhuma.",
                )}
                acoes={[{ href: "/app/ai/skills", label: t("Ver habilidades disponíveis") }]}
              />
            }
          />
          <GraficoDiario
            titulo={t("Conversas encaminhadas")}
            significa={t(
              "Quantas vezes o sistema leu o que o cliente queria e escolheu qual atendimento devia responder.",
            )}
            dados={activity.series.router_decisions}
            cor={CHART_COLORS.info}
            badgeVariant="info"
            vazio={
              <Vazio
                texto={t(
                  "Nenhuma conversa foi encaminhada. Isso só acontece em números que têm um roteador configurado — sem ele, tudo cai no atendimento padrão.",
                )}
                acoes={[{ href: "/app/ai/routers", label: t("Configurar um roteador") }]}
              />
            }
          />
          <GraficoDiario
            titulo={t("Consultas aos seus materiais")}
            significa={t(
              "Quantas vezes o agente foi procurar a resposta no que você escreveu, em vez de improvisar.",
            )}
            dados={activity.series.knowledge_searches}
            cor={CHART_SERIES_PALETTE[4]}
            badgeVariant="success"
            vazio={
              <Vazio
                texto={t(
                  "O agente não consultou seus materiais. Ou não há nada publicado na base de conhecimento, ou as conversas não chegaram a precisar.",
                )}
                acoes={[{ href: "/app/ai/knowledge/sources", label: t("Publicar material") }]}
              />
            }
          />
        </div>
        {/* Série SEPARADA de propósito (#1877): a busca de quem atende não é
            trabalho do agente nem pergunta de cliente, e somá-la ao gráfico
            acima faria o painel mentir sobre os dois. */}
        <GraficoDiario
          titulo={t("Consultas da equipe ao acervo")}
          significa={t(
            "Quantas vezes alguém da equipe perguntou ao acervo pela caixa ao lado da conversa. Não entra nos números do agente.",
          )}
          dados={activity.series.knowledge_searches_equipe}
          cor={CHART_COLORS.warning}
          badgeVariant="warning"
          vazio={
            <Vazio
              texto={t("Ninguém da equipe consultou o acervo pela conversa neste período.")}
              acoes={[{ href: "/app/inbox", label: t("Ver conversas") }]}
            />
          }
        />
        <div className="grid gap-4 md:grid-cols-2">
          <Ranking
            titulo={t("Habilidades mais usadas")}
            significa={t("Onde o agente mais precisou de conhecimento especializado.")}
            contagem={activity.by_skill}
            cor={CHART_COLORS.accent}
            vazio={
              <Vazio
                texto={t("Nenhuma habilidade foi usada neste período, então não há o que ranquear.")}
                acoes={[{ href: "/app/ai/skills", label: t("Ver habilidades disponíveis") }]}
              />
            }
          />
          <Ranking
            titulo={t("Assuntos mais procurados")}
            significa={t(
              "O que os clientes mais quiseram, segundo o que o roteador entendeu de cada conversa.",
            )}
            contagem={activity.by_intent}
            cor={CHART_COLORS.info}
            vazio={
              <Vazio
                texto={t(
                  "Nenhuma conversa foi classificada por assunto. Os assuntos são os que você cadastra no roteador do seu número.",
                )}
                acoes={[{ href: "/app/ai/routers", label: t("Cadastrar assuntos") }]}
              />
            }
          />
        </div>
      </Bloco>

      <Bloco
        passo="03"
        testId="bloco-resultado"
        titulo={t("O que mudou no resultado")}
        descricao={descricaoResultado(outcome, t)}
      >
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
          <StatCard
            rotulo={t("Negócios fechados pelo agente")}
            valor={num(outcome.won)}
            significa={t(SIGNIFICA_GANHOS)}
            tone="success"
            icon={<CheckCircle size={16} aria-hidden="true" />}
          />
          <StatCard
            rotulo={t("Negócios perdidos pelo agente")}
            valor={num(outcome.lost)}
            significa={t(SIGNIFICA_PERDIDOS)}
            tone="error"
            icon={<XCircle size={16} aria-hidden="true" />}
          />
          <StatCard
            rotulo={t("Mudanças de passo no atendimento")}
            valor={num(outcome.stage_transitions)}
            significa={t(SIGNIFICA_MUDANCAS)}
            tone="info"
            icon={<FlowArrow size={16} aria-hidden="true" />}
          />
          <StatCard
            rotulo={t("Casos que precisaram de uma pessoa")}
            valor={taxaDeAjuda(outcome.handoff_rate, t)}
            significa={t(SIGNIFICA_AJUDA)}
            tone={outcome.handoff_rate > 0 ? "warning" : "default"}
            icon={<Users size={16} aria-hidden="true" />}
          />
          <StatCard
            rotulo={t("Custo da IA no período")}
            valor={usd.format(outcome.cost_cents / 100)}
            significa={t("O que você pagou aos provedores de IA para tudo isto acontecer.")}
            tone="default"
            icon={<Receipt size={16} aria-hidden="true" />}
          />
        </div>
      </Bloco>

      <Bloco
        passo="04"
        testId="bloco-travando"
        titulo={t("O que está travando")}
        descricao={t(
          "Cada linha aqui é uma coisa que está limitando seu agente, e o que fazer a respeito — às vezes você mesmo, às vezes quem cuida da sua instalação.",
        )}
      >
        <EvolutionGaps gaps={gaps} buscas={buscas} decisoes={decisoes} />
      </Bloco>
    </>
  );
}
