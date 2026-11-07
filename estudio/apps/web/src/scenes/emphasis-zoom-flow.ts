import { UpdateElementsCommand } from "@/commands/timeline/element/update-elements";
import type { EditorCore } from "@/core";
import type { TimelineElement, VideoElement } from "@/timeline";
import { measureSpeakerFace } from "@/vision/face-detection";
import { mediaTimeFromSeconds, mediaTimeToSeconds } from "@/wasm";
import {
	MIN_ZOOM,
	emphasisZoomChannels,
	fitZoomWindows,
	zoomLimit,
	zoomedTransform,
	type ZoomStyle,
	type ZoomTransform,
	type ZoomWindow,
} from "./emphasis-zoom";
import { faceBoxOnCanvas } from "./face-placement";

const TRANSFORM_ANIMATION_PREFIX = "transform.";
/** The detector's box stops at the forehead; hair sits above it. */
const HAIR_ABOVE_FACE = 0.35;

function numberParam({
	element,
	key,
	fallback,
}: {
	element: TimelineElement;
	key: string;
	fallback: number;
}): number {
	const value = element.params[key];
	return typeof value === "number" && Number.isFinite(value) ? value : fallback;
}

type Skipped = { atSeconds: number; reason: string };

/**
 * Zooms in on the speaker's face at each requested time (a strong word) and
 * settles back after `holdSeconds`. All zooms are one undo. A time is skipped,
 * with the reason, when there is no footage, the clip already moves, a speaker
 * frame is on screen, no face is found or the head leaves no room to zoom.
 */
export async function addEmphasisZoom({
	editor,
	atSeconds,
	holdSeconds = 1.2,
	strength = 0.14,
	style = "smooth",
}: {
	editor: EditorCore;
	atSeconds: number[];
	holdSeconds?: number;
	strength?: number;
	style?: ZoomStyle;
}) {
	const { tracks } = editor.scenes.getActiveScene();
	const { canvasSize } = editor.project.getActive().settings;
	const assets = new Map(editor.media.getAssets().map((asset) => [asset.id, asset]));
	const framedScenes: TimelineElement[] = [];
	for (const track of tracks.overlay) {
		for (const element of track.elements) {
			if (element.type === "graphic" && element.params.moldura === true) {
				framedScenes.push(element);
			}
		}
	}
	const skipped: Skipped[] = [];
	const byClip = new Map<
		string,
		{ clip: VideoElement; requests: Array<{ atSeconds: number; window: ZoomWindow }> }
	>();

	for (const time of [...new Set(atSeconds)].sort((a, b) => a - b)) {
		const at = mediaTimeFromSeconds({ seconds: time });
		const clip = tracks.main.elements.find(
			(element): element is VideoElement =>
				element.type === "video" &&
				element.startTime <= at &&
				element.startTime + element.duration > at,
		);
		if (!clip) {
			skipped.push({ atSeconds: time, reason: "no footage on the main track at this time" });
			continue;
		}
		const holdEnd = mediaTimeFromSeconds({ seconds: time + holdSeconds });
		if (
			framedScenes.some(
				(scene) => scene.startTime < holdEnd && scene.startTime + scene.duration > at,
			)
		) {
			skipped.push({ atSeconds: time, reason: "a scene with the speaker frame is on screen" });
			continue;
		}
		if (
			Object.keys(clip.animations ?? {}).some((path) =>
				path.startsWith(TRANSFORM_ANIMATION_PREFIX),
			) &&
			!byClip.has(clip.id)
		) {
			skipped.push({
				atSeconds: time,
				reason:
					"this clip already moves (an earlier add_emphasis_zoom, apply_motion or a pan): pass every time in ONE add_emphasis_zoom call, or undo the earlier one first",
			});
			continue;
		}
		const asset = assets.get(clip.mediaId);
		if (!asset?.width || !asset.height) {
			skipped.push({ atSeconds: time, reason: "the footage size is unknown" });
			continue;
		}
		const measured = await measureSpeakerFace({
			editor,
			startSeconds: time,
			endSeconds: time + holdSeconds,
			samples: 3,
		});
		if (!measured.face) {
			skipped.push({ atSeconds: time, reason: "no face found here" });
			continue;
		}
		const base: ZoomTransform = {
			scaleX: numberParam({ element: clip, key: "transform.scaleX", fallback: 1 }),
			scaleY: numberParam({ element: clip, key: "transform.scaleY", fallback: 1 }),
			positionX: numberParam({ element: clip, key: "transform.positionX", fallback: 0 }),
			positionY: numberParam({ element: clip, key: "transform.positionY", fallback: 0 }),
		};
		const face = faceBoxOnCanvas({
			canvasWidth: canvasSize.width,
			canvasHeight: canvasSize.height,
			sourceWidth: asset.width,
			sourceHeight: asset.height,
			scale: base.scaleY,
			positionX: base.positionX,
			positionY: base.positionY,
			face: measured.face,
		});
		const focus = { x: (face.left + face.right) / 2, y: (face.top + face.bottom) / 2 };
		const head = {
			...face,
			top: face.top - (face.bottom - face.top) * HAIR_ABOVE_FACE,
		};
		const zoom = Math.min(
			1 + strength,
			zoomLimit({ head, focus, width: canvasSize.width, height: canvasSize.height }),
		);
		if (zoom < MIN_ZOOM) {
			skipped.push({
				atSeconds: time,
				reason: "the head already fills the frame: no room to zoom without cutting it",
			});
			continue;
		}
		const clipStart = mediaTimeToSeconds({ time: clip.startTime });
		const entry = byClip.get(clip.id) ?? { clip, requests: [] };
		entry.requests.push({
			atSeconds: time,
			window: {
				start: time - clipStart,
				end: time - clipStart + holdSeconds,
				zoomed: zoomedTransform({
					base,
					focus,
					zoom,
					width: canvasSize.width,
					height: canvasSize.height,
				}),
			},
		});
		byClip.set(clip.id, entry);
	}

	const applied: Array<{ atSeconds: number; zoom: number }> = [];
	const updates = [];
	for (const { clip, requests } of byClip.values()) {
		const clipSeconds = mediaTimeToSeconds({ time: clip.duration });
		const { kept, dropped } = fitZoomWindows({
			windows: requests.map((request) => request.window),
			clipSeconds,
			style,
		});
		for (const { index, reason } of dropped) {
			skipped.push({ atSeconds: requests[index].atSeconds, reason });
		}
		if (kept.length === 0) continue;
		for (const request of requests) {
			if (kept.some((window) => window.zoomed === request.window.zoomed)) {
				applied.push({
					atSeconds: request.atSeconds,
					zoom: Math.round((request.window.zoomed.scaleX / numberParam({ element: clip, key: "transform.scaleX", fallback: 1 })) * 100) / 100,
				});
			}
		}
		const base: ZoomTransform = {
			scaleX: numberParam({ element: clip, key: "transform.scaleX", fallback: 1 }),
			scaleY: numberParam({ element: clip, key: "transform.scaleY", fallback: 1 }),
			positionX: numberParam({ element: clip, key: "transform.positionX", fallback: 0 }),
			positionY: numberParam({ element: clip, key: "transform.positionY", fallback: 0 }),
		};
		const channels = emphasisZoomChannels({ base, windows: kept, clipSeconds, style });
		updates.push({
			trackId: tracks.main.id,
			elementId: clip.id,
			patch: {
				animations: {
					...clip.animations,
					"transform.scaleX": channels.scaleX,
					"transform.scaleY": channels.scaleY,
					"transform.positionX": channels.positionX,
					"transform.positionY": channels.positionY,
				},
			},
		});
	}
	if (updates.length > 0) {
		editor.command.execute({ command: new UpdateElementsCommand({ updates }) });
	}
	return {
		applied: applied.sort((a, b) => a.atSeconds - b.atSeconds),
		skipped: skipped.sort((a, b) => a.atSeconds - b.atSeconds),
		style,
		undoSteps: updates.length > 0 ? 1 : 0,
	};
}
