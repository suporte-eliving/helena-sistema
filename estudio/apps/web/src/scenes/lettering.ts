import type { MeasureText } from "./engine";

/**
 * Text layout for lettering: the few words that change how a sentence is read,
 * written large and revealed as they are spoken. Pure functions; the scene in
 * `definitions/lettering.ts` only draws what these decide.
 */

export const MAX_LETTERING_WORDS = 8;

export interface LetteringWord {
	text: string;
	/** Written between asterisks in the source text: `Uma vez *só*`. */
	emphasis: boolean;
}

/** `Gravei *uma vez só*` → three words, the last three emphasised. */
export function parseLettering({
	text,
	max = MAX_LETTERING_WORDS,
}: {
	text: unknown;
	max?: number;
}): LetteringWord[] {
	const words: LetteringWord[] = [];
	let emphasis = false;
	// Asterisks toggle emphasis wherever they fall, including mid-token.
	for (const token of String(text ?? "").split(/\s+/)) {
		let current = "";
		let emphasised = emphasis;
		for (const character of token) {
			if (character === "*") {
				emphasis = !emphasis;
				// A word is emphasised if any of its letters is.
				emphasised = emphasised || emphasis;
				continue;
			}
			current += character;
		}
		if (current) words.push({ text: current, emphasis: emphasised });
	}
	return words.slice(0, max);
}

/** User-perceived characters: `NÃO` is three, never four with a loose tilde. */
export function splitGraphemes({ text }: { text: string }): string[] {
	const normalized = text.normalize("NFC");
	if (typeof Intl !== "undefined" && "Segmenter" in Intl) {
		return Array.from(
			new Intl.Segmenter("pt", { granularity: "grapheme" }).segment(normalized),
			(part) => part.segment,
		);
	}
	return Array.from(normalized);
}

export interface PlacedWord {
	/** Index into the parsed words. */
	index: number;
	text: string;
	emphasis: boolean;
	/** Left edge relative to the block's left edge. */
	x: number;
	width: number;
}

export interface LetteringLayout {
	fontSize: number;
	lineHeight: number;
	/** Widest line; lines are centred inside it. */
	width: number;
	height: number;
	lines: PlacedWord[][];
}

function breakLines({
	words,
	fontSize,
	maxWidth,
	measure,
}: {
	words: LetteringWord[];
	fontSize: number;
	maxWidth: number;
	measure: MeasureText;
}): PlacedWord[][] {
	const space = measure({ text: " ", fontSize });
	const lines: PlacedWord[][] = [[]];
	let cursor = 0;
	words.forEach((word, index) => {
		const width = measure({ text: word.text, fontSize });
		const line = lines[lines.length - 1];
		if (line.length > 0 && cursor + width > maxWidth) {
			lines.push([{ index, ...word, x: 0, width }]);
			cursor = width + space;
			return;
		}
		line.push({ index, ...word, x: cursor, width });
		cursor += width + space;
	});
	return lines;
}

/**
 * The largest size at which the words fit `maxWidth` in at most `maxLines`
 * (and `maxHeight`, when the block must stay clear of something).
 * The text is wrapped, then shrunk; it is never squeezed sideways. Every word
 * gets its final position here, so nothing re-centres while letters appear.
 */
export function layoutLettering({
	words,
	maxWidth,
	maxLines,
	maxFontSize,
	minFontSize,
	maxHeight = Number.POSITIVE_INFINITY,
	lineHeightRatio = 1.08,
	measure,
}: {
	words: LetteringWord[];
	maxWidth: number;
	maxLines: number;
	maxFontSize: number;
	minFontSize: number;
	/** Room the block has, e.g. between the safe zone and the speaker's head. */
	maxHeight?: number;
	lineHeightRatio?: number;
	measure: MeasureText;
}): LetteringLayout {
	let fontSize = Math.round(maxFontSize);
	let lines = breakLines({ words, fontSize, maxWidth, measure });
	const fits = () =>
		lines.length <= maxLines &&
		lines.length * fontSize * lineHeightRatio <= maxHeight &&
		lines.every((line) => {
			const last = line[line.length - 1];
			return !last || last.x + last.width <= maxWidth;
		});
	while (!fits() && fontSize > minFontSize) {
		fontSize = Math.max(minFontSize, Math.floor(fontSize * 0.94));
		lines = breakLines({ words, fontSize, maxWidth, measure });
	}

	const widths = lines.map((line) => {
		const last = line[line.length - 1];
		return last ? last.x + last.width : 0;
	});
	const width = Math.max(0, ...widths);
	const centred = lines.map((line, lineIndex) =>
		line.map((word) => ({
			...word,
			x: word.x + (width - widths[lineIndex]) / 2,
		})),
	);
	const lineHeight = fontSize * lineHeightRatio;
	return {
		fontSize,
		lineHeight,
		width,
		height: lineHeight * lines.length,
		lines: centred,
	};
}
