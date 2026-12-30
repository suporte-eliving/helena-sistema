/**
 * Tokens e configurações canônicas de visualização de dados do sistema.
 *
 * ─── Por que somente `var(--...)` diretos (nunca wrapper `hsl()` sem fallback) ─
 * `tests/unit/graficos-usam-cor-que-existe.test.ts` bloqueia envolver tokens
 * CSS com `hsl()` sem fallback porque os tokens de `app/globals.css` guardam
 * hex/rgba prontos — `hsl()` invalida o atributo SVG e o traço some.
 *
 * Usar os tokens semânticos e as trilhas OKLab (`--agenda-pessoa-1..8`) garante:
 *   1. Contraste validado nos temas claro e escuro (`branding-contraste.test.ts`);
 *   2. Acompanhamento automático da marca da instalação (`--color-accent`);
 *   3. Distinção perceptível entre séries sem depender de cores hardcoded.
 */

export const CHART_COLORS = {
  accent: "var(--color-accent)",
  accentSoft: "var(--color-accent-soft)",
  success: "var(--color-success)",
  successFg: "var(--color-success-fg)",
  warning: "var(--color-warning)",
  warningFg: "var(--color-warning-fg)",
  error: "var(--color-error)",
  errorFg: "var(--color-error-fg)",
  info: "var(--color-info)",
  infoFg: "var(--color-info-fg)",
  border: "var(--color-border)",
  borderStrong: "var(--color-border-strong)",
  surface: "var(--color-surface)",
  surfaceElevated: "var(--color-surface-elevated)",
  text: "var(--color-text)",
  textMuted: "var(--color-text-muted)",
  textSubtle: "var(--color-text-subtle)",
} as const;

/**
 * Paleta categórica de até 8 séries, baseada nas trilhas calibradas em OKLab
 * de `app/globals.css` (alternância de luminosidade + adaptação light/dark).
 */
export const CHART_SERIES_PALETTE = [
  "var(--color-accent)",
  "var(--agenda-pessoa-5)",
  "var(--agenda-pessoa-2)",
  "var(--agenda-pessoa-7)",
  "var(--agenda-pessoa-4)",
  "var(--agenda-pessoa-1)",
  "var(--agenda-pessoa-6)",
  "var(--agenda-pessoa-8)",
] as const;

export function corDaSerie(indice: number): string {
  const safe = Math.abs(indice) % CHART_SERIES_PALETTE.length;
  return CHART_SERIES_PALETTE[safe] ?? CHART_COLORS.accent;
}

export const CHART_AXIS_TICK = {
  fontSize: 12,
  fill: CHART_COLORS.textMuted,
} as const;

export const CHART_GRID_PROPS = {
  strokeDasharray: "3 3",
  vertical: false,
  stroke: CHART_COLORS.border,
  strokeOpacity: 0.7,
} as const;

export const CHART_TOOLTIP_STYLE = {
  borderRadius: "10px",
  fontSize: "12px",
  border: "1px solid var(--color-border)",
  background: "var(--color-surface)",
  color: "var(--color-text)",
  boxShadow: "var(--shadow-md)",
  padding: "8px 12px",
} as const;

export const CHART_CURSOR_BAR = {
  fill: "var(--color-surface-elevated)",
  fillOpacity: 0.65,
} as const;

export const CHART_CURSOR_LINE = {
  stroke: "var(--color-border-strong)",
  strokeWidth: 1,
  strokeDasharray: "3 3",
} as const;
