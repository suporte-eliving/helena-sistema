// The server lease and both browser surfaces share the original editor's
// two-minute grace period. A failed request is not proof that the editor died.
export const EDITING_LEASE_MS = 120_000;
export const EDITING_HEARTBEAT_MS = 10_000;

export function editorDispatchEnabled(task, settings) {
	return settings.localVpsAutoDispatch !== false || task.manualStartRequested === true;
}

export function shouldStartQueuedEdit(task, settings) {
	return settings.allowEdits && task.status === "queued" && task.engine !== "hermes_picsart" && editorDispatchEnabled(task, settings);
}

export function createEditorHeartbeatGuard({ now = Date.now } = {}) {
	let lastAcknowledgedAt = now();
	return {
		acknowledge() {
			lastAcknowledgedAt = now();
		},
		shouldAbort(error) {
			const message = error instanceof Error ? error.message : String(error ?? "");
			// A revoked lease or an explicit cancellation must never get a grace period.
			if (/encerrada|outro navegador|cancelad|não encontrada|não foi iniciada|não iniciada/i.test(message)) {
				return true;
			}
			return now() - lastAcknowledgedAt >= EDITING_LEASE_MS;
		},
	};
}
