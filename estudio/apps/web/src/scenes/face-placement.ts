import type { FaceBox } from "./speaker-frame";

/**
 * Picks where text goes so it stays off the speaker's face. Pure geometry:
 * the face comes from `@/vision/face-detection`, in source-frame fractions.
 */

/** The detector's box stops at the forehead; hair and a cap sit above it. */
const HAIR_ABOVE_FACE = 0.35;
/**
 * Bands the text block uses, as fractions of the canvas height. The top band
 * may brush the hair: text above the head reads better than text on the chest,
 * where captions and hands already are.
 */
const TOP_BAND_END = 0.27;
const BOTTOM_BAND_START = 0.6;
const SAFE_TOP = 0.13;
const SAFE_BOTTOM = 0.79;

export type TextPlacement = "topo" | "base";

/** Top of the head and bottom of the chin, as fractions of the canvas height. */
export function faceSpanOnCanvas({
	canvasWidth,
	canvasHeight,
	sourceWidth,
	sourceHeight,
	scale,
	positionY,
	face,
}: {
	canvasWidth: number;
	canvasHeight: number;
	sourceWidth: number;
	sourceHeight: number;
	/** The clip's scale over the contain fit, and its vertical offset in pixels. */
	scale: number;
	positionY: number;
	face: FaceBox;
}): { top: number; bottom: number } {
	const contain = Math.min(
		canvasWidth / sourceWidth,
		canvasHeight / sourceHeight,
	);
	const videoHeight = sourceHeight * contain * scale;
	const toCanvas = (sourceFraction: number) =>
		(canvasHeight / 2 + positionY + (sourceFraction - 0.5) * videoHeight) /
		canvasHeight;
	const faceTop = face.centerY - face.height / 2;
	return {
		top: toCanvas(faceTop - face.height * HAIR_ABOVE_FACE),
		bottom: toCanvas(face.centerY + face.height / 2),
	};
}

/**
 * Above the head when there is room, below the chin otherwise; when the face
 * fills both bands, whichever side has more room.
 */
export function placementAwayFromFace({
	top,
	bottom,
}: {
	top: number;
	bottom: number;
}): TextPlacement {
	if (top >= TOP_BAND_END) return "topo";
	if (bottom <= BOTTOM_BAND_START) return "base";
	return top - SAFE_TOP >= SAFE_BOTTOM - bottom ? "topo" : "base";
}

/**
 * The face as a rectangle in canvas pixels, hair included, under the clip's
 * transform. Used to tell whether something drawn on the canvas covers it.
 */
export function faceBoxOnCanvas({
	canvasWidth,
	canvasHeight,
	sourceWidth,
	sourceHeight,
	scale,
	positionX,
	positionY,
	face,
}: {
	canvasWidth: number;
	canvasHeight: number;
	sourceWidth: number;
	sourceHeight: number;
	scale: number;
	positionX: number;
	positionY: number;
	face: FaceBox;
}): { left: number; top: number; right: number; bottom: number } {
	const contain = Math.min(
		canvasWidth / sourceWidth,
		canvasHeight / sourceHeight,
	);
	const videoWidth = sourceWidth * contain * scale;
	const videoHeight = sourceHeight * contain * scale;
	const x = (fraction: number) =>
		canvasWidth / 2 + positionX + (fraction - 0.5) * videoWidth;
	const y = (fraction: number) =>
		canvasHeight / 2 + positionY + (fraction - 0.5) * videoHeight;
	return {
		left: x(face.centerX - face.width / 2),
		right: x(face.centerX + face.width / 2),
		top: y(face.centerY - face.height / 2),
		bottom: y(face.centerY + face.height / 2),
	};
}