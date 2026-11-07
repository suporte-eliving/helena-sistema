/**
 * Emphasis zoom: on a strong word the camera moves in on the speaker's face
 * and settles back. Pure geometry and keyframes; the face comes from
 * `@/vision/face-detection` and the clip's own transform.
 *
 * The zoom is about the face, not the frame centre: the face stays where it
 * was and grows, so nothing of the head is cut. The footage still covers the
 * canvas, because scaling up about any point inside the frame only pushes the
 * edges further out.
 */

import type { ScalarAnimationChannel } from "@/animation/types";
import { generateUUID } from "@/utils/id";
import { mediaTimeFromSeconds } from "@/wasm";

export type ZoomStyle = "smooth" | "punch";

export interface ZoomTransform {
	scaleX: number;
	scaleY: number;
	positionX: number;
	positionY: number;
}

export interface CanvasBox {
	left: number;
	top: number;
	right: number;
	bottom: number;
}

/** A zoom on one clip, in seconds from the clip's start. */
export interface ZoomWindow {
	start: number;
	end: number;
	zoomed: ZoomTransform;
}

/** The move in starts this much before the word, so it lands as the word is heard. */
export const ZOOM_LEAD_SECONDS = 0.08;
export const ZOOM_IN_SECONDS = 0.24;
export const ZOOM_OUT_SECONDS = 0.32;
/** Below this the move reads as a wobble, not a zoom. */
export const MIN_ZOOM = 1.04;
/** Air kept between the head and the edge of the canvas. */
const EDGE_MARGIN = 0.02;

const easeOutCubic = (value: number) => 1 - (1 - value) ** 3;
const easeInOutCubic = (value: number) =>
	value < 0.5 ? 4 * value ** 3 : 1 - (-2 * value + 2) ** 3 / 2;
const IN_STEPS = [0, 1 / 3, 2 / 3, 1].map((step) => ({ step, amount: easeOutCubic(step) }));
const OUT_STEPS = [0, 1 / 3, 2 / 3, 1].map((step) => ({ step, amount: easeInOutCubic(step) }));

/**
 * The largest zoom about `focus` that keeps `head` (face plus hair, canvas
 * pixels) inside the canvas with a small margin.
 */
export function zoomLimit({
	head,
	focus,
	width,
	height,
}: {
	head: CanvasBox;
	focus: { x: number; y: number };
	width: number;
	height: number;
}): number {
	const marginX = width * EDGE_MARGIN;
	const marginY = height * EDGE_MARGIN;
	let limit = Number.POSITIVE_INFINITY;
	const bound = ({
		point,
		center,
		low,
		high,
	}: {
		point: number;
		center: number;
		low: number;
		high: number;
	}) => {
		const offset = point - center;
		if (offset < 0) limit = Math.min(limit, (center - low) / -offset);
		if (offset > 0) limit = Math.min(limit, (high - center) / offset);
	};
	bound({ point: head.left, center: focus.x, low: marginX, high: width - marginX });
	bound({ point: head.right, center: focus.x, low: marginX, high: width - marginX });
	bound({ point: head.top, center: focus.y, low: marginY, high: height - marginY });
	bound({ point: head.bottom, center: focus.y, low: marginY, high: height - marginY });
	return Math.max(1, limit);
}

/** The clip's transform zoomed by `zoom` about `focus` (canvas pixels from the top left). */
export function zoomedTransform({
	base,
	focus,
	zoom,
	width,
	height,
}: {
	base: ZoomTransform;
	focus: { x: number; y: number };
	zoom: number;
	width: number;
	height: number;
}): ZoomTransform {
	const centerX = width / 2 + base.positionX;
	const centerY = height / 2 + base.positionY;
	const toScale = (value: number) => Math.round(value * 10000) / 10000;
	const toPixels = (value: number) => Math.round(value * 100) / 100;
	return {
		scaleX: toScale(base.scaleX * zoom),
		scaleY: toScale(base.scaleY * zoom),
		positionX: toPixels(focus.x + zoom * (centerX - focus.x) - width / 2),
		positionY: toPixels(focus.y + zoom * (centerY - focus.y) - height / 2),
	};
}

/**
 * Keeps the windows that fit: inside the clip with room for the move out, and
 * clear of the one before. Returns the kept windows (ends trimmed to fit) and
 * why each dropped one was dropped, by index in the input.
 */
export function fitZoomWindows({
	windows,
	clipSeconds,
	style,
}: {
	windows: ZoomWindow[];
	clipSeconds: number;
	style: ZoomStyle;
}): { kept: ZoomWindow[]; dropped: Array<{ index: number; reason: string }> } {
	const lead = style === "smooth" ? ZOOM_LEAD_SECONDS : 0;
	const into = style === "smooth" ? ZOOM_IN_SECONDS : 0;
	const out = style === "smooth" ? ZOOM_OUT_SECONDS : 0;
	const kept: ZoomWindow[] = [];
	const dropped: Array<{ index: number; reason: string }> = [];
	const order = windows
		.map((window, index) => ({ window, index }))
		.sort((left, right) => left.window.start - right.window.start);
	let freeFrom = 0;
	for (const { window, index } of order) {
		const start = Math.max(window.start, lead);
		const end = Math.min(window.end, clipSeconds - out - 0.02);
		if (start - lead < freeFrom) {
			dropped.push({ index, reason: "too close to the zoom before it" });
			continue;
		}
		if (end - start < into + 0.3) {
			dropped.push({ index, reason: "too close to a cut: no room to move in and back" });
			continue;
		}
		kept.push({ ...window, start, end });
		freeFrom = end + out + 0.1;
	}
	return { kept, dropped };
}

/**
 * The four transform channels for a clip with these zooms. `smooth` eases in
 * just before the word and back out after the hold; `punch` jumps in on the
 * word and jumps back, the hard-cut zoom of fast edits.
 */
export function emphasisZoomChannels({
	base,
	windows,
	clipSeconds,
	style,
}: {
	base: ZoomTransform;
	windows: ZoomWindow[];
	clipSeconds: number;
	style: ZoomStyle;
}): Record<keyof ZoomTransform, ScalarAnimationChannel> {
	type Point = { seconds: number; value: ZoomTransform; step: boolean };
	const points: Point[] = [{ seconds: 0, value: base, step: style === "punch" }];
	const mix = ({ to, amount }: { to: ZoomTransform; amount: number }): ZoomTransform => ({
		scaleX: base.scaleX + (to.scaleX - base.scaleX) * amount,
		scaleY: base.scaleY + (to.scaleY - base.scaleY) * amount,
		positionX: base.positionX + (to.positionX - base.positionX) * amount,
		positionY: base.positionY + (to.positionY - base.positionY) * amount,
	});
	for (const window of windows) {
		if (style === "punch") {
			points.push({ seconds: window.start, value: window.zoomed, step: true });
			points.push({ seconds: window.end, value: base, step: true });
			continue;
		}
		const inStart = window.start - ZOOM_LEAD_SECONDS;
		for (const { step, amount } of IN_STEPS) {
			points.push({
				seconds: inStart + step * ZOOM_IN_SECONDS,
				value: mix({ to: window.zoomed, amount }),
				step: false,
			});
		}
		for (const { step, amount } of OUT_STEPS) {
			points.push({
				seconds: window.end + step * ZOOM_OUT_SECONDS,
				value: mix({ to: window.zoomed, amount: 1 - amount }),
				step: false,
			});
		}
	}
	points.push({ seconds: clipSeconds, value: base, step: false });

	// One key per instant: a window that starts at the clip's first frame
	// replaces the opening base key.
	const unique: Point[] = [];
	for (const point of points.sort((left, right) => left.seconds - right.seconds)) {
		const previous = unique[unique.length - 1];
		if (previous && Math.abs(previous.seconds - point.seconds) < 0.001) {
			unique[unique.length - 1] = point;
		} else {
			unique.push(point);
		}
	}

	const channel = (pick: (value: ZoomTransform) => number): ScalarAnimationChannel => ({
		keys: unique.map((point) => ({
			id: generateUUID(),
			time: mediaTimeFromSeconds({ seconds: Math.max(0, point.seconds) }),
			value: Math.round(pick(point.value) * 10000) / 10000,
			segmentToNext: point.step ? ("step" as const) : ("linear" as const),
			tangentMode: "auto" as const,
		})),
	});
	return {
		scaleX: channel((value) => value.scaleX),
		scaleY: channel((value) => value.scaleY),
		positionX: channel((value) => value.positionX),
		positionY: channel((value) => value.positionY),
	};
}
