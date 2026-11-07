/**
 * Pure helpers for programmed scenes. A scene is a function of
 * `(params, time)`: nothing here reads a clock, a random source or the
 * previous frame, so seeking, preview and export all draw the same pixels.
 */

export const MAX_SCENE_ITEMS = 6;
export const MAX_SCENE_BEATS = 12;

export function clamp01(value: number): number {
	return value < 0 ? 0 : value > 1 ? 1 : value;
}

export function lerp({
	from,
	to,
	amount,
}: {
	from: number;
	to: number;
	amount: number;
}): number {
	return from + (to - from) * amount;
}

/** 0 before `start`, 1 after `start + duration`, linear in between. */
export function progress({
	time,
	start,
	duration,
}: {
	time: number;
	start: number;
	duration: number;
}): number {
	if (duration <= 0) return time >= start ? 1 : 0;
	return clamp01((time - start) / duration);
}

export function easeOutCubic(amount: number): number {
	const inverse = 1 - clamp01(amount);
	return 1 - inverse * inverse * inverse;
}

export function easeInOutCubic(amount: number): number {
	const value = clamp01(amount);
	return value < 0.5
		? 4 * value * value * value
		: 1 - Math.pow(-2 * value + 2, 3) / 2;
}

/** Overshoots a little past 1 before settling: the "pop" of an entrance. */
export function easeOutBack({
	amount,
	overshoot = 1.4,
}: {
	amount: number;
	overshoot?: number;
}): number {
	const value = clamp01(amount) - 1;
	return 1 + (overshoot + 1) * value * value * value + overshoot * value * value;
}

/**
 * Opacity of the whole scene: fades in at the start and out before the end, so
 * a scene never pops over the footage or lingers into the next shot.
 */
export function sceneEnvelope({
	time,
	duration,
	fadeIn = 0.3,
	fadeOut = 0.25,
}: {
	time: number;
	duration: number;
	fadeIn?: number;
	fadeOut?: number;
}): number {
	const enter = easeOutCubic(progress({ time, start: 0, duration: fadeIn }));
	if (duration <= 0) return enter;
	const leave =
		1 -
		easeInOutCubic(
			progress({ time, start: duration - fadeOut, duration: fadeOut }),
		);
	return Math.min(enter, leave);
}

/** "A | B | C" or one item per line. Empty entries are dropped. */
export function parseItems({
	text,
	max = MAX_SCENE_ITEMS,
}: {
	text: unknown;
	max?: number;
}): string[] {
	return String(text ?? "")
		.split(/\||\r?\n/)
		.map((item) => item.trim())
		.filter(Boolean)
		.slice(0, max);
}

/** "0.8, 2.4, 4" → seconds relative to the scene start, ascending. */
export function parseBeats({
	text,
	max = MAX_SCENE_BEATS,
}: {
	text: unknown;
	max?: number;
}): number[] {
	return String(text ?? "")
		.split(/[,;\s]+/)
		// Number("") is 0: an empty field must not become a beat at 0 s.
		.filter((token) => token.length > 0)
		.map(Number)
		.filter((value) => Number.isFinite(value) && value >= 0)
		.sort((a, b) => a - b)
		.slice(0, max);
}

export function formatBeats({ beats }: { beats: number[] }): string {
	return beats
		.filter((value) => Number.isFinite(value) && value >= 0)
		.slice()
		.sort((a, b) => a - b)
		.map((value) => String(Math.round(value * 1000) / 1000))
		.join(", ");
}

/**
 * One beat per item. Beats that were not supplied are spread evenly over the
 * time left, so a scene with no timing still plays in order.
 */
export function resolveItemBeats({
	count,
	beats,
	duration,
	firstAt = 0.6,
	tail = 0.9,
}: {
	count: number;
	beats: number[];
	duration: number;
	firstAt?: number;
	tail?: number;
}): number[] {
	const resolved = beats.slice(0, count);
	const missing = count - resolved.length;
	if (missing <= 0) return resolved;

	const lastUsable = Math.max(firstAt, duration - tail);
	if (resolved.length === 0) {
		const step =
			count > 1 ? Math.max(0.25, (lastUsable - firstAt) / (count - 1)) : 0;
		for (let index = 0; index < count; index++) {
			resolved.push(firstAt + step * index);
		}
		return resolved;
	}

	const start = resolved[resolved.length - 1];
	const step = Math.max(0.25, (lastUsable - start) / missing);
	for (let index = 1; index <= missing; index++) {
		resolved.push(start + step * index);
	}
	return resolved;
}

/** How many beats have started at `time`, e.g. the active item index + 1. */
export function beatsStarted({
	beats,
	time,
}: {
	beats: number[];
	time: number;
}): number {
	let started = 0;
	for (const beat of beats) {
		if (time >= beat) started++;
	}
	return started;
}

export type Rgb = { r: number; g: number; b: number };

export function parseHexColor({
	color,
	fallback = { r: 255, g: 255, b: 255 },
}: {
	color: unknown;
	fallback?: Rgb;
}): Rgb {
	const match = /^#?([\da-f]{3}|[\da-f]{6})([\da-f]{2})?$/i.exec(
		String(color ?? "").trim(),
	);
	if (!match) return fallback;
	const hex =
		match[1].length === 3
			? match[1]
					.split("")
					.map((digit) => digit + digit)
					.join("")
			: match[1];
	return {
		r: Number.parseInt(hex.slice(0, 2), 16),
		g: Number.parseInt(hex.slice(2, 4), 16),
		b: Number.parseInt(hex.slice(4, 6), 16),
	};
}

export function formatHexColor({ r, g, b }: Rgb): string {
	return `#${[r, g, b]
		.map((channel) =>
			Math.round(Math.max(0, Math.min(255, channel)))
				.toString(16)
				.padStart(2, "0"),
		)
		.join("")}`;
}

export function mixColors({
	from,
	to,
	amount,
}: {
	from: string;
	to: string;
	amount: number;
}): string {
	const a = parseHexColor({ color: from });
	const b = parseHexColor({ color: to });
	const k = clamp01(amount);
	return formatHexColor({
		r: lerp({ from: a.r, to: b.r, amount: k }),
		g: lerp({ from: a.g, to: b.g, amount: k }),
		b: lerp({ from: a.b, to: b.b, amount: k }),
	});
}

/** WCAG relative luminance, 0 (black) to 1 (white). */
export function relativeLuminance({ color }: { color: string }): number {
	const { r, g, b } = parseHexColor({ color });
	const channel = (value: number) => {
		const normalized = value / 255;
		return normalized <= 0.03928
			? normalized / 12.92
			: Math.pow((normalized + 0.055) / 1.055, 2.4);
	};
	return 0.2126 * channel(r) + 0.7152 * channel(g) + 0.0722 * channel(b);
}

/** Dark ink on light surfaces, light ink on dark ones. */
export function readableInk({
	background,
	dark = "#11170f",
	light = "#ffffff",
}: {
	background: string;
	dark?: string;
	light?: string;
}): string {
	return relativeLuminance({ color: background }) > 0.42 ? dark : light;
}

export type MeasureText = (input: { text: string; fontSize: number }) => number;

/** Largest font size in [min, max] at which `text` fits `maxWidth` on one line. */
export function fitFontSize({
	text,
	maxWidth,
	max,
	min,
	measure,
}: {
	text: string;
	maxWidth: number;
	max: number;
	min: number;
	measure: MeasureText;
}): number {
	const widthAtMax = measure({ text, fontSize: max });
	if (widthAtMax <= maxWidth || widthAtMax <= 0) return max;
	// Canvas text width scales linearly with font size.
	return Math.max(min, Math.floor((max * maxWidth) / widthAtMax));
}

/** Greedy word wrap. The last line is ellipsised when the text does not fit. */
export function wrapText({
	text,
	maxWidth,
	maxLines,
	fontSize,
	measure,
}: {
	text: string;
	maxWidth: number;
	maxLines: number;
	fontSize: number;
	measure: MeasureText;
}): string[] {
	const words = text.split(/\s+/).filter(Boolean);
	const lines: string[] = [];
	let current = "";
	for (const word of words) {
		const candidate = current ? `${current} ${word}` : word;
		if (!current || measure({ text: candidate, fontSize }) <= maxWidth) {
			current = candidate;
			continue;
		}
		lines.push(current);
		current = word;
	}
	if (current) lines.push(current);
	if (lines.length <= maxLines) return lines;

	const kept = lines.slice(0, maxLines);
	let last = kept[maxLines - 1];
	while (last.length > 1 && measure({ text: `${last}…`, fontSize }) > maxWidth) {
		last = last.slice(0, -1).trimEnd();
	}
	kept[maxLines - 1] = `${last}…`;
	return kept;
}
