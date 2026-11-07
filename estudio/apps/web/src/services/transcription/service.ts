import type {
	TranscriptionLanguage,
	TranscriptionResult,
	TranscriptionProgress,
	TranscriptionModelId,
} from "@/transcription/types";
import {
	DEFAULT_TRANSCRIPTION_MODEL,
	TRANSCRIPTION_MODELS,
} from "@/transcription/models";
import type { WorkerMessage, WorkerResponse } from "./worker";

type ProgressCallback = (progress: TranscriptionProgress) => void;

class TranscriptionService {
	private worker: Worker | null = null;
	private currentModelId: TranscriptionModelId | null = null;
	private isInitialized = false;
	private isInitializing = false;

	getLoadedModelId(): TranscriptionModelId | null {
		return this.worker && this.isInitialized ? this.currentModelId : null;
	}

	async transcribe({
		audioData,
		language = "auto",
		modelId = DEFAULT_TRANSCRIPTION_MODEL,
		wordTimestamps = false,
		onProgress,
	}: {
		audioData: Float32Array;
		language?: TranscriptionLanguage;
		wordTimestamps?: boolean;
		modelId?: TranscriptionModelId;
		onProgress?: ProgressCallback;
	}): Promise<TranscriptionResult & { device: string }> {
		await this.ensureWorker({ modelId, onProgress });

		return new Promise((resolve, reject) => {
			if (!this.worker) {
				reject(new Error("Worker not initialized"));
				return;
			}

			const cleanupListeners = () => {
				this.worker?.removeEventListener("message", handleMessage);
				this.worker?.removeEventListener("error", handleError);
				this.worker?.removeEventListener("messageerror", handleMessageError);
			};

			const handleError = (event: ErrorEvent) => {
				cleanupListeners();
				this.terminate();
				reject(
					new Error(event.message || "Falha interna no worker de transcrição."),
				);
			};

			const handleMessageError = () => {
				cleanupListeners();
				this.terminate();
				reject(new Error("Falha ao receber resposta do worker de transcrição."));
			};

			const handleMessage = (event: MessageEvent<WorkerResponse>) => {
				const response = event.data;

				switch (response.type) {
					case "transcribe-progress":
						onProgress?.({
							status: "transcribing",
							progress: response.progress,
							message: "Transcribing audio...",
						});
						break;

					case "transcribe-complete":
						cleanupListeners();
						resolve({
							text: response.text,
							segments: response.segments,
							...(response.words && { words: response.words }),
							language,
							device: response.device,
						});
						break;

					case "transcribe-error":
						cleanupListeners();
						reject(new Error(response.error));
						break;

					case "cancelled":
						cleanupListeners();
						reject(new Error("Transcription cancelled"));
						break;
				}
			};

			this.worker.addEventListener("message", handleMessage);
			this.worker.addEventListener("error", handleError);
			this.worker.addEventListener("messageerror", handleMessageError);

			this.worker.postMessage({
				type: "transcribe",
				audio: audioData,
				language,
				wordTimestamps,
			} satisfies WorkerMessage);
		});
	}

	cancel() {
		this.worker?.postMessage({ type: "cancel" } satisfies WorkerMessage);
	}

	private async ensureWorker({
		modelId,
		onProgress,
	}: {
		modelId: TranscriptionModelId;
		onProgress?: ProgressCallback;
	}): Promise<void> {
		const needsNewModel = this.currentModelId !== modelId;

		if (this.worker && this.isInitialized && !needsNewModel) {
			return;
		}

		if (this.isInitializing && !needsNewModel) {
			await this.waitForInit();
			return;
		}

		this.terminate();
		this.isInitializing = true;
		this.isInitialized = false;

		const model = TRANSCRIPTION_MODELS.find((m) => m.id === modelId);
		if (!model) {
			throw new Error(`Unknown model: ${modelId}`);
		}

		this.worker = new Worker(new URL("./worker.ts", import.meta.url), {
			type: "module",
		});

		return new Promise((resolve, reject) => {
			if (!this.worker) {
				reject(new Error("Failed to create worker"));
				return;
			}

			const cleanupInitListeners = () => {
				this.worker?.removeEventListener("message", handleMessage);
				this.worker?.removeEventListener("error", handleInitError);
				this.worker?.removeEventListener("messageerror", handleInitMsgError);
			};

			const handleInitError = (event: ErrorEvent) => {
				cleanupInitListeners();
				this.isInitializing = false;
				this.terminate();
				reject(
					new Error(
						event.message || "Falha ao inicializar modelo de transcrição.",
					),
				);
			};

			const handleInitMsgError = () => {
				cleanupInitListeners();
				this.isInitializing = false;
				this.terminate();
				reject(new Error("Falha de comunicação com o modelo de transcrição."));
			};

			const handleMessage = (event: MessageEvent<WorkerResponse>) => {
				const response = event.data;

				switch (response.type) {
					case "init-progress":
						onProgress?.({
							status: "loading-model",
							progress: response.progress,
							message: `Loading ${model.name} model...`,
						});
						break;

					case "init-complete":
						cleanupInitListeners();
						this.isInitialized = true;
						this.isInitializing = false;
						this.currentModelId = modelId;
						resolve();
						break;

					case "init-error":
						cleanupInitListeners();
						this.isInitializing = false;
						this.terminate();
						reject(new Error(response.error));
						break;
				}
			};

			this.worker.addEventListener("message", handleMessage);
			this.worker.addEventListener("error", handleInitError);
			this.worker.addEventListener("messageerror", handleInitMsgError);

			this.worker.postMessage({
				type: "init",
				modelId: model.huggingFaceId,
			} satisfies WorkerMessage);
		});
	}

	private waitForInit(): Promise<void> {
		return new Promise((resolve) => {
			const checkInit = () => {
				if (this.isInitialized) {
					resolve();
				} else if (!this.isInitializing) {
					resolve();
				} else {
					setTimeout(checkInit, 100);
				}
			};
			checkInit();
		});
	}

	terminate() {
		this.worker?.terminate();
		this.worker = null;
		this.isInitialized = false;
		this.isInitializing = false;
		this.currentModelId = null;
	}
}

export const transcriptionService = new TranscriptionService();
