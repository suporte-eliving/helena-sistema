import type { FaceDetector } from "@mediapipe/tasks-vision";
import type { EditorCore } from "@/core";
import { getSourceTimeAtClipTime } from "@/retime";
import { medianFace, type FaceBox } from "@/scenes/speaker-frame";
import { VideoCache } from "@/services/video-cache/service";
import type { VideoElement } from "@/timeline";
import {
	mediaTimeFromSeconds,
	mediaTimeToSeconds,
	roundMediaTime,
} from "@/wasm";

/**
 * Local face detection (MediaPipe BlazeFace short-range, Apache-2.0). The
 * runtime and the model are served from this app's own `/mediapipe` folder:
 * no frame leaves the computer and nothing is fetched from a CDN.
 */
const BASE_PREFIX = (process.env.NEXT_PUBLIC_ESTUDIO_BASE_PATH || "").replace(
	/\/+$/,
	"",
);
const WASM_BASE_PATH = `${BASE_PREFIX}/mediapipe/wasm`;
const MODEL_PATH = `${BASE_PREFIX}/mediapipe/models/blaze_face_short_range.tflite`;
const MIN_CONFIDENCE = 0.5;
const DEFAULT_SAMPLES = 5;

let detectorLoading: Promise<FaceDetector> | null = null;

function loadDetector(): Promise<FaceDetector> {
	detectorLoading ??= (async () => {
		const { FaceDetector, FilesetResolver } = await import(
			"@mediapipe/tasks-vision"
		);
		const fileset = await FilesetResolver.forVisionTasks(WASM_BASE_PATH);
		return FaceDetector.createFromOptions(fileset, {
			baseOptions: { modelAssetPath: MODEL_PATH, delegate: "CPU" },
			runningMode: "IMAGE",
			minDetectionConfidence: MIN_CONFIDENCE,
		});
	})().catch((error) => {
		// A failed load (old browser, missing asset) may succeed on a later try.
		detectorLoading = null;
		throw error;
	});
	return detectorLoading;
}

/** The largest face in the image, in fractions of its size, or null. */
export async function detectLargestFace({
	source,
	width,
	height,
}: {
	source: OffscreenCanvas | HTMLCanvasElement | ImageBitmap;
	width: number;
	height: number;
}): Promise<FaceBox | null> {
	const detector = await loadDetector();
	const { detections } = detector.detect(source);
	let largest: FaceBox | null = null;
	let largestArea = 0;
	for (const detection of detections) {
		const box = detection.boundingBox;
		if (!box) continue;
		const area = box.width * box.height;
		if (area <= largestArea) continue;
		largestArea = area;
		largest = {
			centerX: (box.originX + box.width / 2) / width,
			centerY: (box.originY + box.height / 2) / height,
			width: box.width / width,
			height: box.height / height,
		};
	}
	return largest;
}

export interface SpeakerFaceMeasurement {
	face: FaceBox | null;
	/** Frames sampled, and how many of them had a face. */
	samples: number;
	detected: number;
}

/**
 * Where the speaker's face is in the main-track footage between two timeline
 * times. Reads source frames directly (overlays and captions cannot hide the
 * face) and never moves the playhead. Detection failures return `face: null`
 * rather than throwing: callers fall back to a default framing.
 */
export async function measureSpeakerFace({
	editor,
	startSeconds,
	endSeconds,
	samples = DEFAULT_SAMPLES,
}: {
	editor: EditorCore;
	startSeconds: number;
	endSeconds: number;
	samples?: number;
}): Promise<SpeakerFaceMeasurement> {
	const assets = new Map(
		editor.media.getAssets().map((asset) => [asset.id, asset]),
	);
	const clips = editor.scenes
		.getActiveScene()
		.tracks.main.elements.filter(
			(element): element is VideoElement => element.type === "video",
		);
	const frames = new VideoCache();
	const faces: FaceBox[] = [];
	let sampled = 0;
	try {
		for (let index = 0; index < samples; index++) {
			// Sample inside the range, never on its edges (cuts land there).
			const seconds =
				startSeconds +
				((endSeconds - startSeconds) * (index + 0.5)) / samples;
			const time = mediaTimeFromSeconds({ seconds });
			const clip = clips.find(
				(element) =>
					time >= element.startTime &&
					time < element.startTime + element.duration,
			);
			const asset = clip ? assets.get(clip.mediaId) : undefined;
			if (!clip || !asset?.file || asset.type !== "video") continue;

			const sourceTicks =
				clip.trimStart +
				getSourceTimeAtClipTime({
					clipTime: time - clip.startTime,
					retime: clip.retime,
				});
			const frame = await frames.getFrameAt({
				mediaId: asset.id,
				file: asset.file,
				time: mediaTimeToSeconds({
					time: roundMediaTime({ time: sourceTicks }),
				}),
			});
			if (!frame) continue;
			sampled++;
			const face = await detectLargestFace({
				source: frame.canvas,
				width: frame.canvas.width,
				height: frame.canvas.height,
			});
			if (face) faces.push(face);
		}
	} catch {
		return { face: null, samples: sampled, detected: 0 };
	} finally {
		frames.clearAll();
	}
	return {
		face: medianFace({ faces }),
		samples: sampled,
		detected: faces.length,
	};
}
