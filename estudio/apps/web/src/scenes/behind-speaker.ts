import { splitAnimationsAtTime } from "@/animation";
import { Command, type CommandResult } from "@/commands/base-command";
import { InsertElementCommand } from "@/commands/timeline/element/insert-element";
import { EditorCore } from "@/core";
import { getSourceSpanAtClipTime } from "@/retime";
import type {
	CreateTimelineElement,
	ElementRef,
	SceneTracks,
	VideoElement,
	VideoTrack,
} from "@/timeline";
import { buildEmptyTrack } from "@/timeline/placement/track-factory";
import { generateUUID } from "@/utils/id";
import { moveSceneTrackBelowText } from "./insert-scene";
import { PERSON_TRACK_NAME } from "./track-order";
import {
	addMediaTime,
	maxMediaTime,
	minMediaTime,
	roundMediaTime,
	subMediaTime,
	type MediaTime,
} from "@/wasm";


/**
 * The part of a main-track clip between two timeline times, as a new clip that
 * draws only the person. It shows the same source frames, framing, effects and
 * animation as the original, so the cut-out lines up with the footage under it.
 */
export function buildPersonClip({
	clip,
	start,
	end,
}: {
	clip: VideoElement;
	start: MediaTime;
	end: MediaTime;
}): VideoElement {
	const clipEnd = addMediaTime({ a: clip.startTime, b: clip.duration });
	const pieceStart = maxMediaTime({ a: clip.startTime, b: start });
	const pieceEnd = minMediaTime({ a: clipEnd, b: end });
	const before = subMediaTime({ a: pieceStart, b: clip.startTime });
	const duration = subMediaTime({ a: pieceEnd, b: pieceStart });

	// Snap each source-side boundary once and derive the spans from them, the
	// same discipline the split command uses to keep the pieces in sync.
	const span = (clipTime: MediaTime) =>
		roundMediaTime({
			time: getSourceSpanAtClipTime({ clipTime, retime: clip.retime }),
		});
	const sourceBefore = span(before);
	const sourceThrough = span(addMediaTime({ a: before, b: duration }));
	const sourceTotal = span(clip.duration);

	// Keyframes are relative to the clip start: keep the ones inside the piece,
	// rebased, so a zoom or pan on the footage moves the cut-out with it.
	let animations = clip.animations;
	if (before > 0) {
		animations = splitAnimationsAtTime({
			animations,
			splitTime: before,
		}).rightAnimations;
	}
	if (pieceEnd < clipEnd) {
		animations = splitAnimationsAtTime({
			animations,
			splitTime: duration,
		}).leftAnimations;
	}

	return {
		...clip,
		id: generateUUID(),
		name: `${clip.name} (pessoa)`,
		startTime: pieceStart,
		duration,
		trimStart: addMediaTime({ a: clip.trimStart, b: sourceBefore }),
		trimEnd: addMediaTime({
			a: clip.trimEnd,
			b: subMediaTime({ a: sourceTotal, b: sourceThrough }),
		}),
		animations,
		cutout: "person",
	};
}

/**
 * Puts an overlay (text, scene, image) behind the speaker: a muted track is
 * added directly above it holding person-only copies of the main-track footage
 * for the overlay's duration. One undo. When `insert` is given the overlay is
 * created in the same step.
 */
export class PlaceBehindSpeakerCommand extends Command {
	// Nothing moves in time, so there is nothing for ripple to close.
	public readonly handlesRipple = true;
	private savedState: SceneTracks | null = null;
	private personTrackId: string | null = null;
	private personClips = 0;

	constructor(
		private readonly input: {
			target?: ElementRef;
			insert?: CreateTimelineElement;
		},
	) {
		super();
	}

	private inserted: InsertElementCommand | null = null;

	getTarget(): ElementRef | null {
		if (this.input.target) return this.input.target;
		const trackId = this.inserted?.getTrackId();
		return trackId && this.inserted
			? { trackId, elementId: this.inserted.getElementId() }
			: null;
	}

	getPersonTrackId(): string | null {
		return this.personTrackId;
	}

	getPersonClipCount(): number {
		return this.personClips;
	}

	execute(): CommandResult | undefined {
		const editor = EditorCore.getInstance();
		this.savedState = editor.scenes.getActiveScene().tracks;
		let result: CommandResult | undefined;
		if (this.input.insert) {
			this.inserted = new InsertElementCommand({
				element: this.input.insert,
				placement: { mode: "auto" },
			});
			result = this.inserted.execute();
			// Captions stay in front of both the text and the person covering it.
			const insertedTrackId = this.inserted.getTrackId();
			if (insertedTrackId) moveSceneTrackBelowText({ trackId: insertedTrackId });
		}

		const target = this.getTarget();
		const tracks = editor.scenes.getActiveScene().tracks;
		const overlayIndex = tracks.overlay.findIndex(
			(track) => track.id === target?.trackId,
		);
		const element = tracks.overlay[overlayIndex]?.elements.find(
			(candidate) => candidate.id === target?.elementId,
		);
		if (!element) return result;

		const start = element.startTime;
		const end = addMediaTime({ a: element.startTime, b: element.duration });
		const clips = tracks.main.elements
			.filter(
				(candidate): candidate is VideoElement =>
					candidate.type === "video" &&
					candidate.startTime < end &&
					candidate.startTime + candidate.duration > start,
			)
			.map((clip) => buildPersonClip({ clip, start, end }));
		if (clips.length === 0) return result;

		// Muted: these are picture-only copies, the voice stays on the main track.
		const personTrack: VideoTrack = {
			...buildEmptyTrack({
				id: generateUUID(),
				type: "video",
				name: PERSON_TRACK_NAME,
			}),
			muted: true,
			elements: clips,
		};
		// overlay[0] is the top layer: inserting at the target's index puts the
		// person directly above it and below everything that was above.
		editor.timeline.updateTracks({
			...tracks,
			overlay: [
				...tracks.overlay.slice(0, overlayIndex),
				personTrack,
				...tracks.overlay.slice(overlayIndex),
			],
		});
		this.personTrackId = personTrack.id;
		this.personClips = clips.length;
		return result;
	}

	undo(): void {
		if (this.savedState) {
			EditorCore.getInstance().timeline.updateTracks(this.savedState);
		}
	}
}
