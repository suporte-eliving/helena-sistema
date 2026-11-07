import {
	BufferTarget,
	Output,
	VideoSample,
	VideoSampleSource,
	WebMOutputFormat,
} from "mediabunny";
import { z } from "zod";
import { estudioPath, extractApiErrorMessage } from "@/lib/estudio-path";

/**
 * Builds the clip of a scene written for one video. The local server draws the
 * frames with its headless browser; the clip itself is encoded here, with the
 * browser's own encoder, so transparency survives and no native program runs.
 */
const jobSchema = z.object({
	id: z.string().uuid(),
	status: z.enum(["queued", "running", "succeeded", "failed", "cancelled"]),
	progress: z.number(),
	step: z.string(),
	frameCount: z.number().int().positive(),
	fps: z.number().positive(),
	width: z.number().int().positive(),
	height: z.number().int().positive(),
	transparent: z.boolean(),
	error: z.string().nullable().optional(),
});
type SceneJob = z.infer<typeof jobSchema>;

const ENDPOINT = estudioPath("/api/workspace/scenes");
const headers = {
	"Content-Type": "application/json",
	"x-opencut-client": "integrations",
};

async function post(body: unknown, signal?: AbortSignal) {
	const response = await fetch(ENDPOINT, {
		method: "POST",
		headers,
		body: JSON.stringify(body),
		signal,
		cache: "no-store",
	});
	const data: unknown = await response.json().catch(() => null);
	if (!response.ok)
		throw new Error(extractApiErrorMessage(data, "O render da cena falhou."));
	return data;
}

async function renderFrames({
	input,
	signal,
	progress,
}: {
	input: unknown;
	signal: AbortSignal;
	progress: (args: { stage: string; progress: number }) => void;
}): Promise<SceneJob> {
	let job = jobSchema.parse(await post({ action: "start", input }, signal));
	const cancel = () => void post({ action: "cancel", id: job.id }).catch(() => {});
	signal.addEventListener("abort", cancel, { once: true });
	try {
		while (job.status === "queued" || job.status === "running") {
			await new Promise((resolve) => setTimeout(resolve, 400));
			signal.throwIfAborted();
			const response = await fetch(`${ENDPOINT}?id=${job.id}`, {
				headers,
				signal,
				cache: "no-store",
			});
			if (!response.ok) throw new Error("O render da cena foi perdido.");
			job = jobSchema.parse(await response.json());
			progress({ stage: job.step, progress: 5 + job.progress * 55 });
		}
	} finally {
		signal.removeEventListener("abort", cancel);
	}
	if (job.status !== "succeeded")
		// The scene's own error is what its author needs in order to fix it.
		throw new Error(
			job.error
				? `A cena falhou ao renderizar: ${job.error}`
				: "O render da cena foi cancelado.",
		);
	return job;
}

export async function renderCustomSceneClip({
	input,
	name,
	signal,
	progress,
}: {
	input: unknown;
	name: string;
	signal: AbortSignal;
	progress: (args: { stage: string; progress: number }) => void;
}) {
	const job = await renderFrames({ input, signal, progress });
	const output = new Output({
		format: new WebMOutputFormat(),
		target: new BufferTarget(),
	});
	const source = new VideoSampleSource({
		codec: "vp9",
		// Graphics are flat colour and sharp edges: a generous rate keeps text clean.
		bitrate: Math.round(job.width * job.height * job.fps * 0.14),
		alpha: job.transparent ? "keep" : "discard",
		keyFrameInterval: 1,
	});
	output.addVideoTrack(source, { frameRate: job.fps });
	let finished = false;
	try {
		await output.start();
		for (let frame = 0; frame < job.frameCount; frame++) {
			signal.throwIfAborted();
			const response = await fetch(`${ENDPOINT}?id=${job.id}&frame=${frame}`, {
				headers,
				signal,
				cache: "no-store",
			});
			if (!response.ok) throw new Error(`Quadro ${frame} da cena indisponível.`);
			const bitmap = await createImageBitmap(await response.blob(), {
				premultiplyAlpha: "none",
			});
			const sample = new VideoSample(bitmap, {
				timestamp: frame / job.fps,
				duration: 1 / job.fps,
			});
			try {
				await source.add(sample);
			} finally {
				sample.close();
				bitmap.close();
			}
			if (frame % 5 === 0)
				progress({
					stage: `Montando o clipe (${frame + 1}/${job.frameCount})`,
					progress: 60 + (frame / job.frameCount) * 30,
				});
		}
		await output.finalize();
		finished = true;
	} finally {
		if (!finished) await output.cancel().catch(() => {});
		void post({ action: "discard", id: job.id }).catch(() => {});
	}
	const buffer = output.target.buffer;
	if (!buffer) throw new Error("O clipe da cena não foi gerado.");
	return {
		file: new File([buffer], `${name}.webm`, { type: "video/webm" }),
		durationSeconds: job.frameCount / job.fps,
		frameCount: job.frameCount,
		transparent: job.transparent,
	};
}
