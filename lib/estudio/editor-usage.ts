/** Provider-reported usage only. Missing measurements are never zero or prices. */
export function normalizarUsoEditor(value: unknown) {
  const obj = (input: unknown): Record<string, unknown> =>
    input !== null && typeof input === "object" && !Array.isArray(input)
      ? input as Record<string, unknown> : {};
  const number = (input: unknown): number | null =>
    typeof input === "number" && Number.isSafeInteger(input) && input >= 0 ? input : null;
  const usage = obj(value);
  const input = obj(usage.inputTokenDetails);
  const output = obj(usage.outputTokenDetails);
  return {
    inputTokens: number(usage.inputTokens), outputTokens: number(usage.outputTokens),
    totalTokens: number(usage.totalTokens), cachedInputTokens: number(input.cacheReadTokens),
    cacheWriteTokens: number(input.cacheWriteTokens), reasoningTokens: number(output.reasoningTokens),
  };
}

export type UsoEditor = ReturnType<typeof normalizarUsoEditor>;

export function resumirUsoEditor(steps: readonly UsoEditor[], total?: unknown) {
  const reportedTotal = total == null ? null : normalizarUsoEditor(total);
  const sum = (key: keyof UsoEditor) => steps.length > 0 && steps.every(step => step[key] !== null)
    ? steps.reduce((value, step) => value + (step[key] ?? 0), 0) : null;
  const usage = reportedTotal ?? {
    inputTokens: sum("inputTokens"), outputTokens: sum("outputTokens"), totalTokens: sum("totalTokens"),
    cachedInputTokens: sum("cachedInputTokens"), cacheWriteTokens: sum("cacheWriteTokens"),
    reasoningTokens: sum("reasoningTokens"),
  };
  return {
    ...usage, stepsObserved: steps.length,
    measurement: reportedTotal ? "sdk_aggregate" : steps.length ? "completed_steps_only" : "not_reported",
    // AI SDK can sum known values when a step omitted usage. Its aggregate
    // alone therefore does not prove complete measurement of the model loop.
    usageComplete: Boolean(reportedTotal && steps.length && steps.every(step =>
      step.inputTokens !== null && step.outputTokens !== null && step.totalTokens !== null)),
    // Tokens do not establish a subscription-quota percentage or an API invoice.
    monetaryCost: null, subscriptionQuotaConsumed: null,
  };
}
