/**
 * Finds what a tight edit removes from a spoken take, by listening to it:
 *
 * - pauses: every silence of 0.25 s or more, cut down to a short gap. It uses
 *   the same envelope and threshold as `verify_timeline`, so what this cuts is
 *   exactly what that check would report;
 * - hesitation sounds ("ééé", "ããã"): a voiced sound held still for a third of
 *   a second or more. Speech keeps moving; a filler vowel does not.
 *
 * Pure functions over samples already decoded in the editor. Heuristics on
 * energy and spectrum, not speech recognition: fillers are returned as
 * "possible" and are only cut when asked for.
 */

import {
	buildEnergyEnvelope,
	silenceThreshold,
	type TimedWord,
} from "./word-onsets";

export interface TightenCandidate {
	startSeconds: number;
	endSeconds: number;
	kind: "pause" | "possible_filler";
}

interface Span {
	startSeconds: number;
	endSeconds: number;
}

const HOP_SECONDS = 0.01;
export const DEFAULT_MIN_PAUSE_SECONDS = 0.25;
/** Silence left where a pause was: enough to breathe, short of a gap. */
export const DEFAULT_KEEP_SECONDS = 0.12;
const MIN_CUT_SECONDS = 0.05;

const FFT_SIZE = 512;
const BAND_COUNT = 24;
const BAND_LOW_HZ = 100;
const BAND_HIGH_HZ = 5000;
/** Frames this far apart are compared: about one pitch-stable vowel slice. */
const FLUX_LAG_FRAMES = 3;
/** A frame is "held" when its spectrum moved this little against typical speech. */
const STEADY_SHARE_OF_MEDIAN = 0.72;
/** Moving frames tolerated inside a held sound (a pitch wobble). */
const STEADY_GAP_FRAMES = 2;
export const MIN_FILLER_SECONDS = 0.3;
/** A filler is voiced: within this many dB of the take's speech level. */
const VOICED_BELOW_SPEECH_DB = 18;
/** Share of a held sound that must fall outside transcribed words. */
const FILLER_OUTSIDE_WORDS_SHARE = 0.6;
/** How close a pause cut must be for a filler cut to join it. */
const JOIN_SECONDS = 0.09;

const round3 = (value: number) => Math.round(value * 1000) / 1000;

/**
 * Cuts for every silence of `minSeconds` or more, leaving `keepSeconds` of it:
 * half against the speech on each side, none against the edge of the take.
 */
export function findPauseCuts({
	envelope,
	threshold,
	minSeconds = DEFAULT_MIN_PAUSE_SECONDS,
	keepSeconds = DEFAULT_KEEP_SECONDS,
}: {
	envelope: Float32Array;
	threshold: number;
	minSeconds?: number;
	keepSeconds?: number;
}): Span[] {
	const cuts: Span[] = [];
	const minFrames = Math.round(minSeconds / HOP_SECONDS);
	const pad = keepSeconds / 2;
	let runStart = -1;
	for (let frame = 0; frame <= envelope.length; frame++) {
		const quiet = frame < envelope.length && envelope[frame] < threshold;
		if (quiet && runStart < 0) runStart = frame;
		if (quiet || runStart < 0) continue;
		if (frame - runStart >= minFrames) {
			const atStart = runStart === 0;
			const atEnd = frame === envelope.length;
			const startSeconds = runStart * HOP_SECONDS + (atStart ? 0 : pad);
			const endSeconds = frame * HOP_SECONDS - (atEnd ? 0 : pad);
			if (endSeconds - startSeconds >= MIN_CUT_SECONDS) {
				cuts.push({
					startSeconds: round3(startSeconds),
					endSeconds: round3(endSeconds),
				});
			}
		}
		runStart = -1;
	}
	return cuts;
}

/** In-place radix-2 FFT of a real frame; returns the magnitude of each bin. */
function magnitudes({
	frame,
	window,
}: {
	frame: Float32Array;
	window: Float32Array;
}): Float64Array {
	const size = FFT_SIZE;
	const real = new Float64Array(size);
	const imaginary = new Float64Array(size);
	for (let index = 0; index < size; index++) {
		real[index] = (frame[index] ?? 0) * window[index];
	}
	for (let index = 1, swap = 0; index < size; index++) {
		let bit = size >> 1;
		for (; swap & bit; bit >>= 1) swap ^= bit;
		swap ^= bit;
		if (index < swap) {
			const held = real[index];
			real[index] = real[swap];
			real[swap] = held;
		}
	}
	for (let length = 2; length <= size; length <<= 1) {
		const angle = (-2 * Math.PI) / length;
		for (let offset = 0; offset < size; offset += length) {
			for (let step = 0; step < length / 2; step++) {
				const cos = Math.cos(angle * step);
				const sin = Math.sin(angle * step);
				const low = offset + step;
				const high = low + length / 2;
				const realPart = real[high] * cos - imaginary[high] * sin;
				const imaginaryPart = real[high] * sin + imaginary[high] * cos;
				real[high] = real[low] - realPart;
				imaginary[high] = imaginary[low] - imaginaryPart;
				real[low] += realPart;
				imaginary[low] += imaginaryPart;
			}
		}
	}
	const result = new Float64Array(size / 2);
	for (let index = 0; index < size / 2; index++) {
		result[index] = Math.hypot(real[index], imaginary[index]);
	}
	return result;
}

/**
 * How much the shape of the spectrum moved, per 10 ms frame, against the frame
 * 30 ms earlier. Loudness is taken out: only the shape counts, so a vowel
 * fading out still reads as held.
 */
export function spectralMovement({
	samples,
	sampleRate,
}: {
	samples: Float32Array;
	sampleRate: number;
}): Float32Array {
	const hop = Math.max(1, Math.round(sampleRate * HOP_SECONDS));
	const frames = Math.floor(samples.length / hop);
	const window = Float32Array.from(
		{ length: FFT_SIZE },
		(_, index) => 0.5 - 0.5 * Math.cos((2 * Math.PI * index) / (FFT_SIZE - 1)),
	);
	const edges = Array.from({ length: BAND_COUNT + 1 }, (_, index) =>
		Math.round(
			(BAND_LOW_HZ * (BAND_HIGH_HZ / BAND_LOW_HZ) ** (index / BAND_COUNT) * FFT_SIZE) /
				sampleRate,
		),
	);
	const shapes: Float64Array[] = [];
	for (let frame = 0; frame < frames; frame++) {
		const spectrum = magnitudes({
			frame: samples.subarray(frame * hop, frame * hop + FFT_SIZE),
			window,
		});
		const shape = new Float64Array(BAND_COUNT);
		let mean = 0;
		for (let band = 0; band < BAND_COUNT; band++) {
			const from = Math.min(spectrum.length - 1, edges[band]);
			const to = Math.min(spectrum.length, Math.max(from + 1, edges[band + 1]));
			let power = 0;
			for (let bin = from; bin < to; bin++) power += spectrum[bin] * spectrum[bin];
			shape[band] = Math.log(power / (to - from) + 1e-9);
			mean += shape[band];
		}
		mean /= BAND_COUNT;
		for (let band = 0; band < BAND_COUNT; band++) shape[band] -= mean;
		shapes.push(shape);
	}
	const movement = new Float32Array(frames);
	for (let frame = 0; frame < frames; frame++) {
		const previous = shapes[Math.max(0, frame - FLUX_LAG_FRAMES)];
		let sum = 0;
		for (let band = 0; band < BAND_COUNT; band++) {
			const difference = shapes[frame][band] - previous[band];
			sum += difference * difference;
		}
		movement[frame] = Math.sqrt(sum / BAND_COUNT);
	}
	return movement;
}

function percentile({
	values,
	fraction,
}: {
	values: number[];
	fraction: number;
}): number {
	if (values.length === 0) return 0;
	const sorted = [...values].sort((left, right) => left - right);
	return sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * fraction))];
}

/** Voiced sounds held still for `minSeconds` or more. */
export function findHeldSounds({
	envelope,
	movement,
	minSeconds = MIN_FILLER_SECONDS,
}: {
	envelope: Float32Array;
	movement: Float32Array;
	minSeconds?: number;
}): Span[] {
	const frames = Math.min(envelope.length, movement.length);
	const speechLevel = percentile({
		values: Array.from(envelope),
		fraction: 0.9,
	});
	const voiced = (frame: number) =>
		envelope[frame] > speechLevel - VOICED_BELOW_SPEECH_DB;
	const voicedMovement: number[] = [];
	for (let frame = FLUX_LAG_FRAMES; frame < frames; frame++) {
		if (voiced(frame)) voicedMovement.push(movement[frame]);
	}
	const steadyBelow =
		percentile({ values: voicedMovement, fraction: 0.5 }) * STEADY_SHARE_OF_MEDIAN;
	if (steadyBelow <= 0) return [];

	const held: Span[] = [];
	const minFrames = Math.round(minSeconds / HOP_SECONDS);
	let runStart = -1;
	let lastSteady = -1;
	const close = () => {
		if (runStart >= 0 && lastSteady + 1 - runStart >= minFrames) {
			held.push({
				// The comparison looks 30 ms back: the sound was already held then.
				startSeconds: round3(Math.max(0, runStart - FLUX_LAG_FRAMES) * HOP_SECONDS),
				endSeconds: round3((lastSteady + 1) * HOP_SECONDS),
			});
		}
		runStart = -1;
	};
	for (let frame = FLUX_LAG_FRAMES; frame < frames; frame++) {
		const steady = voiced(frame) && movement[frame] < steadyBelow;
		if (steady) {
			if (runStart < 0) runStart = frame;
			lastSteady = frame;
		} else if (runStart >= 0 && (!voiced(frame) || frame - lastSteady > STEADY_GAP_FRAMES)) {
			close();
		}
	}
	close();
	return held;
}

const FILLER_WORD =
	/^(?:[eé]{2,}h*|[eé]+h+|[aã]{2,}h*n*|[aã]+h+n*|ã+|h+u+m+|h+m+|m{2,})$/;

/**
 * "ééé", "eh", "ã", "ahn", "hum", "hmm". A single "é", "e", "a" or "um" is a
 * real word and is never a filler by name.
 */
export function isFillerWord(text: string): boolean {
	const bare = text
		.toLocaleLowerCase("pt-BR")
		.replace(/[^\p{L}]/gu, "");
	return bare.length > 0 && FILLER_WORD.test(bare);
}

/**
 * Held sounds that the transcript does not account for as a real word: mostly
 * outside every word, or inside words that are themselves fillers. Without a
 * transcript every held sound is a candidate.
 */
export function selectFillers<TWord extends TimedWord>({
	held,
	words,
}: {
	held: Span[];
	words?: TWord[];
}): Span[] {
	if (!words) return held;
	const real = words.filter((word) => !isFillerWord(word.text));
	return held.filter((span) => {
		let covered = 0;
		for (const word of real) {
			covered += Math.max(
				0,
				Math.min(span.endSeconds, word.end) - Math.max(span.startSeconds, word.start),
			);
		}
		const length = span.endSeconds - span.startSeconds;
		return length > 0 && 1 - covered / length >= FILLER_OUTSIDE_WORDS_SHARE;
	});
}

/**
 * Keeps only the parts of `spans` that lie inside `inside` (flat start/end
 * pairs) and outside every span of `outside`. Pieces too short to cut are
 * dropped.
 */
export function clipSpans<TSpan extends Span>({
	spans,
	inside,
	outside,
}: {
	spans: TSpan[];
	inside?: number[];
	outside: Span[];
}): TSpan[] {
	const result: TSpan[] = [];
	for (const span of spans) {
		let pieces: Span[] = [];
		if (inside) {
			for (let index = 0; index + 1 < inside.length; index += 2) {
				const startSeconds = Math.max(span.startSeconds, inside[index]);
				const endSeconds = Math.min(span.endSeconds, inside[index + 1]);
				if (endSeconds > startSeconds) pieces.push({ startSeconds, endSeconds });
			}
		} else {
			pieces = [{ startSeconds: span.startSeconds, endSeconds: span.endSeconds }];
		}
		for (const blocked of outside) {
			pieces = pieces.flatMap((piece) => {
				if (blocked.endSeconds <= piece.startSeconds || blocked.startSeconds >= piece.endSeconds) {
					return [piece];
				}
				return [
					{ startSeconds: piece.startSeconds, endSeconds: blocked.startSeconds },
					{ startSeconds: blocked.endSeconds, endSeconds: piece.endSeconds },
				];
			});
		}
		for (const piece of pieces) {
			if (piece.endSeconds - piece.startSeconds >= MIN_CUT_SECONDS) {
				result.push({
					...span,
					startSeconds: round3(piece.startSeconds),
					endSeconds: round3(piece.endSeconds),
				});
			}
		}
	}
	return result.sort((left, right) => left.startSeconds - right.startSeconds);
}

/**
 * Everything a tight edit removes, in time order and without overlaps. A filler
 * cut reaches back and forward to the pause cuts beside it, so that removing
 * both leaves one short gap instead of two.
 */
export function findTightenCandidates<TWord extends TimedWord>({
	samples,
	sampleRate,
	words,
	fillers,
	minPauseSeconds = DEFAULT_MIN_PAUSE_SECONDS,
	keepSeconds = DEFAULT_KEEP_SECONDS,
}: {
	samples: Float32Array;
	sampleRate: number;
	words?: TWord[];
	fillers: boolean;
	minPauseSeconds?: number;
	keepSeconds?: number;
}): TightenCandidate[] {
	const envelope = buildEnergyEnvelope({ samples, sampleRate });
	const threshold = silenceThreshold({ envelope });
	const pauses = findPauseCuts({
		envelope,
		threshold,
		minSeconds: minPauseSeconds,
		keepSeconds,
	});
	const candidates: TightenCandidate[] = pauses.map((pause) => ({
		...pause,
		kind: "pause",
	}));
	if (!fillers) return candidates;

	const held = selectFillers({
		held: findHeldSounds({
			envelope,
			movement: spectralMovement({ samples, sampleRate }),
		}),
		words,
	});
	for (const span of held) {
		let { startSeconds, endSeconds } = span;
		for (const pause of pauses) {
			if (pause.endSeconds <= startSeconds + 1e-6 && startSeconds - pause.endSeconds <= JOIN_SECONDS) {
				startSeconds = pause.endSeconds;
			}
			if (pause.startSeconds >= endSeconds - 1e-6 && pause.startSeconds - endSeconds <= JOIN_SECONDS) {
				endSeconds = pause.startSeconds;
			}
			// A held sound never swallows a pause cut: it stops at its edge.
			if (pause.startSeconds < endSeconds && pause.endSeconds > startSeconds) {
				if (pause.startSeconds <= startSeconds) startSeconds = pause.endSeconds;
				else endSeconds = pause.startSeconds;
			}
		}
		if (endSeconds - startSeconds >= MIN_CUT_SECONDS) {
			candidates.push({
				startSeconds: round3(startSeconds),
				endSeconds: round3(endSeconds),
				kind: "possible_filler",
			});
		}
	}
	return candidates.sort((left, right) => left.startSeconds - right.startSeconds);
}
