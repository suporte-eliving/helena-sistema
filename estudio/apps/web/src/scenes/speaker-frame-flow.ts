import type { ChannelData, ScalarChannel } from "@/animation/types";
import type { EditorCore } from "@/core";
import type { CreateGraphicElement } from "@/timeline";
import { measureSpeakerFace } from "@/vision/face-detection";
import { getVisibleElementsWithBounds } from "@/preview/element-bounds";
import { addMediaTime, mediaTimeToSeconds, type MediaTime } from "@/wasm";
import { DEFAULT_FACE, speakerFrameLayout, type FaceBox } from "./speaker-frame";
import {
	FRAME_MOVE_SECONDS,
	FrameSpeakerCommand,
	type ElementPatch,
} from "./speaker-frame-command";

/** The detector reports no height when the caller supplies the face; faces are roughly this tall. */
const FACE_HEIGHT_OVER_WIDTH = 1.15;
/** Share of the window's width a caption may take. */
const CAPTION_SHARE_OF_WINDOW = 0.9;

function isScalarChannel(channel: ChannelData | undefined): channel is ScalarChannel {
	if (!channel || !("keys" in channel) || !Array.isArray(channel.keys)) return false;
	const keys: unknown[] = channel.keys;
	return keys.every(
		(key) =>
			typeof key === "object" &&
			key !== null &&
			"segmentToNext" in key &&
			"value" in key &&
			typeof key.value === "number",
	);
}

/**
 * Captions shown only while the scene is on screen, shrunk to fit across the
 * speaker's window. A caption that also shows before or after the scene keeps
 * its size: it would jump halfway through.
 */
export function fitCaptionsToWindow({
	editor,
	start,
	end,
}: {
	editor: EditorCore;
	start: MediaTime;
	end: MediaTime;
}): ElementPatch[] {
	const { tracks } = editor.scenes.getActiveScene();
	const { canvasSize } = editor.project.getActive().settings;
	const mediaAssets = editor.media.getAssets();
	const { window } = speakerFrameLayout({
		canvasWidth: canvasSize.width,
		canvasHeight: canvasSize.height,
	});
	const maxWidth = window.width * CAPTION_SHARE_OF_WINDOW;
	const patches: ElementPatch[] = [];
	for (const track of tracks.overlay) {
		if (track.type !== "text") continue;
		for (const element of track.elements) {
			if (element.startTime < start || element.startTime + element.duration > end) {
				continue;
			}
			const visible = getVisibleElementsWithBounds({
				tracks,
				currentTime: element.startTime + element.duration / 2,
				canvasSize,
				mediaAssets,
			}).find((entry) => entry.elementId === element.id);
			const width = Math.abs(visible?.bounds.width ?? 0);
			if (width <= maxWidth) continue;
			const factor = maxWidth / width;
			const scaled = (key: string) => {
				const value = element.params[key];
				return (typeof value === "number" ? value : 1) * factor;
			};
			// A pulse or pop on the caption keeps its shape, at the new size.
			const animations = element.animations
				? Object.fromEntries(
						Object.entries(element.animations).map(([path, channel]) =>
							(path === "transform.scaleX" || path === "transform.scaleY") &&
							isScalarChannel(channel)
								? [
										path,
										{
											...channel,
											keys: channel.keys.map((key) => ({
												...key,
												value: key.value * factor,
											})),
										},
									]
								: [path, channel],
						),
					)
				: undefined;
			patches.push({
				trackId: track.id,
				elementId: element.id,
				patch: {
					params: {
						...element.params,
						"transform.scaleX": scaled("transform.scaleX"),
						"transform.scaleY": scaled("transform.scaleY"),
					},
					...(animations && { animations }),
				},
			});
		}
	}
	return patches;
}

/**
 * Finds the speaker's face, then places the scene and frames the footage in
 * one undo. Says how the face was found, so an agent can tell a measured
 * framing from a guessed one and check the result.
 */
export async function addSceneWithSpeakerFrame({
	editor,
	scene,
	face: supplied,
}: {
	editor: EditorCore;
	scene: CreateGraphicElement;
	face?: { centerX: number; centerY: number; width: number };
}) {
	const start = scene.startTime;
	const end = scene.startTime + scene.duration;
	const main = editor.scenes.getActiveScene().tracks.main;
	const covered = main.elements
		.filter(
			(element) =>
				element.type === "video" &&
				element.startTime < end &&
				element.startTime + element.duration > start,
		)
		.sort((a, b) => a.startTime - b.startTime);
	// The window shows whatever the main track holds: a gap would leave it black.
	let cursor: number = start;
	for (const element of covered) {
		if (element.startTime > cursor) break;
		cursor = Math.max(cursor, element.startTime + element.duration);
	}
	if (covered.length === 0 || cursor < end) {
		throw new Error(
			"frameSpeaker needs video on the main track for the whole scene. Move or shorten the scene, or place it without frameSpeaker.",
		);
	}

	let face: FaceBox;
	let faceSource: "supplied" | "detected" | "default";
	let detection: { samples: number; detected: number } | undefined;
	if (supplied) {
		face = { ...supplied, height: supplied.width * FACE_HEIGHT_OVER_WIDTH };
		faceSource = "supplied";
	} else {
		const measured = await measureSpeakerFace({
			editor,
			startSeconds: mediaTimeToSeconds({ time: start }),
			endSeconds:
				mediaTimeToSeconds({ time: start }) +
				mediaTimeToSeconds({ time: scene.duration }),
		});
		detection = { samples: measured.samples, detected: measured.detected };
		face = measured.face ?? DEFAULT_FACE;
		faceSource = measured.face ? "detected" : "default";
	}

	const textUpdates = fitCaptionsToWindow({
		editor,
		start,
		end: addMediaTime({ a: start, b: scene.duration }),
	});
	const command = new FrameSpeakerCommand({ scene, face, textUpdates });
	editor.command.execute({ command });
	const trackId = command.getTrackId();
	if (!trackId) throw new Error("The editor rejected this insertion.");
	return {
		trackId,
		elementId: command.getElementId(),
		framedClips: command.getFramedClipCount(),
		speakerMove: command.isAnimated()
			? `shrinks into the window over ${FRAME_MOVE_SECONDS} s and grows back out at the end`
			: "cuts in and out (the clips at the scene's edges are too short to animate)",
		...(textUpdates.length > 0 && { captionsFitted: textUpdates.length }),
		face: {
			centerX: Math.round(face.centerX * 1000) / 1000,
			centerY: Math.round(face.centerY * 1000) / 1000,
			width: Math.round(face.width * 1000) / 1000,
		},
		faceSource,
		...(detection && { detection }),
		...(faceSource === "default" && {
			warning:
				"No face was detected, so a typical talking-head position was assumed. Inspect a frame inside the scene; if the face is off-centre in the window, undo and call add_scene again with face.",
		}),
		undoSteps: 1,
	};
}
