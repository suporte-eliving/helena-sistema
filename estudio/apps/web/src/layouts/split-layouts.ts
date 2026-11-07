import type { MediaAsset } from "@/media/types";
import type { TCanvasSize } from "@/project/types";
import { getDefaultBaseMaskParams } from "@/masks/builtin/box-like";
import type { RectangleMask } from "@/masks/types";
import { generateUUID } from "@/utils/id";
import type { MaskableElement } from "@/timeline";

/**
 * Split-screen layouts: the reaction / comparison frame that carries most of what works on
 * Reels today. One clip fills a slice of the canvas, another fills the rest, each cropped
 * to its own slice instead of being squashed into it.
 *
 * A slot is written in fractions of the canvas, so the same layout holds for 1080x1920,
 * 1080x1350 or a square.
 */

export interface LayoutSlot {
	/** Fractions of the canvas: 0,0 is the top-left corner. */
	x: number;
	y: number;
	width: number;
	height: number;
	label: string;
}

export interface SplitLayout {
	id: string;
	name: string;
	detail: string;
	slots: [LayoutSlot, LayoutSlot];
	/** Softness of the seam between the slices, as a fraction of the canvas height. */
	seam: number;
}

const TOP = "Em cima";
const BOTTOM = "Embaixo";
const LEFT = "Esquerda";
const RIGHT = "Direita";

export const SPLIT_LAYOUTS: SplitLayout[] = [
	{
		id: "reacao-40-60",
		name: "Reação 40/60",
		detail: "Você em cima, o vídeo comentado embaixo.",
		slots: [
			{ x: 0, y: 0, width: 1, height: 0.4, label: TOP },
			{ x: 0, y: 0.4, width: 1, height: 0.6, label: BOTTOM },
		],
		seam: 0.004,
	},
	{
		id: "meio-a-meio",
		name: "Meio a meio",
		detail: "Duas falas com o mesmo peso, ou antes e depois.",
		slots: [
			{ x: 0, y: 0, width: 1, height: 0.5, label: TOP },
			{ x: 0, y: 0.5, width: 1, height: 0.5, label: BOTTOM },
		],
		seam: 0.004,
	},
	{
		id: "foto-embaixo",
		name: "Foto embaixo",
		detail: "Print ou foto parada embaixo, você falando em cima.",
		slots: [
			{ x: 0, y: 0, width: 1, height: 0.55, label: TOP },
			{ x: 0, y: 0.55, width: 1, height: 0.45, label: "Foto" },
		],
		seam: 0.006,
	},
	{
		id: "lado-a-lado",
		name: "Lado a lado",
		detail: "Comparação direta, um ao lado do outro.",
		slots: [
			{ x: 0, y: 0, width: 0.5, height: 1, label: LEFT },
			{ x: 0.5, y: 0, width: 0.5, height: 1, label: RIGHT },
		],
		seam: 0.003,
	},
];

export function findSplitLayout(id: string) {
	return SPLIT_LAYOUTS.find((layout) => layout.id === id) ?? null;
}

/** The size a clip is drawn at before any scaling: the editor contains it in the canvas. */
function containedSize({
	source,
	canvas,
}: {
	source: { width: number; height: number };
	canvas: TCanvasSize;
}) {
	const scale = Math.min(
		canvas.width / source.width,
		canvas.height / source.height,
	);
	return { width: source.width * scale, height: source.height * scale };
}

export interface SlotPlacement {
	params: {
		"transform.scaleX": number;
		"transform.scaleY": number;
		"transform.positionX": number;
		"transform.positionY": number;
	};
	mask: RectangleMask;
}

/**
 * Places one clip in one slot: scaled to cover it without distortion, moved to its centre
 * and cropped by a rectangle mask so it never spills over the other slice.
 */
export function placeInSlot({
	slot,
	canvas,
	source,
	seam,
}: {
	slot: LayoutSlot;
	canvas: TCanvasSize;
	source: { width: number; height: number };
	seam: number;
}): SlotPlacement {
	const target = {
		width: slot.width * canvas.width,
		height: slot.height * canvas.height,
	};
	const contained = containedSize({ source, canvas });
	// Cover, never letterbox: the larger ratio wins and the excess is cropped away.
	const scale = Math.max(
		target.width / contained.width,
		target.height / contained.height,
	);
	const drawn = {
		width: contained.width * scale,
		height: contained.height * scale,
	};
	const centre = {
		x: (slot.x + slot.width / 2) * canvas.width,
		y: (slot.y + slot.height / 2) * canvas.height,
	};
	return {
		params: {
			"transform.scaleX": scale,
			"transform.scaleY": scale,
			"transform.positionX": centre.x - canvas.width / 2,
			"transform.positionY": centre.y - canvas.height / 2,
		},
		mask: {
			id: generateUUID(),
			type: "rectangle",
			params: {
				...getDefaultBaseMaskParams(),
				centerX: 0,
				centerY: 0,
				rotation: 0,
				scale: 1,
				// Mask units are fractions of the clip as drawn, not of the canvas.
				width: target.width / drawn.width,
				height: target.height / drawn.height,
				// A soft edge on the seam reads as one composition instead of two windows.
				feather: (seam * canvas.height) / Math.max(drawn.width, drawn.height),
			},
		},
	};
}

export function sourceSizeOf({
	element,
	assets,
}: {
	element: MaskableElement;
	assets: MediaAsset[];
}) {
	if (element.type === "video" || element.type === "image") {
		const asset = assets.find((item) => item.id === element.mediaId);
		if (asset?.width && asset.height)
			return { width: asset.width, height: asset.height };
	}
	return null;
}
