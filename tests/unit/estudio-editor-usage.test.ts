import { describe, expect, it } from "vitest";
import { normalizarUsoEditor, resumirUsoEditor } from "../../lib/estudio/editor-usage";

describe("native editor usage evidence", () => {
  it("does not report missing or invalid provider measurements as zero", () => {
    expect(normalizarUsoEditor({inputTokens: -1, outputTokens: NaN, totalTokens: "20"})).toEqual({
      inputTokens: null, outputTokens: null, totalTokens: null, cachedInputTokens: null, cacheWriteTokens: null, reasoningTokens: null,
    });
    expect(resumirUsoEditor([])).toMatchObject({measurement: "not_reported", totalTokens: null, monetaryCost: null});
  });
  it("retains actual zeros and whitelists fields without raw provider data", () => {
    const usage = normalizarUsoEditor({inputTokens: 0, outputTokens: 12, totalTokens: 12,
      inputTokenDetails: {cacheReadTokens: 0, cacheWriteTokens: 0}, outputTokenDetails: {reasoningTokens: 5}, raw: {secret: "excluded"}});
    expect(usage).toEqual({inputTokens: 0, outputTokens: 12, totalTokens: 12, cachedInputTokens: 0, cacheWriteTokens: 0, reasoningTokens: 5});
  });
  it("keeps partial failure evidence and does not double-count final usage", () => {
    const steps = [normalizarUsoEditor({inputTokens: 10, outputTokens: 4, totalTokens: 14}),
      normalizarUsoEditor({inputTokens: 20, outputTokens: 6, totalTokens: 26})];
    expect(resumirUsoEditor(steps)).toMatchObject({inputTokens: 30, outputTokens: 10, totalTokens: 40, measurement: "completed_steps_only"});
    expect(resumirUsoEditor(steps, {inputTokens: 30, outputTokens: 10, totalTokens: 40})).toMatchObject({totalTokens: 40, measurement: "sdk_aggregate", usageComplete: true});
    expect(resumirUsoEditor([...steps, normalizarUsoEditor(undefined)])).toMatchObject({totalTokens: null, stepsObserved: 3});
    expect(resumirUsoEditor([...steps, normalizarUsoEditor(undefined)], {inputTokens: 30, outputTokens: 10, totalTokens: 40})).toMatchObject({totalTokens: 40, usageComplete: false});
  });
});
