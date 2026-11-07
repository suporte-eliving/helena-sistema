// Local audio/model preparation must finish before starting the paid editor
// agent's execution clock. This changes no clips or captions on the timeline.
export async function prepareTemplateTranscript({
	start, poll, cancel, onProgress, signal, now = Date.now, timeoutMs = 15 * 60_000,
}) {
	const deadline = now() + timeoutMs;
	const { operationId } = start();
	const abort = () => { try { cancel(operationId); } catch { /* Already cancelled/cleared by the editor. */ } };
	signal?.addEventListener("abort", abort, { once: true });
	try {
		while (true) {
			signal?.throwIfAborted();
			if (now() >= deadline) throw new Error("A preparação local da transcrição excedeu 15 minutos. O agente de IA não foi iniciado; confira o modelo e tente novamente.");
			const operation = await poll({ operationId, waitSeconds: 1 });
			signal?.throwIfAborted();
			if (operation.status === "complete") {
				if (typeof operation.result?.transcriptId !== "string" || !operation.result.transcriptId) {
					throw new Error("A preparação não retornou uma transcrição válida. O agente de IA não foi iniciado.");
				}
				return operation.result;
			}
			if (operation.status !== "running") throw new Error(operation.error || "A transcrição local não foi concluída. O agente de IA não foi iniciado.");
			await onProgress?.(operation);
		}
	} catch (error) {
		abort();
		throw error;
	} finally {
		signal?.removeEventListener("abort", abort);
	}
}
