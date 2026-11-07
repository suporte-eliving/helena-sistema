import { test } from "node:test";
import assert from "node:assert/strict";
import { prepareTemplateTranscript } from "../src/operations/template-transcription.mjs";

test("prepara e devolve o transcriptId antes de liberar o agente", async () => {
	const events = []; let polls = 0;
	const result = await prepareTemplateTranscript({
		start: () => { events.push("start-local"); return { operationId: "op" }; },
		poll: async () => ++polls === 1 ? { status: "running", stage: "Loading model", progress: 5 } : { status: "complete", result: { transcriptId: "transcript-ready" } },
		onProgress: async () => { events.push("progress-local"); }, cancel: () => events.push("cancel"),
	});
	events.push("start-agent");
	assert.equal(result.transcriptId, "transcript-ready");
	assert.deepEqual(events, ["start-local", "progress-local", "start-agent"]);
});
test("falha de preparação não libera o agente e cancela a operação", async () => {
	let cancelled = "";
	await assert.rejects(prepareTemplateTranscript({ start: () => ({ operationId: "op" }), poll: async () => ({ status: "failed", error: "Modelo indisponível" }), cancel: id => { cancelled = id; } }), /Modelo indisponível/);
	assert.equal(cancelled, "op");
});
test("o cancelamento explícito interrompe a preparação sem iniciar IA", async () => {
	const controller = new AbortController(); let cancelled = false;
	await assert.rejects(prepareTemplateTranscript({ start: () => ({ operationId: "op" }), signal: controller.signal,
		poll: async () => { controller.abort(); return { status: "running" }; }, cancel: () => { cancelled = true; } }), /abort/i);
	assert.equal(cancelled, true);
});
test("o limite da preparação local não é o limite de execução paga", async () => {
	let clock = 0; let cancelled = false;
	await assert.rejects(prepareTemplateTranscript({ start: () => ({ operationId: "op" }), now: () => clock,
		poll: async () => { clock = 15 * 60_000; return { status: "running" }; }, cancel: () => { cancelled = true; } }), /agente de IA não foi iniciado/);
	assert.equal(cancelled, true);
});
