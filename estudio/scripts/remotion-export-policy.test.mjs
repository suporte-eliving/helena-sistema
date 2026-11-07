import assert from "node:assert/strict";
import { test } from "node:test";
import { assertFaithfulRemotionSnapshot } from "../apps/web/src/operations/remotion-export-policy.mjs";

test("refuses an export that would drop an editor effect", () => {
	assert.throws(() => assertFaithfulRemotionSnapshot({ warnings: ["As máscaras permanecem salvas, mas não são renderizadas."] }), /Use o botão Export/);
});

test("allows a snapshot without fidelity warnings", () => {
	assert.doesNotThrow(() => assertFaithfulRemotionSnapshot({ warnings: [] }));
});
