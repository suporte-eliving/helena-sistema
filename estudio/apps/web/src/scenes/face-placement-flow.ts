import type { EditorCore } from "@/core";
import { getVisibleElementsWithBounds } from "@/preview/element-bounds";
import type { CreateGraphicElement, VideoElement } from "@/timeline";
import { measureSpeakerFace } from "@/vision/face-detection";
import { mediaTimeToSeconds } from "@/wasm";
import {
	faceSpanOnCanvas,
	placementAwayFromFace,
	type TextPlacement,
} from "./face-placement";

function readNumber({
	value,
	fallback,
}: {
	value: unknown;
	fallback: number;
}): number {
	return typeof value === "number" && Number.isFinite(value) ? value : fallback;
}

/** Air left between the block and the caption under it, as a share of the height. */
const CAPTION_GAP = 0.012;
/** Below this much room between chin and captions the lettering gets cramped. */
export const MIN_LETTERING_BAND = 0.1;

/**
 * Top of the highest text clip on screen during the scene that sits below
 * `below`, as a fraction of the canvas height: where a block placed under the
 * chin has to stop so it does not land on the captions. Null when there is none.
 */
export function captionTopDuring({
	editor,
	scene,
	below,
}: {
	editor: EditorCore;
	scene: CreateGraphicElement;
	below: number;
}): number | null {
	const { tracks } = editor.scenes.getActiveScene();
	const { canvasSize } = editor.project.getActive().settings;
	const mediaAssets = editor.media.getAssets();
	const start = scene.startTime;
	const end = scene.startTime + scene.duration;
	let top: number | null = null;
	for (const track of tracks.overlay) {
		if (track.type !== "text") continue;
		for (const element of track.elements) {
			if (element.startTime >= end || element.startTime + element.duration <= start) {
				continue;
			}
			const middle = element.startTime + element.duration / 2;
			const visible = getVisibleElementsWithBounds({
				tracks,
				currentTime: middle,
				canvasSize,
				mediaAssets,
			}).find((entry) => entry.elementId === element.id);
			if (!visible) continue;
			const elementTop =
				(visible.bounds.cy - Math.abs(visible.bounds.height) / 2) /
				canvasSize.height;
			if (elementTop <= below) continue;
			top = top === null ? elementTop : Math.min(top, elementTop);
		}
	}
	return top === null ? null : Math.round((top - CAPTION_GAP) * 1000) / 1000;
}

/**
 * Chooses `topo` or `base` for a scene from where the speaker's face is on
 * the canvas during it. Returns null when there is no footage or no face: the
 * scene then keeps its own default and the caller says so.
 */
export async function placeSceneAwayFromFace({
	editor,
	scene,
}: {
	editor: EditorCore;
	scene: CreateGraphicElement;
}): Promise<{
	posicao: TextPlacement;
	/** Head top (topo) or chin (base), as a fraction of the canvas height. */
	limite: number;
	/** Top of the head, whatever the placement. */
	headTop: number;
	detected: number;
	samples: number;
} | null> {
	const startSeconds = mediaTimeToSeconds({ time: scene.startTime });
	const endSeconds = startSeconds + mediaTimeToSeconds({ time: scene.duration });
	const middle = scene.startTime + scene.duration / 2;
	const clip = editor.scenes
		.getActiveScene()
		.tracks.main.elements.find(
			(element): element is VideoElement =>
				element.type === "video" &&
				element.startTime <= middle &&
				element.startTime + element.duration > middle,
		);
	if (!clip) return null;
	const asset = editor.media
		.getAssets()
		.find((candidate) => candidate.id === clip.mediaId);
	if (!asset?.width || !asset.height) return null;

	const measured = await measureSpeakerFace({ editor, startSeconds, endSeconds });
	if (!measured.face) return null;

	const { canvasSize } = editor.project.getActive().settings;
	const span = faceSpanOnCanvas({
		canvasWidth: canvasSize.width,
		canvasHeight: canvasSize.height,
		sourceWidth: asset.width,
		sourceHeight: asset.height,
		scale: readNumber({ value: clip.params["transform.scaleY"], fallback: 1 }),
		positionY: readNumber({
			value: clip.params["transform.positionY"],
			fallback: 0,
		}),
		face: measured.face,
	});
	const posicao = placementAwayFromFace(span);
	const edge = posicao === "topo" ? span.top : span.bottom;
	return {
		posicao,
		limite: Math.round(Math.min(1, Math.max(0, edge)) * 1000) / 1000,
		headTop: Math.round(Math.min(1, Math.max(0, span.top)) * 1000) / 1000,
		detected: measured.detected,
		samples: measured.samples,
	};
}
