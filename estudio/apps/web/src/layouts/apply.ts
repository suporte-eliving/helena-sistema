import { BatchCommand } from "@/commands/batch-command";
import { InsertElementCommand } from "@/commands/timeline/element/insert-element";
import type { EditorCore } from "@/core";
import type { ParamValues } from "@/params";
import type { MaskableElement, TimelineElement } from "@/timeline";
import type { RectangleMask } from "@/masks/types";
import type { MediaTime } from "@/wasm";
import { buildElementFromMedia } from "@/timeline/element-utils";
import { mediaTimeFromSeconds, mediaTimeToSeconds } from "@/wasm";
import { slotIndexes, volumesFor, type SplitSettings } from "./settings";
import { placeInSlot, sourceSizeOf, type SplitLayout } from "./split-layouts";

/**
 * Puts two clips in one frame, in a single undoable step.
 *
 * The main clip leads: it sets how long the scene is. A support clip that runs longer
 * is trimmed; one that runs short is repeated, because leaving its area empty looks
 * broken and the editor has no freeze frame yet. The person is told either way — the
 * caller reports `warning`.
 */

export interface LayoutTarget {
	trackId: string;
	element: TimelineElement;
}

export function canPlaceInLayout(
	element: TimelineElement,
): element is MaskableElement {
	return element.type === "video" || element.type === "image";
}

/** Turns editor placements (track + element ids) into layout targets. */
export function resolveLayoutTargets({
	editor,
	placements,
}: {
	editor: EditorCore;
	placements: Array<{ trackId: string; elementId: string }>;
}): LayoutTarget[] {
	const tracks = editor.scenes.getActiveScene().tracks;
	const all = [...tracks.overlay, tracks.main, ...tracks.audio];
	return placements.flatMap(({ trackId, elementId }) => {
		const track = all.find((item) => item.id === trackId);
		const element = track?.elements.find((item) => item.id === elementId);
		return element ? [{ trackId, element }] : [];
	});
}

function framing({
	editor,
	layout,
	settings,
	target,
	slot,
	volumeDb,
	drawsDivider,
}: {
	editor: EditorCore;
	layout: SplitLayout;
	settings: SplitSettings;
	target: LayoutTarget;
	slot: 0 | 1;
	volumeDb: number;
	drawsDivider: boolean;
}) {
	const element = target.element;
	if (!canPlaceInLayout(element))
		throw new Error("Escolha dois clipes de vídeo ou imagem.");
	const source = sourceSizeOf({ element, assets: editor.media.getAssets() });
	if (!source)
		throw new Error(
			`Não foi possível ler o tamanho de "${element.name}". Reimporte o arquivo e tente de novo.`,
		);
	const placement = placeInSlot({
		slot: layout.slots[slot],
		canvas: editor.project.getActive().settings.canvasSize,
		source,
		// A soft seam is the "sombra suave"; the other two get a hard edge.
		seam: settings.divider === "shadow" ? layout.seam : 0,
	});
	const params: ParamValues = { ...element.params, ...placement.params };
	if (element.type === "video") params.volume = volumeDb;
	// The line is drawn on one clip only: stroking both would double it on the seam.
	const mask =
		settings.divider === "line" && drawsDivider
			? {
					...placement.mask,
					params: {
						...placement.mask.params,
						strokeColor: "#ffffff",
						strokeWidth: 4,
						strokeAlign: "outside" as const,
					},
				}
			: placement.mask;
	return {
		trackId: target.trackId,
		elementId: element.id,
		patch: { params, masks: [mask] },
	};
}

export interface SplitResult {
	layoutId: string;
	/** Something the person has to know before the edit runs, or "". */
	warning: string;
}

export function applySplitLayout({
	editor,
	layout,
	settings,
	main,
	support,
}: {
	editor: EditorCore;
	layout: SplitLayout;
	settings: SplitSettings;
	main: LayoutTarget;
	support: LayoutTarget;
}): SplitResult {
	const slots = slotIndexes(settings);
	const volumes = volumesFor(settings.audio);
	const updates: Array<{
		trackId: string;
		elementId: string;
		patch: {
			params: ParamValues;
			masks: RectangleMask[];
			duration?: MediaTime;
		};
	}> = [
		framing({
			editor,
			layout,
			settings,
			target: main,
			slot: slots.main,
			volumeDb: volumes.main,
			drawsDivider: slots.main === 1,
		}),
		framing({
			editor,
			layout,
			settings,
			target: support,
			slot: slots.support,
			volumeDb: volumes.support,
			drawsDivider: slots.support === 1,
		}),
	];

	// The main clip decides the length of the scene.
	const mainSeconds = mediaTimeToSeconds({ time: main.element.duration });
	const supportSeconds = mediaTimeToSeconds({ time: support.element.duration });
	let warning = "";
	const repeats: number[] = [];
	if (support.element.type !== "image" && supportSeconds > mainSeconds + 0.05) {
		updates[1] = {
			...updates[1],
			patch: {
				...updates[1].patch,
				duration: mediaTimeFromSeconds({ seconds: mainSeconds }),
			},
		};
		warning = `O apoio é mais longo (${format(supportSeconds)}) e foi aparado em ${format(mainSeconds)}.`;
	} else if (
		support.element.type !== "image" &&
		supportSeconds > 0 &&
		supportSeconds < mainSeconds - 0.05
	) {
		if (settings.repeatSupport) {
			for (
				let start = supportSeconds;
				start < mainSeconds - 0.05;
				start += supportSeconds
			)
				repeats.push(start);
			warning = `O apoio tem ${format(supportSeconds)} e vai repetir até ${format(mainSeconds)}.`;
		} else {
			warning = `O apoio acaba em ${format(supportSeconds)}; a área dele fica vazia depois disso.`;
		}
	}

	editor.timeline.updateElements({ updates });
	if (repeats.length)
		repeatSupport({ editor, support, updates, repeats, mainSeconds });
	return { layoutId: layout.id, warning };
}

/** Copies of the support clip, back to back, on its own track. */
function repeatSupport({
	editor,
	support,
	updates,
	repeats,
	mainSeconds,
}: {
	editor: EditorCore;
	support: LayoutTarget;
	updates: Array<{ patch: { params: ParamValues; masks: RectangleMask[] } }>;
	repeats: number[];
	mainSeconds: number;
}) {
	const element = support.element;
	if (element.type !== "video" && element.type !== "image") return;
	const supportSeconds = mediaTimeToSeconds({ time: element.duration });
	const commands = repeats.map((startSeconds) => {
		const seconds = Math.min(supportSeconds, mainSeconds - startSeconds);
		const copy = buildElementFromMedia({
			mediaId: element.mediaId,
			mediaType: element.type,
			name: element.name,
			duration: mediaTimeFromSeconds({ seconds }),
			startTime: mediaTimeFromSeconds({ seconds: startSeconds }),
		});
		// The repeat is the same clip again: same framing, same crop, same volume.
		// The crop is not optional — without it the copy covers the whole frame.
		if (copy.type !== "video" && copy.type !== "image")
			throw new Error("Só vídeo ou imagem pode repetir na tela dividida.");
		copy.params = updates[1].patch.params;
		copy.masks = updates[1].patch.masks;
		return new InsertElementCommand({
			element: copy,
			placement: { mode: "explicit", trackId: support.trackId },
		});
	});
	editor.command.execute({ command: new BatchCommand(commands) });
}

function format(seconds: number) {
	const whole = Math.round(seconds);
	return `${Math.floor(whole / 60)}:${String(whole % 60).padStart(2, "0")}`;
}

/** Undoes the framing: full canvas again, no crop. */
export function clearSplitLayout({
	editor,
	targets,
}: {
	editor: EditorCore;
	targets: LayoutTarget[];
}) {
	editor.timeline.updateElements({
		updates: targets.map((target) => ({
			trackId: target.trackId,
			elementId: target.element.id,
			patch: {
				params: {
					...target.element.params,
					"transform.scaleX": 1,
					"transform.scaleY": 1,
					"transform.positionX": 0,
					"transform.positionY": 0,
				},
				masks: [],
			},
		})),
	});
}
