import { Document, Page, StyleSheet, Text, View, renderToBuffer } from "@react-pdf/renderer";
import React from "react";

import type { MarketingCostBreakdown } from "@/lib/channels/marketing/contracts";
import type {
  AggregatedMetricTotals,
  BestPostingTimesResult,
  IncludedOrganizationRef,
  NetworkMetricSummary,
} from "./queries";
import { CROSS_NETWORK_REACH_METHODOLOGY_NOTE } from "./queries";

export interface MarketingExportableReport {
  title: string;
  organizationName: string;
  brandName?: string | null;
  accentHex?: string;
  generatedAtIso?: string;
  includedOrganizations?: IncludedOrganizationRef[];
  period: {
    fromDate: string;
    toDate: string;
    spanDays?: number;
  };
  previousPeriod?: {
    fromDate: string;
    toDate: string;
    spanDays?: number;
  } | null;
  totals: AggregatedMetricTotals & {
    publishedDeliveriesCount: number;
    crossNetworkReachTotal: null;
    reachMethodologyNote?: string;
  };
  comparison?: {
    previousPublishedDeliveriesCount: number;
    publishedDeliveriesDeltaPct: number | null;
    impressionsDeltaPct: number | null;
    viewsDeltaPct: number | null;
    interactionsDeltaPct: number | null;
    clicksDeltaPct: number | null;
  } | null;
  byNetwork: NetworkMetricSummary[];
  topPosts: Array<{
    title: string;
    networkLabel: string;
    publishedAt: string;
    impressions: number | null;
    reach: number | null;
    interactions: number | null;
    clicks: number | null;
    permalink?: string | null;
  }>;
  bestPostingTimes: BestPostingTimesResult;
  costs: MarketingCostBreakdown;
}

const FORMULA_DANGEROUS_START = /^[\s]*[=+\-@|\t\r]/;

/**
 * Neutraliza ataques de CSV Injection (OWASP) prefixando apóstrofo `'`
 * quando uma célula textual inicia com `=`, `+`, `-`, `@`, `|`, TAB ou CR,
 * além de aplicar escape padrão RFC 4180.
 */
export function sanitizeCsvCell(value: string | number | boolean | null | undefined): string {
  if (value === null || value === undefined) {
    return "Indisponível";
  }
  if (typeof value === "number") {
    return Number.isFinite(value) ? String(value) : "Indisponível";
  }
  if (typeof value === "boolean") {
    return value ? "Sim" : "Não";
  }

  let safe = value;
  if (FORMULA_DANGEROUS_START.test(safe)) {
    safe = `'${safe}`;
  }

  if (/[",\r\n;]/.test(safe) || safe.startsWith("'")) {
    return `"${safe.replace(/"/g, '""')}"`;
  }
  return safe;
}

function csvRow(cells: Array<string | number | boolean | null | undefined>): string {
  return cells.map(sanitizeCsvCell).join(",");
}

function formatMetricPt(val: number | null | undefined): string {
  if (val === null || val === undefined || !Number.isFinite(val)) {
    return "Indisponível";
  }
  return String(Math.round(val));
}

function formatDeltaPt(pct: number | null | undefined): string {
  if (pct === null || pct === undefined || !Number.isFinite(pct)) {
    return "Indisponível";
  }
  const sign = pct > 0 ? "+" : "";
  return `${sign}${pct.toFixed(2)}%`;
}

function formatCentsPt(cents: number | null | undefined, currency = "BRL"): string {
  if (cents === null || cents === undefined || !Number.isFinite(cents)) {
    return "Indisponível";
  }
  const major = (cents / 100).toFixed(2).replace(".", ",");
  return `${currency} ${major}`;
}

/**
 * Gera relatório CSV com UTF-8 BOM (`\uFEFF`), cabeçalhos em PT-BR,
 * distinção estrita de `Indisponível` (`null` ≠ `0`) e blindagem contra CSV Injection.
 */
export function generateMarketingReportCsv(report: MarketingExportableReport): string {
  const lines: string[] = [];

  lines.push(csvRow(["Seção", "Indicador", "Valor Atual", "Variação vs Período Anterior", "Observação"]));
  lines.push(csvRow(["Cabeçalho", "Título do Relatório", report.title, "", ""]));
  lines.push(csvRow(["Cabeçalho", "Empresa", report.organizationName, "", report.brandName ?? ""]));
  lines.push(
    csvRow([
      "Cabeçalho",
      "Período Analisado",
      `${report.period.fromDate} a ${report.period.toDate}`,
      report.previousPeriod
        ? `Anterior: ${report.previousPeriod.fromDate} a ${report.previousPeriod.toDate}`
        : "Sem comparativo",
      "",
    ]),
  );

  lines.push(
    csvRow([
      "Resumo Geral",
      "Entregas Publicadas",
      report.totals.publishedDeliveriesCount,
      formatDeltaPt(report.comparison?.publishedDeliveriesDeltaPct),
      "",
    ]),
  );
  lines.push(
    csvRow([
      "Resumo Geral",
      "Impressões Totais",
      report.totals.impressions,
      formatDeltaPt(report.comparison?.impressionsDeltaPct),
      "",
    ]),
  );
  lines.push(
    csvRow([
      "Resumo Geral",
      "Visualizações de Vídeo/Conteúdo",
      report.totals.views,
      formatDeltaPt(report.comparison?.viewsDeltaPct),
      "",
    ]),
  );
  lines.push(
    csvRow([
      "Resumo Geral",
      "Interações Totais (Curtidas + Comentários + Compartilhamentos + Salvamentos)",
      report.totals.totalInteractions,
      formatDeltaPt(report.comparison?.interactionsDeltaPct),
      "",
    ]),
  );
  lines.push(
    csvRow([
      "Resumo Geral",
      "Cliques",
      report.totals.clicks,
      formatDeltaPt(report.comparison?.clicksDeltaPct),
      "",
    ]),
  );
  lines.push(
    csvRow([
      "Resumo Geral",
      "Alcance Consolidado Entre Redes",
      null,
      "Indisponível",
      report.totals.reachMethodologyNote ?? CROSS_NETWORK_REACH_METHODOLOGY_NOTE,
    ]),
  );

  lines.push("");
  lines.push(
    csvRow([
      "Métricas por Rede",
      "Rede Social",
      "Alcance Único na Rede",
      "Impressões",
      "Interações",
      "Cliques",
      "Salvamentos",
    ]),
  );
  for (const net of report.byNetwork) {
    lines.push(
      csvRow([
        "Métricas por Rede",
        net.networkLabel,
        net.reach,
        net.impressions,
        net.totalInteractions,
        net.clicks,
        net.saves,
      ]),
    );
  }

  lines.push("");
  lines.push(
    csvRow([
      "Melhores Conteúdos",
      "Título da Postagem",
      "Rede",
      "Data de Publicação",
      "Impressões",
      "Alcance na Rede",
      "Interações",
      "Cliques",
    ]),
  );
  for (const post of report.topPosts) {
    lines.push(
      csvRow([
        "Melhores Conteúdos",
        post.title,
        post.networkLabel,
        post.publishedAt.slice(0, 16).replace("T", " "),
        post.impressions,
        post.reach,
        post.interactions,
        post.clicks,
      ]),
    );
  }

  lines.push("");
  lines.push(
    csvRow([
      "Melhores Horários",
      "Dia da Semana",
      "Horário Local",
      "Publicações na Faixa",
      "Média de Interações",
      "Amostra Total",
      "Aviso Metodológico",
    ]),
  );
  if (report.bestPostingTimes.slots.length === 0) {
    lines.push(
      csvRow([
        "Melhores Horários",
        "Indisponível",
        "Indisponível",
        0,
        "Indisponível",
        report.bestPostingTimes.sampleSize,
        report.bestPostingTimes.warning ?? "",
      ]),
    );
  } else {
    for (const slot of report.bestPostingTimes.slots) {
      lines.push(
        csvRow([
          "Melhores Horários",
          slot.weekdayLabel,
          slot.hourLabel,
          slot.postsCount,
          slot.averageInteractions,
          report.bestPostingTimes.sampleSize,
          report.bestPostingTimes.warning ?? "Amostra suficiente",
        ]),
      );
    }
  }

  lines.push("");
  lines.push(csvRow(["Custos Operacionais", "Categoria", "Volume", "Valor Estimado", "Observação"]));
  lines.push(
    csvRow([
      "Custos Operacionais",
      "Inteligência Artificial (Redação e Assistência)",
      `${report.costs.aiUsage.callsCount} chamada(s)`,
      formatCentsPt(report.costs.aiUsage.costUsdCents, "USD"),
      `Tokens entrada: ${report.costs.aiUsage.inputTokens} | saída: ${report.costs.aiUsage.outputTokens}`,
    ]),
  );
  lines.push(
    csvRow([
      "Custos Operacionais",
      "Operações de Provedores Sociais",
      `${report.costs.socialProviderOps.operationsCount} operação(ões)`,
      formatCentsPt(
        report.costs.socialProviderOps.estimatedCostCents,
        report.costs.socialProviderOps.currency,
      ),
      "",
    ]),
  );
  lines.push(
    csvRow([
      "Custos Operacionais",
      "Armazenamento e Processamento de Mídia",
      `${report.costs.mediaStorageProcessing.assetsCount} arquivo(s) (${report.costs.mediaStorageProcessing.totalBytes} bytes)`,
      formatCentsPt(
        report.costs.mediaStorageProcessing.estimatedCostCents,
        report.costs.mediaStorageProcessing.currency,
      ),
      "",
    ]),
  );
  lines.push(
    csvRow([
      "Custos Operacionais",
      "Investimento em Anúncios Pagos",
      report.costs.paidAdsInvestment.connected ? "Conectado" : "Não conectado",
      report.costs.paidAdsInvestment.spendCents === null
        ? null
        : formatCentsPt(
            report.costs.paidAdsInvestment.spendCents,
            report.costs.paidAdsInvestment.currency,
          ),
      report.costs.paidAdsInvestment.note,
    ]),
  );

  return `\uFEFF${lines.join("\r\n")}\r\n`;
}

const pdfStyles = StyleSheet.create({
  page: {
    paddingTop: 32,
    paddingBottom: 40,
    paddingHorizontal: 32,
    fontFamily: "Helvetica",
    fontSize: 9.5,
    color: "#18181b",
    backgroundColor: "#ffffff",
  },
  headerBand: {
    borderBottomWidth: 2,
    paddingBottom: 10,
    marginBottom: 14,
  },
  orgLabel: {
    fontSize: 8.5,
    color: "#52525b",
    marginBottom: 2,
  },
  reportTitle: {
    fontSize: 16,
    fontFamily: "Helvetica-Bold",
    color: "#09090b",
    marginBottom: 4,
  },
  metaLine: {
    fontSize: 8.5,
    color: "#52525b",
  },
  section: {
    marginTop: 12,
    marginBottom: 6,
  },
  sectionTitle: {
    fontSize: 11,
    fontFamily: "Helvetica-Bold",
    color: "#18181b",
    marginBottom: 6,
    borderBottomWidth: 1,
    borderBottomColor: "#e4e4e7",
    paddingBottom: 3,
  },
  kpiGrid: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: 8,
  },
  kpiBox: {
    width: "31%",
    padding: 8,
    backgroundColor: "#fafafa",
    borderWidth: 1,
    borderColor: "#e4e4e7",
    borderRadius: 4,
    marginBottom: 6,
  },
  kpiLabel: {
    fontSize: 7.5,
    color: "#52525b",
    marginBottom: 2,
  },
  kpiValue: {
    fontSize: 12,
    fontFamily: "Helvetica-Bold",
    color: "#09090b",
  },
  kpiDelta: {
    fontSize: 7.5,
    color: "#3f3f46",
    marginTop: 2,
  },
  noteBox: {
    marginTop: 6,
    padding: 7,
    backgroundColor: "#f4f4f5",
    borderRadius: 4,
    fontSize: 8,
    color: "#3f3f46",
  },
  tableHeader: {
    flexDirection: "row",
    backgroundColor: "#f4f4f5",
    paddingVertical: 5,
    paddingHorizontal: 6,
    borderBottomWidth: 1,
    borderBottomColor: "#d4d4d8",
    fontFamily: "Helvetica-Bold",
    fontSize: 8,
  },
  tableRow: {
    flexDirection: "row",
    paddingVertical: 4.5,
    paddingHorizontal: 6,
    borderBottomWidth: 0.5,
    borderBottomColor: "#e4e4e7",
    fontSize: 8,
  },
  colWide: { width: "36%", paddingRight: 4 },
  colMid: { width: "16%", textAlign: "right" },
  footer: {
    position: "absolute",
    bottom: 18,
    left: 32,
    right: 32,
    fontSize: 7.5,
    color: "#71717a",
    borderTopWidth: 0.5,
    borderTopColor: "#e4e4e7",
    paddingTop: 5,
  },
});

/**
 * Gera um PDF binário `%PDF-` real e multi-seção usando `@react-pdf/renderer`,
 * contendo cabeçalho da empresa/marca, comparativo de período, métricas por rede
 * (com nota explícita sobre alcance não somável entre redes), top postagens e custos operacionais.
 */
export async function generateMarketingReportPdf(
  report: MarketingExportableReport,
): Promise<Buffer> {
  const accent = report.accentHex && /^#[0-9a-fA-F]{6}$/.test(report.accentHex)
    ? report.accentHex
    : "#506d48";

  const orgHeader = report.brandName
    ? `${report.organizationName} • Marca: ${report.brandName}`
    : report.organizationName;

  const periodText = report.previousPeriod
    ? `Período: ${report.period.fromDate} a ${report.period.toDate} | Comparativo anterior: ${report.previousPeriod.fromDate} a ${report.previousPeriod.toDate}`
    : `Período: ${report.period.fromDate} a ${report.period.toDate}`;

  const kpis = [
    {
      label: "Publicações confirmadas",
      value: String(report.totals.publishedDeliveriesCount),
      delta: formatDeltaPt(report.comparison?.publishedDeliveriesDeltaPct),
    },
    {
      label: "Impressões totais",
      value: formatMetricPt(report.totals.impressions),
      delta: formatDeltaPt(report.comparison?.impressionsDeltaPct),
    },
    {
      label: "Visualizações",
      value: formatMetricPt(report.totals.views),
      delta: formatDeltaPt(report.comparison?.viewsDeltaPct),
    },
    {
      label: "Interações totais",
      value: formatMetricPt(report.totals.totalInteractions),
      delta: formatDeltaPt(report.comparison?.interactionsDeltaPct),
    },
    {
      label: "Cliques",
      value: formatMetricPt(report.totals.clicks),
      delta: formatDeltaPt(report.comparison?.clicksDeltaPct),
    },
    {
      label: "Alcance somado entre redes",
      value: "Não aplicável",
      delta: "Veja tabela por rede",
    },
  ];

  const doc = React.createElement(
    Document,
    {
      title: report.title,
      author: report.organizationName,
      subject: "Relatório Executivo de Marketing",
    },
    React.createElement(
      Page,
      { size: "A4", style: pdfStyles.page },
      React.createElement(
        View,
        { style: [pdfStyles.headerBand, { borderBottomColor: accent }] },
        React.createElement(Text, { style: pdfStyles.orgLabel }, orgHeader),
        React.createElement(Text, { style: pdfStyles.reportTitle }, report.title),
        React.createElement(Text, { style: pdfStyles.metaLine }, periodText),
      ),

      // Seção 1: Resumo e Comparativo
      React.createElement(
        View,
        { style: pdfStyles.section },
        React.createElement(Text, { style: pdfStyles.sectionTitle }, "1. Resumo Executivo e Variação"),
        React.createElement(
          View,
          { style: pdfStyles.kpiGrid },
          ...kpis.map((item, idx) =>
            React.createElement(
              View,
              { key: `kpi-${idx}`, style: pdfStyles.kpiBox },
              React.createElement(Text, { style: pdfStyles.kpiLabel }, item.label),
              React.createElement(Text, { style: pdfStyles.kpiValue }, item.value),
              React.createElement(Text, { style: pdfStyles.kpiDelta }, `Variação: ${item.delta}`),
            ),
          ),
        ),
        React.createElement(
          Text,
          { style: pdfStyles.noteBox },
          report.totals.reachMethodologyNote ?? CROSS_NETWORK_REACH_METHODOLOGY_NOTE,
        ),
      ),

      // Seção 2: Métricas por Rede Social
      React.createElement(
        View,
        { style: pdfStyles.section },
        React.createElement(Text, { style: pdfStyles.sectionTitle }, "2. Desempenho e Alcance por Rede Social"),
        React.createElement(
          View,
          { style: pdfStyles.tableHeader },
          React.createElement(Text, { style: pdfStyles.colWide }, "Rede Social"),
          React.createElement(Text, { style: pdfStyles.colMid }, "Alcance na Rede"),
          React.createElement(Text, { style: pdfStyles.colMid }, "Impressões"),
          React.createElement(Text, { style: pdfStyles.colMid }, "Interações"),
          React.createElement(Text, { style: pdfStyles.colMid }, "Cliques"),
        ),
        ...(report.byNetwork.length === 0
          ? [
              React.createElement(
                View,
                { key: "net-empty", style: pdfStyles.tableRow },
                React.createElement(
                  Text,
                  null,
                  "Nenhuma medição por rede registrada no intervalo selecionado.",
                ),
              ),
            ]
          : report.byNetwork.map((net, idx) =>
              React.createElement(
                View,
                { key: `net-${idx}`, style: pdfStyles.tableRow },
                React.createElement(Text, { style: pdfStyles.colWide }, net.networkLabel),
                React.createElement(Text, { style: pdfStyles.colMid }, formatMetricPt(net.reach)),
                React.createElement(Text, { style: pdfStyles.colMid }, formatMetricPt(net.impressions)),
                React.createElement(
                  Text,
                  { style: pdfStyles.colMid },
                  formatMetricPt(net.totalInteractions),
                ),
                React.createElement(Text, { style: pdfStyles.colMid }, formatMetricPt(net.clicks)),
              ),
            )),
      ),

      // Seção 3: Top Postagens e Melhores Horários
      React.createElement(
        View,
        { style: pdfStyles.section },
        React.createElement(Text, { style: pdfStyles.sectionTitle }, "3. Melhores Conteúdos do Período"),
        React.createElement(
          View,
          { style: pdfStyles.tableHeader },
          React.createElement(Text, { style: pdfStyles.colWide }, "Postagem"),
          React.createElement(Text, { style: pdfStyles.colMid }, "Rede"),
          React.createElement(Text, { style: pdfStyles.colMid }, "Impressões"),
          React.createElement(Text, { style: pdfStyles.colMid }, "Alcance"),
          React.createElement(Text, { style: pdfStyles.colMid }, "Interações"),
        ),
        ...(report.topPosts.length === 0
          ? [
              React.createElement(
                View,
                { key: "post-empty", style: pdfStyles.tableRow },
                React.createElement(Text, null, "Sem postagens publicadas neste recorte."),
              ),
            ]
          : report.topPosts.slice(0, 8).map((p, idx) =>
              React.createElement(
                View,
                { key: `post-${idx}`, style: pdfStyles.tableRow },
                React.createElement(Text, { style: pdfStyles.colWide }, p.title.slice(0, 60)),
                React.createElement(Text, { style: pdfStyles.colMid }, p.networkLabel),
                React.createElement(Text, { style: pdfStyles.colMid }, formatMetricPt(p.impressions)),
                React.createElement(Text, { style: pdfStyles.colMid }, formatMetricPt(p.reach)),
                React.createElement(Text, { style: pdfStyles.colMid }, formatMetricPt(p.interactions)),
              ),
            )),
        report.bestPostingTimes.warning
          ? React.createElement(
              Text,
              { style: pdfStyles.noteBox },
              `Horários recomendados (amostra: ${report.bestPostingTimes.sampleSize}): ${report.bestPostingTimes.warning}`,
            )
          : React.createElement(
              Text,
              { style: pdfStyles.noteBox },
              `Melhores faixas (amostra: ${report.bestPostingTimes.sampleSize} publicações): ` +
                report.bestPostingTimes.slots
                  .slice(0, 3)
                  .map((s) => `${s.weekdayLabel} às ${s.hourLabel} (${s.averageInteractions} interações/post)`)
                  .join(" • "),
            ),
      ),

      // Seção 4: Custos Operacionais Separados
      React.createElement(
        View,
        { style: pdfStyles.section },
        React.createElement(
          Text,
          { style: pdfStyles.sectionTitle },
          "4. Custos Operacionais (Separados por Natureza)",
        ),
        React.createElement(
          View,
          { style: pdfStyles.tableRow },
          React.createElement(
            Text,
            { style: { width: "55%" } },
            `IA (Redação e Assistência) — ${report.costs.aiUsage.callsCount} chamadas`,
          ),
          React.createElement(
            Text,
            { style: { width: "45%", textAlign: "right" } },
            formatCentsPt(report.costs.aiUsage.costUsdCents, "USD"),
          ),
        ),
        React.createElement(
          View,
          { style: pdfStyles.tableRow },
          React.createElement(
            Text,
            { style: { width: "55%" } },
            `Operações de Provedores Sociais — ${report.costs.socialProviderOps.operationsCount} envios/consultas`,
          ),
          React.createElement(
            Text,
            { style: { width: "45%", textAlign: "right" } },
            formatCentsPt(
              report.costs.socialProviderOps.estimatedCostCents,
              report.costs.socialProviderOps.currency,
            ),
          ),
        ),
        React.createElement(
          View,
          { style: pdfStyles.tableRow },
          React.createElement(
            Text,
            { style: { width: "55%" } },
            `Biblioteca de Mídia — ${report.costs.mediaStorageProcessing.assetsCount} arquivos ativos`,
          ),
          React.createElement(
            Text,
            { style: { width: "45%", textAlign: "right" } },
            formatCentsPt(
              report.costs.mediaStorageProcessing.estimatedCostCents,
              report.costs.mediaStorageProcessing.currency,
            ),
          ),
        ),
        React.createElement(
          View,
          { style: pdfStyles.tableRow },
          React.createElement(Text, { style: { width: "55%" } }, "Investimento em Anúncios Pagos"),
          React.createElement(
            Text,
            { style: { width: "45%", textAlign: "right" } },
            report.costs.paidAdsInvestment.spendCents === null
              ? "Indisponível (ver nota)"
              : formatCentsPt(
                  report.costs.paidAdsInvestment.spendCents,
                  report.costs.paidAdsInvestment.currency,
                ),
          ),
        ),
      ),

      React.createElement(
        Text,
        { style: pdfStyles.footer },
        "Indicadores marcados como 'Indisponível' refletem dados não fornecidos pela API oficial da respectiva rede social (nunca zero artificial).",
      ),
    ),
  );

  return renderToBuffer(doc);
}
