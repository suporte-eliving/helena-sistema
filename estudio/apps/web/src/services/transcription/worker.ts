import {
	env as hfEnv,
	pipeline,
	type AutomaticSpeechRecognitionPipeline,
	type AutomaticSpeechRecognitionOutput,
} from "@huggingface/transformers";
import type { TranscriptionSegment } from "@/transcription/types";
import {
	DEFAULT_CHUNK_LENGTH_SECONDS,
	DEFAULT_STRIDE_SECONDS,
} from "@/transcription/audio";

export type WorkerMessage =
	| { type: "init"; modelId: string }
	| {
			type: "transcribe";
			audio: Float32Array;
			language: string;
			wordTimestamps?: boolean;
	  }
	| { type: "cancel" };

export type WorkerResponse =
	| { type: "init-progress"; progress: number }
	| { type: "init-complete" }
	| { type: "init-error"; error: string }
	| { type: "transcribe-progress"; progress: number }
	| {
			type: "transcribe-complete";
			text: string;
			segments: TranscriptionSegment[];
			words?: TranscriptionSegment[];
			device: string;
	  }
	| { type: "transcribe-error"; error: string }
	| { type: "cancelled" };

let transcriber: AutomaticSpeechRecognitionPipeline | null = null;
let activeDevice = "wasm";
let activePhase: "idle" | "init" | "transcribe" = "idle";
let cancelled = false;
let lastReportedProgress = -1;
const fileBytes = new Map<string, { loaded: number; total: number }>();

self.addEventListener("unhandledrejection", (event) => {
	const reason =
		event.reason instanceof Error
			? event.reason.message
			: String(event.reason ?? "Worker unhandled rejection");
	if (activePhase === "init") {
		activePhase = "idle";
		self.postMessage({ type: "init-error", error: reason } satisfies WorkerResponse);
	} else if (activePhase === "transcribe") {
		activePhase = "idle";
		self.postMessage({
			type: "transcribe-error",
			error: reason,
		} satisfies WorkerResponse);
	}
});

self.onmessage = async (event: MessageEvent<WorkerMessage>) => {
	const message = event.data;

	switch (message.type) {
		case "init":
			await handleInit({ modelId: message.modelId });
			break;
		case "transcribe":
			await handleTranscribe({
				audio: message.audio,
				language: message.language,
				wordTimestamps: message.wordTimestamps === true,
			});
			break;
		case "cancel":
			cancelled = true;
			self.postMessage({ type: "cancelled" } satisfies WorkerResponse);
			break;
	}
};

async function handleInit({ modelId }: { modelId: string }) {
	lastReportedProgress = -1;
	fileBytes.clear();

	const onProgress = (progressInfo: {
		status?: string;
		file?: string;
		loaded?: number;
		total?: number;
	}) => {
		const file = progressInfo.file;
		if (!file) return;

		const loaded = progressInfo.loaded ?? 0;
		const total = progressInfo.total ?? 0;

		if (progressInfo.status === "progress" && total > 0) {
			fileBytes.set(file, { loaded, total });
		} else if (progressInfo.status === "done") {
			const existing = fileBytes.get(file);
			if (existing) {
				fileBytes.set(file, {
					loaded: existing.total,
					total: existing.total,
				});
			}
		}

		// sum all bytes
		let totalLoaded = 0;
		let totalSize = 0;
		for (const { loaded, total } of fileBytes.values()) {
			totalLoaded += loaded;
			totalSize += total;
		}

		if (totalSize === 0) return;

		const overallProgress = (totalLoaded / totalSize) * 100;
		const roundedProgress = Math.floor(overallProgress);

		if (roundedProgress !== lastReportedProgress) {
			lastReportedProgress = roundedProgress;
			self.postMessage({
				type: "init-progress",
				progress: roundedProgress,
			} satisfies WorkerResponse);
		}
	};

	// Probe whether a real hardware WebGPU adapter exists before downloading large fp32 weights.
	let hasHardwareWebGpu = false;
	if ("gpu" in navigator && navigator.gpu?.requestAdapter) {
		try {
			const adapter = await navigator.gpu.requestAdapter();
			const info = adapter as { isFallbackAdapter?: boolean } | null;
			hasHardwareWebGpu = Boolean(adapter && !info?.isFallbackAdapter);
		} catch {
			hasHardwareWebGpu = false;
		}
	}

	// Avoid Cache API put() overflow on huge ONNX shards in low-quota / HTTP contexts.
	try {
		if (navigator.storage?.estimate) {
			const est = await navigator.storage.estimate();
			const freeBytes = (est.quota ?? 0) - (est.usage ?? 0);
			if (freeBytes > 0 && freeBytes < 600 * 1024 * 1024) {
				hfEnv.useBrowserCache = false;
			}
		}
	} catch {
		hfEnv.useBrowserCache = false;
	}

	const attempts = [
		...(hasHardwareWebGpu
			? [
					{
						device: "webgpu" as const,
						dtype: {
							encoder_model: "fp32" as const,
							decoder_model_merged: "q4" as const,
						},
					},
				]
			: []),
		{ device: "wasm" as const, dtype: "q4" as const },
	];

	activePhase = "init";
	try {
		let lastError: unknown = null;
		transcriber = null;
		for (const attempt of attempts) {
			try {
				fileBytes.clear();
				transcriber = (await pipeline(
					"automatic-speech-recognition",
					modelId,
					{ ...attempt, progress_callback: onProgress },
				)) as unknown as AutomaticSpeechRecognitionPipeline;
				activeDevice = attempt.device;
				break;
			} catch (error) {
				lastError = error;
			}
		}
		if (!transcriber) throw lastError ?? new Error("Failed to load model");

		activePhase = "idle";
		self.postMessage({ type: "init-complete" } satisfies WorkerResponse);
	} catch (error) {
		activePhase = "idle";
		self.postMessage({
			type: "init-error",
			error: error instanceof Error ? error.message : "Failed to load model",
		} satisfies WorkerResponse);
	}
}

async function handleTranscribe({
	audio,
	language,
	wordTimestamps,
}: {
	audio: Float32Array;
	language: string;
	wordTimestamps: boolean;
}) {
	if (!transcriber) {
		self.postMessage({
			type: "transcribe-error",
			error: "Model not initialized",
		} satisfies WorkerResponse);
		return;
	}

	cancelled = false;
	activePhase = "transcribe";

	try {
		const rawResult = await transcriber(audio, {
			chunk_length_s: DEFAULT_CHUNK_LENGTH_SECONDS,
			stride_length_s: DEFAULT_STRIDE_SECONDS,
			language: language === "auto" ? undefined : language,
			task: "transcribe",
			return_timestamps: wordTimestamps ? "word" : true,
		});

		if (cancelled) {
			activePhase = "idle";
			return;
		}

		const result: AutomaticSpeechRecognitionOutput = Array.isArray(rawResult)
			? rawResult[0]
			: rawResult;

		const chunks: TranscriptionSegment[] = [];
		for (const chunk of result.chunks ?? []) {
			if (!chunk.timestamp || chunk.timestamp.length < 2) continue;
			const start = chunk.timestamp[0] ?? 0;
			chunks.push({
				text: chunk.text,
				start,
				end: Math.max(start, chunk.timestamp[1] ?? start),
			});
		}
		const words = wordTimestamps
			? chunks
					.map((word) => ({ ...word, text: word.text.trim() }))
					.filter((word) => word.text)
			: undefined;
		const segments = words ? segmentsFromWords({ words }) : chunks;

		activePhase = "idle";
		self.postMessage({
			type: "transcribe-complete",
			text: result.text,
			segments,
			...(words && { words }),
			device: activeDevice,
		} satisfies WorkerResponse);
	} catch (error) {
		activePhase = "idle";
		if (cancelled) return;
		self.postMessage({
			type: "transcribe-error",
			error: error instanceof Error ? error.message : "Transcription failed",
		} satisfies WorkerResponse);
	}
}

const MAX_SEGMENT_WORDS = 14;
const SEGMENT_GAP_SECONDS = 0.6;

// Word-level decoding returns no sentences, and captions are planned from
// segments: a segment ends at sentence punctuation, at a clear pause or when it
// grows too long to read.
function segmentsFromWords({ words }: { words: TranscriptionSegment[] }) {
	const segments: TranscriptionSegment[] = [];
	let current: TranscriptionSegment[] = [];
	const flush = () => {
		if (!current.length) return;
		segments.push({
			text: current.map((word) => word.text).join(" "),
			start: current[0].start,
			end: current[current.length - 1].end,
		});
		current = [];
	};
	for (const [index, word] of words.entries()) {
		current.push(word);
		const next = words[index + 1];
		if (
			!next ||
			/[.!?…]$/.test(word.text) ||
			next.start - word.end >= SEGMENT_GAP_SECONDS ||
			current.length >= MAX_SEGMENT_WORDS
		)
			flush();
	}
	return segments;
}
