import type { EditorCore } from "@/core";
import { toast } from "sonner";

const SAVE_ERROR_TOAST = "project-save-error";
const SAVE_RETRY_DELAY_MS = 3_000;

type SaveManagerOptions = {
	debounceMs?: number;
};

export class SaveManager {
	private debounceMs: number;
	private isPaused = false;
	private inFlightSave: Promise<void> | null = null;
	private hasPendingSave = false;
	private retryAttempted = false;
	private saveTimer: ReturnType<typeof setTimeout> | null = null;
	private unsubscribeHandlers: Array<() => void> = [];

	constructor({
		editor,
		debounceMs = 800,
	}: {
		editor: EditorCore;
	} & SaveManagerOptions) {
		this.editor = editor;
		this.debounceMs = debounceMs;
	}

	private editor: EditorCore;

	start(): void {
		if (this.unsubscribeHandlers.length > 0) return;

		this.unsubscribeHandlers = [
			this.editor.scenes.subscribe(() => {
				this.markDirty();
			}),
			this.editor.timeline.subscribe(() => {
				this.markDirty();
			}),
		];
	}

	stop(): void {
		for (const unsubscribe of this.unsubscribeHandlers) {
			unsubscribe();
		}
		this.unsubscribeHandlers = [];
		this.clearTimer();
	}

	pause(): void {
		this.isPaused = true;
		this.clearTimer();
	}

	resume(): void {
		this.isPaused = false;
		if (this.hasPendingSave) {
			this.queueSave();
		}
	}

	markDirty({ force = false }: { force?: boolean } = {}): void {
		if (this.isPaused && !force) return;
		if (!this.editor.project.getActiveOrNull()) return;
		this.hasPendingSave = true;
		this.retryAttempted = false;
		this.queueSave();
	}

	async flush(): Promise<void> {
		this.hasPendingSave = true;
		this.retryAttempted = false;
		while (this.getIsDirty()) {
			if (!this.canSave()) {
				throw new Error("O projeto não está pronto para salvar.");
			}
			await this.saveNow();
		}
	}

	getIsDirty(): boolean {
		return this.hasPendingSave || this.inFlightSave !== null;
	}

	private canSave(): boolean {
		return (
			!this.isPaused &&
			this.editor.project.getActiveOrNull() !== null &&
			!this.editor.project.getIsLoading() &&
			!this.editor.project.getMigrationState().isMigrating
		);
	}

	private queueSave(delayMs = this.debounceMs): void {
		if (this.inFlightSave || !this.canSave()) return;
		this.clearTimer();
		this.saveTimer = setTimeout(() => {
			this.saveTimer = null;
			void this.saveNow().catch(() => {});
		}, delayMs);
	}

	private saveNow(): Promise<void> {
		if (this.inFlightSave) return this.inFlightSave;
		if (!this.hasPendingSave || !this.canSave()) return Promise.resolve();
		this.hasPendingSave = false;
		this.clearTimer();
		this.inFlightSave = this.performSave();
		return this.inFlightSave;
	}

	private async performSave(): Promise<void> {
		let nextDelay: number | null = this.debounceMs;
		try {
			await this.editor.project.saveCurrentProject();
			this.retryAttempted = false;
			toast.dismiss(SAVE_ERROR_TOAST);
		} catch (error) {
			this.hasPendingSave = true;
			nextDelay = this.retryAttempted ? null : SAVE_RETRY_DELAY_MS;
			this.retryAttempted = true;
			console.error("Failed to save project:", error);
			toast.error("As alterações do projeto ainda não foram salvas.", {
				id: SAVE_ERROR_TOAST,
				duration: Infinity,
				action: {
					label: "Tentar novamente",
					onClick: (event) => {
						event.preventDefault();
						void this.flush().catch(() => {});
					},
				},
			});
			throw error;
		} finally {
			this.inFlightSave = null;
			if (this.hasPendingSave && nextDelay !== null) {
				this.queueSave(nextDelay);
			}
		}
	}

	private clearTimer(): void {
		if (!this.saveTimer) return;
		clearTimeout(this.saveTimer);
		this.saveTimer = null;
	}
}
