import { estudioPath, extractApiErrorMessage } from "../../lib/estudio-path";

type AudioEncoderProbe = {
	isConfigSupported: (config: AudioEncoderConfig) => Promise<{ supported?: boolean }>;
};

// An MP4 download must have the same audio compatibility as the Agenda export.
// Opus is only an intermediate encoding when the browser lacks AAC. The caller
// must normalize it before returning the final buffer to download or Agenda.
export async function selectExportAudioEncoding({
	format,
	sampleRate,
	numberOfChannels,
	encoder = typeof AudioEncoder === "undefined" ? undefined : AudioEncoder,
}: {
	format: "mp4" | "webm";
	sampleRate: number;
	numberOfChannels: number;
	encoder?: AudioEncoderProbe;
}): Promise<{ codec: "aac" | "opus"; bitrate: number; needsAacNormalization: boolean }> {
	if (format === "webm") return { codec: "opus", bitrate: 128_000, needsAacNormalization: false };
	for (const bitrate of [96_000, 128_000]) {
		try {
			const result = await encoder?.isConfigSupported({
				codec: "mp4a.40.2", sampleRate, numberOfChannels, bitrate,
			});
			if (result?.supported) return { codec: "aac", bitrate, needsAacNormalization: false };
		} catch {
			// Browser/platform may support only one of the standard AAC bitrates.
		}
	}
	return { codec: "opus", bitrate: 128_000, needsAacNormalization: true };
}

export async function normalizeExportAudio({
	buffer,
	signal,
	fetchImpl = fetch,
}: {
	buffer: ArrayBuffer;
	signal?: AbortSignal;
	fetchImpl?: typeof fetch;
}): Promise<ArrayBuffer> {
	const response = await fetchImpl(estudioPath("/api/workspace/normalize-export-audio"), {
		method: "POST",
		headers: { "content-type": "video/mp4", "x-opencut-client": "integrations" },
		body: buffer,
		signal,
	});
	if (!response.ok) {
		const payload: unknown = await response.json().catch(() => null);
		throw new Error(extractApiErrorMessage(payload, "Não foi possível preparar o áudio AAC. Tente novamente ou exporte em WebM."));
	}
	if (!response.headers.get("content-type")?.startsWith("video/mp4")) {
		throw new Error("O servidor não devolveu um MP4 com áudio AAC válido.");
	}
	const result = await response.arrayBuffer();
	if (result.byteLength < 32) throw new Error("O MP4 preparado está vazio.");
	return result;
}
