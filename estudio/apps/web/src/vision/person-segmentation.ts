import type { ImageSegmenter } from "@mediapipe/tasks-vision";
import { refineMask } from "./mask-refine";

/**
 * Local person segmentation (MediaPipe selfie segmenter, Apache-2.0), used to
 * cut the speaker out of a frame so text and scenes can sit behind them. Like
 * face detection it runs from this app's own `/mediapipe` folder, on the CPU:
 * the same frame always gives the same mask, in preview and in export.
 */
const BASE_PREFIX = (process.env.NEXT_PUBLIC_ESTUDIO_BASE_PATH || "").replace(
	/\/+$/,
	"",
);
const WASM_BASE_PATH = `${BASE_PREFIX}/mediapipe/wasm`;
const MODEL_PATH = `${BASE_PREFIX}/mediapipe/models/selfie_segmenter.tflite`;
/**
 * The model answers on a 256px grid, far coarser than the frame: scaled up as
 * it is, hair and shoulders come out as stair-steps. The mask is therefore
 * refined against the picture itself at this working width (see mask-refine),
 * which moves its edge onto the real one, and only then narrowed to this
 * window so the edge is crisp without being hard.
 */
const EDGE_LOW = 0.3;
const EDGE_HIGH = 0.7;
const REFINE_WIDTH = 432;
/** Fitting window of the refinement, as a fraction of the working width. */
const REFINE_RADIUS = 0.028;
const MAX_CACHED_CUTOUTS = 4;

let segmenterLoading: Promise<ImageSegmenter> | null = null;

function loadSegmenter(): Promise<ImageSegmenter> {
	segmenterLoading ??= (async () => {
		const { FilesetResolver, ImageSegmenter } = await import(
			"@mediapipe/tasks-vision"
		);
		const fileset = await FilesetResolver.forVisionTasks(WASM_BASE_PATH);
		return ImageSegmenter.createFromOptions(fileset, {
			baseOptions: { modelAssetPath: MODEL_PATH, delegate: "CPU" },
			runningMode: "IMAGE",
			outputConfidenceMasks: true,
			outputCategoryMask: false,
		});
	})().catch((error) => {
		segmenterLoading = null;
		throw error;
	});
	return segmenterLoading;
}

/** Person confidence (0–1) → mask alpha (0–255), with a narrowed edge. */
export function confidenceToAlpha({ confidence }: { confidence: number }): number {
	const amount = (confidence - EDGE_LOW) / (EDGE_HIGH - EDGE_LOW);
	const clamped = amount <= 0 ? 0 : amount >= 1 ? 1 : amount;
	// Smoothstep: no visible kink where the ramp starts and ends.
	return Math.round(clamped * clamped * (3 - 2 * clamped) * 255);
}

const cutouts = new Map<string, OffscreenCanvas>();

/**
 * The frame with everything but the person made transparent. `key` identifies
 * the frame (media and timestamp): the last few results are kept, since preview
 * and a paused playhead ask for the same frame repeatedly.
 */
export async function cutOutPerson({
	source,
	width,
	height,
	key,
}: {
	source: CanvasImageSource;
	width: number;
	height: number;
	key: string;
}): Promise<OffscreenCanvas> {
	const cached = cutouts.get(key);
	if (cached) return cached;

	const segmenter = await loadSegmenter();
	// The segmenter reads pixels from a canvas it can own for the call.
	const input = new OffscreenCanvas(width, height);
	const inputContext = input.getContext("2d");
	const output = new OffscreenCanvas(width, height);
	const outputContext = output.getContext("2d");
	if (!inputContext || !outputContext) {
		throw new Error("Failed to create 2D context for person cutout");
	}
	inputContext.drawImage(source, 0, 0, width, height);

	const result = segmenter.segment(input);
	try {
		const masks = result.confidenceMasks ?? [];
		// With two masks the model reports background first, person second.
		const personMask = masks[masks.length > 1 ? 1 : 0];
		if (!personMask) throw new Error("The segmenter returned no mask");
		const confidence = personMask.getAsFloat32Array();
		// The raw confidence, stretched to the working size as a grey picture.
		const raw = new Uint8ClampedArray(confidence.length * 4);
		for (let index = 0; index < confidence.length; index++) {
			const offset = index * 4;
			const level = Math.round(confidence[index] * 255);
			raw[offset] = level;
			raw[offset + 1] = level;
			raw[offset + 2] = level;
			raw[offset + 3] = 255;
		}
		const coarse = new OffscreenCanvas(personMask.width, personMask.height);
		coarse
			.getContext("2d")
			?.putImageData(
				new ImageData(raw, personMask.width, personMask.height),
				0,
				0,
			);
		const workWidth = Math.min(REFINE_WIDTH, width);
		const workHeight = Math.max(1, Math.round((workWidth * height) / width));
		const work = new OffscreenCanvas(workWidth, workHeight);
		const workContext = work.getContext("2d", { willReadFrequently: true });
		if (!workContext)
			throw new Error("Failed to create 2D context for person cutout");
		workContext.imageSmoothingEnabled = true;
		workContext.imageSmoothingQuality = "high";
		workContext.drawImage(coarse, 0, 0, workWidth, workHeight);
		const coarsePixels = workContext.getImageData(0, 0, workWidth, workHeight).data;
		workContext.drawImage(input, 0, 0, workWidth, workHeight);
		const framePixels = workContext.getImageData(0, 0, workWidth, workHeight).data;
		const count = workWidth * workHeight;
		const soft = new Float32Array(count);
		const brightness = new Float32Array(count);
		for (let index = 0; index < count; index++) {
			const offset = index * 4;
			soft[index] = coarsePixels[offset] / 255;
			brightness[index] =
				(framePixels[offset] * 0.299 +
					framePixels[offset + 1] * 0.587 +
					framePixels[offset + 2] * 0.114) /
				255;
		}
		const refined = refineMask({
			mask: soft,
			guide: brightness,
			width: workWidth,
			height: workHeight,
			radius: Math.max(2, Math.round(workWidth * REFINE_RADIUS)),
		});
		const pixels = new Uint8ClampedArray(count * 4);
		for (let index = 0; index < count; index++) {
			const offset = index * 4;
			pixels[offset] = 255;
			pixels[offset + 1] = 255;
			pixels[offset + 2] = 255;
			pixels[offset + 3] = confidenceToAlpha({ confidence: refined[index] });
		}
		const mask = new OffscreenCanvas(workWidth, workHeight);
		mask
			.getContext("2d")
			?.putImageData(new ImageData(pixels, workWidth, workHeight), 0, 0);

		outputContext.drawImage(input, 0, 0);
		outputContext.globalCompositeOperation = "destination-in";
		outputContext.imageSmoothingEnabled = true;
		outputContext.imageSmoothingQuality = "high";
		outputContext.drawImage(mask, 0, 0, width, height);
	} finally {
		result.close();
	}

	cutouts.set(key, output);
	while (cutouts.size > MAX_CACHED_CUTOUTS) {
		const oldest = cutouts.keys().next().value;
		if (oldest === undefined) break;
		cutouts.delete(oldest);
	}
	return output;
}
