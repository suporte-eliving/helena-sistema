"use client";

/**
 * Relatório "PERDAS" (issue #1537) — por motivo, por categoria e pela etapa de
 * onde o negócio saiu, em quantidade e em valor POR MOEDA.
 *
 * As tabelas são as chaves de `agruparPerdas`, na ordem que ela devolve (maior
 * primeiro): a conta mora em `lib/metrics/perdas.ts`, testada, e esta tela só
 * apresenta — reimplementar a soma aqui faria a tela e o teste dizerem coisas
 * diferentes.
 *
 * Só manager+ (a rota é manager+): é o funil inteiro, não o pedaço de quem
 * olha.
 */
import { CHART_COLORS, CHART_SERIES_PALETTE } from "@/components/charts";
import { useT } from "@/hooks/i18n/useT";
import { rotuloDoMotivoDePerda } from "@/lib/schemas/leads";
import { SEM_CATEGORIA, SEM_ETAPA, SEM_MOEDA, SEM_MOTIVO } from "@/lib/metrics/perdas";
import { usePerdasMetrics } from "@/hooks/metrics/usePerdasMetrics";
import { formatValorDoNegocio } from "@/lib/money";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";

function formataMoeda(moeda: string, cents: number): string {
  if (!/^[A-Z]{3}$/.test(moeda)) return "—";
  return formatValorDoNegocio(cents, moeda);
}

/** Os rótulos que o SERVIDOR põe no lugar da ausência: texto do produto, traduzível. */
const SENTINELAS = new Set<string>([SEM_MOTIVO, SEM_CATEGORIA, SEM_ETAPA, SEM_MOEDA]);

function Bloco({
  titulo,
  linhas,
  coluna,
  corBarra,
  rotulo = (chave) => chave,
}: {
  titulo: string;
  linhas: Array<{ chave: string; quantidade: number }>;
  coluna: string;
  corBarra: string;
  /** O que exibir no lugar da chave; nome de etapa e motivo próprio são dado. */
  rotulo?: (chave: string) => string;
}) {
  const t = useT();
  const total = linhas.reduce((acc, l) => acc + l.quantidade, 0);
  const max = Math.max(1, ...linhas.map((l) => l.quantidade));

  return (
    <div className="space-y-3 rounded-md border border-border/75 bg-surface-elevated/30 p-3.5">
      <div className="flex items-center justify-between gap-2">
        <h3 className="text-sm font-semibold text-text">{t(titulo)}</h3>
        {linhas.length > 0 ? (
          <span className="rounded-full border border-border bg-surface px-2 py-0.5 text-xs font-medium tabular-nums text-text-muted">
            {total}
          </span>
        ) : null}
      </div>
      {linhas.length === 0 ? (
        <p className="text-sm text-muted-foreground">{t("Nenhuma perda na janela.")}</p>
      ) : (
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>{t(coluna)}</TableHead>
              <TableHead className="text-right">{t("Negócios")}</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {linhas.map((linha) => {
              const largura = Math.max(0, Math.min(100, Math.round((linha.quantidade / max) * 100)));
              const participacao = total > 0 ? Math.round((linha.quantidade / total) * 100) : 0;
              return (
                <TableRow key={linha.chave}>
                  <TableCell className="max-md:wrap-anywhere">
                    <div className="flex flex-col gap-1.5">
                      <div className="flex items-baseline justify-between gap-2">
                        <span className="min-w-0 md:truncate">
                          {SENTINELAS.has(linha.chave) ? t(linha.chave) : rotulo(linha.chave)}
                        </span>
                        <span className="shrink-0 text-xs tabular-nums text-text-muted">
                          {participacao}%
                        </span>
                      </div>
                      <div className="h-1.5 w-full overflow-hidden rounded-full bg-surface-elevated">
                        <div
                          className="h-full rounded-full transition-[width] duration-300"
                          style={{ width: `${largura}%`, backgroundColor: corBarra }}
                        />
                      </div>
                    </div>
                  </TableCell>
                  <TableCell className="align-top text-right font-medium tabular-nums">
                    {linha.quantidade}
                  </TableCell>
                </TableRow>
              );
            })}
          </TableBody>
        </Table>
      )}
    </div>
  );
}

export function PerdasPanel() {
  const t = useT();
  const { data, isLoading, isError } = usePerdasMetrics();
  if (isLoading) {
    return (
      <Card aria-busy="true" aria-label={t("Perdas")}>
        <CardHeader>
          <CardTitle className="text-base">{t("Perdas")}</CardTitle>
        </CardHeader>
        <CardContent className="grid gap-4 md:grid-cols-3">
          <Skeleton className="h-32 w-full" />
          <Skeleton className="h-32 w-full" />
          <Skeleton className="h-32 w-full" />
        </CardContent>
      </Card>
    );
  }
  if (isError || !data)
    return <p className="text-sm text-destructive">{t("Erro ao carregar o relatório de perdas.")}</p>;

  const relatorio = data.data;

  return (
    <Card>
      <CardHeader className="pb-4">
        <CardTitle className="text-base">{t("Perdas")}</CardTitle>
        <p className="text-xs text-muted-foreground">
          {t("Por motivo, categoria e etapa de saída — quantidade e valor por moeda.")}
          {relatorio.truncado ? ` ${t("Cortado no limite de leitura.")}` : ""}
        </p>
      </CardHeader>
      <CardContent className="grid gap-4 md:grid-cols-3">
        <Bloco
          titulo="Por motivo"
          linhas={relatorio.porMotivo}
          coluna="Motivo"
          corBarra={CHART_COLORS.error}
          rotulo={(motivo) => {
            const canonico = rotuloDoMotivoDePerda(motivo);
            return canonico === motivo ? motivo : t(canonico);
          }}
        />
        <Bloco
          titulo="Por categoria"
          linhas={relatorio.porCategoria}
          coluna="Categoria"
          corBarra={CHART_COLORS.warning}
        />
        <Bloco
          titulo="Por etapa de saída"
          linhas={relatorio.porEtapa}
          coluna="Etapa"
          corBarra={CHART_SERIES_PALETTE[1]}
        />

        <div className="space-y-2 border-t border-border/70 pt-4 md:col-span-3">
          <h3 className="text-sm font-semibold text-text">{t("Valor por moeda")}</h3>
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>{t("Moeda")}</TableHead>
                <TableHead className="text-right">{t("Negócios")}</TableHead>
                <TableHead className="text-right">{t("Valor")}</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {relatorio.porMoeda.map((m) => (
                <TableRow key={m.moeda}>
                  <TableCell className="font-medium">
                    {m.moeda === SEM_MOEDA ? t(SEM_MOEDA) : m.moeda}
                  </TableCell>
                  <TableCell className="text-right tabular-nums">{m.quantidade}</TableCell>
                  <TableCell className="text-right font-medium tabular-nums">
                    {formataMoeda(m.moeda, m.valor_cents)}
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
          <p className="text-xs text-muted-foreground">
            {t("Moedas nunca são somadas entre si: cada balde é o total da própria moeda.")}
          </p>
        </div>
      </CardContent>
    </Card>
  );
}
