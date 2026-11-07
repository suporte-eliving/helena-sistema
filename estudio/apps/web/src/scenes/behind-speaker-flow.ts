import type { EditorCore } from "@/core";
import type { CreateTimelineElement, ElementRef } from "@/timeline";
import { PlaceBehindSpeakerCommand } from "./behind-speaker";

const NOTE =
	"The person is cut out locally, frame by frame (2.5D layering, not 3D). Fine hair and fast hands can show a soft edge: inspect a frame, and keep the layer behind short and large. The cut-out copies do not follow later edits to the main footage: undo and place again after changing cuts.";

function hasFootage({
	editor,
	start,
	end,
}: {
	editor: EditorCore;
	start: number;
	end: number;
}): boolean {
	return editor.scenes
		.getActiveScene()
		.tracks.main.elements.some(
			(element) =>
				element.type === "video" &&
				element.startTime < end &&
				element.startTime + element.duration > start,
		);
}

/**
 * Puts an existing overlay, or a new one, behind the speaker in one undo.
 * Refuses what cannot work (the footage itself, audio, no video under it)
 * before touching the timeline.
 */
export function placeBehindSpeaker({
	editor,
	target,
	insert,
}: {
	editor: EditorCore;
	target?: ElementRef;
	insert?: CreateTimelineElement;
}) {
	const tracks = editor.scenes.getActiveScene().tracks;
	if (target) {
		if (target.trackId === tracks.main.id) {
			throw new Error(
				"That clip is the main footage. Choose a text, scene, image or sticker above it.",
			);
		}
		const element = tracks.overlay
			.find((track) => track.id === target.trackId)
			?.elements.find((candidate) => candidate.id === target.elementId);
		if (!element || element.type === "effect") {
			throw new Error(
				"Choose a visual overlay (text, scene, image, sticker) from the editor state.",
			);
		}
		if (
			!hasFootage({
				editor,
				start: element.startTime,
				end: element.startTime + element.duration,
			})
		) {
			throw new Error(
				"There is no video on the main track under that clip, so there is no person to put in front.",
			);
		}
	} else if (insert) {
		if (
			!hasFootage({
				editor,
				start: insert.startTime,
				end: insert.startTime + insert.duration,
			})
		) {
			throw new Error(
				"behindSpeaker needs video on the main track during the scene.",
			);
		}
	}

	const command = new PlaceBehindSpeakerCommand({ target, insert });
	editor.command.execute({ command });
	const placed = command.getTarget();
	const personTrackId = command.getPersonTrackId();
	if (!placed || !personTrackId) {
		throw new Error("The editor rejected this placement.");
	}
	return {
		trackId: placed.trackId,
		elementId: placed.elementId,
		personTrackId,
		personClips: command.getPersonClipCount(),
		undoSteps: 1,
		note: NOTE,
	};
}
