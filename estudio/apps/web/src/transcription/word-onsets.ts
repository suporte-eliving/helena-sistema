/**
 * Moves each transcribed word's start onto the sound that actually begins it.
 *
 * Speech recognisers place word starts by attention, not by listening for the
 * onset: a start is often 0.1–0.3 s early, sitting in the silence before the
 * word or in the tail of the previous one. Anything timed to a word (a caption
 * highlight, a lettering reveal, a cut, a sound) then lands visibly early.
 * The audio itself says where the word begins, so the timings are corrected
 * against its energy. Pure functions; nothing here is uploaded or stored.
 */

export interface TimedWord {
	text: string;
	start: number;
	end: number;
}

export type OnsetSource = "pause" | "valley" | "transcript";

export interface WordOnsetSummary {
	words: number;
	/** Starts moved to the end of a silence: accurate to about a frame. */
	fromPause: number;
	/** Starts moved to an energy dip inside continuous speech: approximate. */
	fromValley: number;
	/** Starts left as transcribed: the audio gave no usable mark. */
	unchanged: number;
	maxShiftSeconds: number;
	meanShiftSeconds: number;
}

const HOP_SECONDS = 0.01;
/** A recogniser start is trusted to be at most this early. */
const MAX_FORWARD_SECONDS = 0.35;
const VALLEY_BACK_SECONDS = 0.04;
const VALLEY_FORWARD_SECONDS = 0.25;
/** A dip must be this far below the speech on both sides to count as a boundary. */
const VALLEY_PROMINENCE_DB = 10;
const VALLEY_SIDE_SECONDS = 0.08;
/** Share of a word's slot (up to the next word) searched for its boundary dip. */
const VALLEY_SLOT_SHARE = 0.6;
const MIN_WORD_SECONDS = 0.04;
const SILENCE_FLOOR_DB = -100;
/**
 * Silence is never judged closer to the voice than this. A take already cut
 * tight has little silence left, so its "floor" is soft speech; without the cap
 * the threshold would climb with every cut and call that speech a pause.
 */
const SILENCE_BELOW_SPEECH_DB = 18;

/** RMS level in dB for every 10 ms of audio. */
export function buildEnergyEnvelope({
	samples,
	sampleRate,
}: {
	samples: Float32Array;
	sampleRate: number;
}): Float32Array {
	const hop = Math.max(1, Math.round(sampleRate * HOP_SECONDS));
	const frames = Math.floor(samples.length / hop);
	const envelope = new Float32Array(frames);
	for (let frame = 0; frame < frames; frame++) {
		let sum = 0;
		const offset = frame * hop;
		for (let index = 0; index < hop; index++) {
			const sample = samples[offset + index];
			sum += sample * sample;
		}
		const rms = Math.sqrt(sum / hop);
		envelope[frame] =
			rms > 0 ? Math.max(SILENCE_FLOOR_DB, 20 * Math.log10(rms)) : SILENCE_FLOOR_DB;
	}
	return envelope;
}

function percentile({
	values,
	fraction,
}: {
	values: Float32Array;
	fraction: number;
}): number {
	if (values.length === 0) return SILENCE_FLOOR_DB;
	const sorted = Float32Array.from(values).sort();
	return sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * fraction))];
}

/**
 * Level below which a frame counts as silence: a third of the way from this
 * recording's own noise floor up to its speech level, so a quiet room and a
 * noisy one are both judged by their own contrast. It stays at least 6 dB
 * above the floor and, room allowing, at least 18 dB below the voice.
 */
export function silenceThreshold({
	envelope,
}: {
	envelope: Float32Array;
}): number {
	const floor = percentile({ values: envelope, fraction: 0.1 });
	// The quietest few frames: still silence in a take with hardly any left.
	const deepFloor = percentile({ values: envelope, fraction: 0.02 });
	const speech = percentile({ values: envelope, fraction: 0.9 });
	return Math.max(
		deepFloor + 6,
		Math.min(floor + (speech - floor) * 0.33, speech - SILENCE_BELOW_SPEECH_DB),
	);
}

function findOnset({
	envelope,
	threshold,
	start,
	limit,
	valleyLimit,
}: {
	envelope: Float32Array;
	threshold: number;
	start: number;
	/** How far a start sitting in silence may move. */
	limit: number;
	/** How far a start inside speech may move: short of the next word. */
	valleyLimit: number;
}): { time: number; source: OnsetSource } {
	const frameAt = (seconds: number) =>
		Math.min(envelope.length - 1, Math.max(0, Math.round(seconds / HOP_SECONDS)));
	const startFrame = frameAt(start);
	const lastFrame = frameAt(Math.min(limit, start + MAX_FORWARD_SECONDS));

	// The transcribed start sits in silence: the word begins where sound does.
	if (envelope[startFrame] < threshold) {
		for (let frame = startFrame; frame <= lastFrame; frame++) {
			if (envelope[frame] >= threshold) {
				return { time: frame * HOP_SECONDS, source: "pause" };
			}
		}
		return { time: start, source: "transcript" };
	}

	// The start sits inside continuous speech: look for the dip between this
	// word and the previous one, nearest to the transcribed start.
	const side = Math.round(VALLEY_SIDE_SECONDS / HOP_SECONDS);
	const from = frameAt(start - VALLEY_BACK_SECONDS);
	const to = frameAt(Math.min(valleyLimit, start + VALLEY_FORWARD_SECONDS));
	let best = -1;
	let bestDistance = Number.POSITIVE_INFINITY;
	for (let frame = Math.max(1, from); frame < Math.min(envelope.length - 1, to); frame++) {
		const level = envelope[frame];
		if (level > envelope[frame - 1] || level > envelope[frame + 1]) continue;
		let before = SILENCE_FLOOR_DB;
		let after = SILENCE_FLOOR_DB;
		for (let offset = 1; offset <= side; offset++) {
			before = Math.max(before, envelope[frame - offset] ?? SILENCE_FLOOR_DB);
			after = Math.max(after, envelope[frame + offset] ?? SILENCE_FLOOR_DB);
		}
		if (
			before - level < VALLEY_PROMINENCE_DB ||
			after - level < VALLEY_PROMINENCE_DB
		) {
			continue;
		}
		const distance = Math.abs(frame - startFrame);
		if (distance < bestDistance) {
			best = frame;
			bestDistance = distance;
		}
	}
	if (best >= 0) return { time: best * HOP_SECONDS, source: "valley" };
	return { time: start, source: "transcript" };
}

/**
 * Words with their starts corrected against the audio. Order is preserved, a
 * start never moves earlier than the one before it, and no word is left with
 * zero length. Ends are only touched to keep a word after its own start.
 */
export function refineWordOnsets<TWord extends TimedWord>({
	words,
	samples,
	sampleRate,
}: {
	words: TWord[];
	samples: Float32Array;
	sampleRate: number;
}): { words: TWord[]; summary: WordOnsetSummary } {
	const summary: WordOnsetSummary = {
		words: words.length,
		fromPause: 0,
		fromValley: 0,
		unchanged: 0,
		maxShiftSeconds: 0,
		meanShiftSeconds: 0,
	};
	const envelope = buildEnergyEnvelope({ samples, sampleRate });
	if (words.length === 0 || envelope.length === 0) {
		return { words, summary: { ...summary, unchanged: words.length } };
	}

	const threshold = silenceThreshold({ envelope });
	let previousStart = Number.NEGATIVE_INFINITY;
	let totalShift = 0;
	const refined = words.map((word, index) => {
		const next = words[index + 1];
		// Never search into the following word's own territory.
		const limit = next
			? Math.max(word.start, Math.min(word.end, next.start) + 0.12)
			: word.end + 0.12;
		// A dip is ambiguous: it may be this word's boundary or the next one's.
		// Only dips in the first part of the word's own slot are considered.
		const slot = (next ? next.start : word.end) - word.start;
		const valleyLimit = word.start + Math.max(0.06, slot * VALLEY_SLOT_SHARE);
		const onset = findOnset({
			envelope,
			threshold,
			start: word.start,
			limit,
			valleyLimit,
		});
		const start = Math.max(onset.time, previousStart + MIN_WORD_SECONDS, 0);
		const source = start === word.start ? "transcript" : onset.source;
		previousStart = start;

		if (source === "pause") summary.fromPause++;
		else if (source === "valley") summary.fromValley++;
		else summary.unchanged++;
		const shift = Math.abs(start - word.start);
		totalShift += shift;
		summary.maxShiftSeconds = Math.max(summary.maxShiftSeconds, shift);

		const rounded = Math.round(start * 1000) / 1000;
		return {
			...word,
			start: rounded,
			end: Math.max(word.end, rounded + MIN_WORD_SECONDS),
		};
	});
	summary.meanShiftSeconds = Math.round((totalShift / words.length) * 1000) / 1000;
	summary.maxShiftSeconds = Math.round(summary.maxShiftSeconds * 1000) / 1000;
	return { words: refined, summary };
}
