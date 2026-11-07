import type { ElementAnimations, ScalarAnimationChannel } from "@/animation/types";
import { Command, type CommandResult } from "@/commands/base-command";
import { InsertElementCommand } from "@/commands/timeline/element/insert-element";
import { SplitElementsCommand } from "@/commands/timeline/element/split-elements";
import { UpdateElementsCommand } from "@/commands/timeline/element/update-elements";
import { EditorCore } from "@/core";
import type { ParamValues } from "@/params";
import type {
	CreateGraphicElement,
	SceneTracks,
	TimelineElement,
	VideoElement,
} from "@/timeline";
import { generateUUID } from "@/utils/id";
import {
	addMediaTime,
	mediaTimeFromSeconds,
	mediaTimeToSeconds,
	type MediaTime,
} from "@/wasm";
import { moveSceneTrackBelowText } from "./insert-scene";
import {
	FRAME_TRANSITION_SECONDS,
	canAnimateFrame,
	frameSpeakerTransform,
	frameTransitionSteps,
	speakerFrameLayout,
	type ClipTransform,
	type FaceBox,
} from "./speaker-frame";

const TRANSFORM_ANIMATION_PREFIX = "transform.";

export interface ElementPatch {
	trackId: string;
	elementId: string;
	patch: Partial<TimelineElement>;
}

function overlaps({
	element,
	start,
	end,
}: {
	element: TimelineElement;
	start: MediaTime;
	end: MediaTime;
}): boolean {
	return (
		element.startTime < end && element.startTime + element.duration > start
	);
}

function numberParam({
	params,
	key,
	fallback,
}: {
	params: ParamValues;
	key: string;
	fallback: number;
}): number {
	const value = params[key];
	return typeof value === "number" && Number.isFinite(value) ? value : fallback;
}

/**
 * Keyframes that move a clip between its own framing and the window: in over
 * the first steps when it opens the scene, back out over the last ones when it
 * closes it. Times are relative to the clip, as the editor stores them.
 */
export function frameMotionChannels({
	original,
	framed,
	clipSeconds,
	enter,
	exit,
}: {
	original: ClipTransform;
	framed: ClipTransform;
	clipSeconds: number;
	enter: boolean;
	exit: boolean;
}): Record<string, ScalarAnimationChannel> {
	const steps = frameTransitionSteps();
	const points: Array<{ seconds: number; amount: number }> = [];
	if (enter) points.push(...steps);
	if (exit) {
		for (const step of [...steps].reverse()) {
			points.push({ seconds: clipSeconds - step.seconds, amount: step.amount });
		}
	}
	const channel = ([from, to]: [number, number]): ScalarAnimationChannel => ({
		keys: points.map((point) => ({
			id: generateUUID(),
			time: mediaTimeFromSeconds({ seconds: point.seconds }),
			value: Math.round((from + (to - from) * point.amount) * 10000) / 10000,
			segmentToNext: "linear" as const,
			tangentMode: "auto" as const,
		})),
	});
	return {
		"transform.scaleX": channel([original.scale, framed.scale]),
		"transform.scaleY": channel([original.scale, framed.scale]),
		"transform.positionX": channel([original.positionX, framed.positionX]),
		"transform.positionY": channel([original.positionY, framed.positionY]),
	};
}

/**
 * Places a scene with the speaker inside its window, as one undoable step:
 * the main-track footage is cut at the scene's edges and the part inside is
 * resized so the face sits in the window. When the clips at the edges are long
 * enough the speaker shrinks into the window and grows back out; otherwise the
 * window cuts in and out. Footage outside the scene keeps its own framing.
 * `textUpdates` (captions refitted to the window) apply in the same step.
 */
export class FrameSpeakerCommand extends Command {
	// Durations do not change, so there is nothing for ripple to close.
	public readonly handlesRipple = true;
	private savedState: SceneTracks | null = null;
	private insert: InsertElementCommand | null = null;
	private framedClips = 0;
	private animated = false;

	constructor(
		private readonly input: {
			scene: CreateGraphicElement;
			face: FaceBox;
			textUpdates?: ElementPatch[];
		},
	) {
		super();
	}

	getElementId(): string {
		return this.insert?.getElementId() ?? "";
	}

	getTrackId(): string | null {
		return this.insert?.getTrackId() ?? null;
	}

	getFramedClipCount(): number {
		return this.framedClips;
	}

	isAnimated(): boolean {
		return this.animated;
	}

	execute(): CommandResult | undefined {
		const editor = EditorCore.getInstance();
		this.savedState = editor.scenes.getActiveScene().tracks;
		const { scene, face } = this.input;
		const start = scene.startTime;
		const end = addMediaTime({ a: scene.startTime, b: scene.duration });
		const mainTrackId = this.savedState.main.id;

		// Cut the footage at both edges of the scene. A boundary that already
		// falls on a cut is left alone by the split command.
		for (const splitTime of [start, end]) {
			const crossing = editor.scenes
				.getActiveScene()
				.tracks.main.elements.filter(
					(element) =>
						element.type === "video" &&
						element.startTime < splitTime &&
						element.startTime + element.duration > splitTime,
				)
				.map((element) => ({ trackId: mainTrackId, elementId: element.id }));
			if (crossing.length > 0) {
				new SplitElementsCommand({ elements: crossing, splitTime }).execute();
			}
		}

		const { canvasSize } = editor.project.getActive().settings;
		const { window } = speakerFrameLayout({
			canvasWidth: canvasSize.width,
			canvasHeight: canvasSize.height,
		});
		const assets = new Map(
			editor.media.getAssets().map((asset) => [asset.id, asset]),
		);
		const inside = editor.scenes
			.getActiveScene()
			.tracks.main.elements.filter(
				(element): element is VideoElement =>
					element.type === "video" && overlaps({ element, start, end }),
			)
			.sort((a, b) => a.startTime - b.startTime);
		const first = inside[0];
		const last = inside[inside.length - 1];
		this.animated =
			first !== undefined &&
			first.startTime === start &&
			last.startTime + last.duration === end &&
			canAnimateFrame({
				sceneSeconds: mediaTimeToSeconds({ time: scene.duration }),
				firstClipSeconds: mediaTimeToSeconds({ time: first.duration }),
				lastClipSeconds: mediaTimeToSeconds({ time: last.duration }),
			});

		const updates: ElementPatch[] = inside.map((element) => {
			const asset = assets.get(element.mediaId);
			const framed = frameSpeakerTransform({
				canvasWidth: canvasSize.width,
				canvasHeight: canvasSize.height,
				sourceWidth: asset?.width ?? canvasSize.width,
				sourceHeight: asset?.height ?? canvasSize.height,
				face,
				window,
			});
			const original: ClipTransform = {
				scale: numberParam({ params: element.params, key: "transform.scaleX", fallback: 1 }),
				positionX: numberParam({ params: element.params, key: "transform.positionX", fallback: 0 }),
				positionY: numberParam({ params: element.params, key: "transform.positionY", fallback: 0 }),
			};
			const params: ParamValues = {
				...element.params,
				"transform.scaleX": framed.scale,
				"transform.scaleY": framed.scale,
				"transform.positionX": framed.positionX,
				"transform.positionY": framed.positionY,
				"transform.rotate": 0,
			};
			// A zoom or pan keyframed on the clip would drag the face out of the
			// window; inside the frame the framing is fixed.
			const kept: ElementAnimations = element.animations
				? Object.fromEntries(
						Object.entries(element.animations).filter(
							([path]) => !path.startsWith(TRANSFORM_ANIMATION_PREFIX),
						),
					)
				: {};
			const enter = this.animated && element === first;
			const exit = this.animated && element === last;
			const animations: ElementAnimations =
				enter || exit
					? {
							...kept,
							...frameMotionChannels({
								original,
								framed,
								clipSeconds: mediaTimeToSeconds({ time: element.duration }),
								enter,
								exit,
							}),
						}
					: kept;
			return {
				trackId: mainTrackId,
				elementId: element.id,
				patch: {
					params,
					animations: Object.keys(animations).length ? animations : undefined,
				},
			};
		});
		this.framedClips = updates.length;
		const allUpdates = [...updates, ...(this.input.textUpdates ?? [])];
		if (allUpdates.length > 0) {
			new UpdateElementsCommand({ updates: allUpdates }).execute();
		}

		this.insert = new InsertElementCommand({
			element: {
				...scene,
				params: { ...scene.params, molduraAnimada: this.animated },
			},
			placement: { mode: "auto" },
		});
		const result = this.insert.execute();
		// Captions already on the timeline stay in front of the scene's backdrop.
		const trackId = this.insert.getTrackId();
		if (trackId) moveSceneTrackBelowText({ trackId });
		return result;
	}

	undo(): void {
		if (this.savedState) {
			EditorCore.getInstance().timeline.updateTracks(this.savedState);
		}
	}
}

/** Seconds the speaker takes to move into the window, for the agent's report. */
export const FRAME_MOVE_SECONDS = FRAME_TRANSITION_SECONDS;
