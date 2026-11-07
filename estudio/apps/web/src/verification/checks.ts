/**
 * Checks an edit can be measured against, instead of trusted to look right.
 * Pure functions over data the editor already has (an energy envelope, clip
 * times, element bounds); `integrations/verify.ts` gathers that data.
 */

/** Seconds per envelope frame; matches `buildEnergyEnvelope`. */
const HOP_SECONDS = 0.01;

export interface Interval {
	startSeconds: number;
	endSeconds: number;
}

const round2 = (value: number) => Math.round(value * 100) / 100;

/** Stretches at least `minSeconds` long where the level stays under `threshold`. */
export function findSilences({
	envelope,
	threshold,
	minSeconds,
}: {
	envelope: Float32Array;
	threshold: number;
	minSeconds: number;
}): Interval[] {
	const silences: Interval[] = [];
	let runStart = -1;
	for (let frame = 0; frame <= envelope.length; frame++) {
		const quiet = frame < envelope.length && envelope[frame] < threshold;
		if (quiet && runStart < 0) runStart = frame;
		if (!quiet && runStart >= 0) {
			const seconds = (frame - runStart) * HOP_SECONDS;
			// Rounded first: 25 frames of 10 ms must count as 0.25 s.
			if (round2(seconds) >= minSeconds) {
				silences.push({
					startSeconds: round2(runStart * HOP_SECONDS),
					endSeconds: round2(frame * HOP_SECONDS),
				});
			}
			runStart = -1;
		}
	}
	return silences;
}

/**
 * Cuts that land while sound is playing on both sides: the usual sign of a
 * word clipped by the edit. A cut in a pause has quiet on at least one side.
 */
export function findCutsInSound({
	envelope,
	threshold,
	cutSeconds,
	reachSeconds = 0.03,
}: {
	envelope: Float32Array;
	threshold: number;
	cutSeconds: number[];
	reachSeconds?: number;
}): number[] {
	const reach = Math.max(1, Math.round(reachSeconds / HOP_SECONDS));
	const loud = ({ from, to }: { from: number; to: number }) => {
		for (let frame = from; frame < to; frame++) {
			if (frame < 0 || frame >= envelope.length) return false;
			if (envelope[frame] < threshold) return false;
		}
		return true;
	};
	return cutSeconds
		.filter((seconds) => {
			const frame = Math.round(seconds / HOP_SECONDS);
			return (
				loud({ from: frame - reach, to: frame }) &&
				loud({ from: frame, to: frame + reach })
			);
		})
		.map(round2);
}

export interface Box {
	left: number;
	top: number;
	right: number;
	bottom: number;
}

/** Share of `inner`'s area that lies inside `outer`, from 0 to 1. */
export function overlapShare({ inner, outer }: { inner: Box; outer: Box }): number {
	const width = Math.min(inner.right, outer.right) - Math.max(inner.left, outer.left);
	const height = Math.min(inner.bottom, outer.bottom) - Math.max(inner.top, outer.top);
	const area = (inner.right - inner.left) * (inner.bottom - inner.top);
	if (width <= 0 || height <= 0 || area <= 0) return 0;
	return (width * height) / area;
}

/**
 * Area where text stays clear of the platforms' own interface. On a vertical
 * canvas the top and bottom bands are taken by the profile row, the caption
 * and the buttons; other shapes only need a margin.
 */
export function safeZone({
	canvasWidth,
	canvasHeight,
}: {
	canvasWidth: number;
	canvasHeight: number;
}): Box {
	const vertical = canvasHeight > canvasWidth * 1.3;
	return vertical
		? {
				left: canvasWidth * 0.05,
				right: canvasWidth * 0.95,
				top: canvasHeight * 0.11,
				bottom: canvasHeight * 0.8,
			}
		: {
				left: canvasWidth * 0.04,
				right: canvasWidth * 0.96,
				top: canvasHeight * 0.05,
				bottom: canvasHeight * 0.95,
			};
}

/** Which sides of `zone` the box crosses; empty when it is inside. */
export function sidesOutside({ box, zone }: { box: Box; zone: Box }): string[] {
	const sides: string[] = [];
	if (box.left < zone.left - 1) sides.push("left");
	if (box.right > zone.right + 1) sides.push("right");
	if (box.top < zone.top - 1) sides.push("top");
	if (box.bottom > zone.bottom + 1) sides.push("bottom");
	return sides;
}

/** Pairs of events closer than `minGapSeconds`: sounds stacked into noise. */
export function findCrowded({
	seconds,
	minGapSeconds,
}: {
	seconds: number[];
	minGapSeconds: number;
}): Array<[number, number]> {
	const sorted = seconds.slice().sort((a, b) => a - b);
	const crowded: Array<[number, number]> = [];
	for (let index = 1; index < sorted.length; index++) {
		if (sorted[index] - sorted[index - 1] < minGapSeconds) {
			crowded.push([round2(sorted[index - 1]), round2(sorted[index])]);
		}
	}
	return crowded;
}

/** Pairs of intervals that overlap in time, e.g. two scenes on screen at once. */
export function findOverlaps<TItem extends Interval>({
	items,
}: {
	items: TItem[];
}): Array<[TItem, TItem]> {
	const sorted = items.slice().sort((a, b) => a.startSeconds - b.startSeconds);
	const overlaps: Array<[TItem, TItem]> = [];
	for (let index = 0; index < sorted.length; index++) {
		for (let other = index + 1; other < sorted.length; other++) {
			if (sorted[other].startSeconds >= sorted[index].endSeconds - 0.01) break;
			overlaps.push([sorted[index], sorted[other]]);
		}
	}
	return overlaps;
}
