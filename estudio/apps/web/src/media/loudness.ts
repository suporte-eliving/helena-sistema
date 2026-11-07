import { limitPeaks } from "@/media/limiter";

/**
 * Programme loudness (ITU-R BS.1770-4, as used by EBU R128 and by every
 * platform that normalises playback) and a static-gain master to a target.
 *
 * The gain is one number for the whole export: the balance between voice,
 * music and effects that was mixed on the timeline is kept exactly, which a
 * dynamic "loudnorm" pass would change. Peaks the gain pushes over the ceiling
 * are eased down by a look-ahead limiter, never clipped.
 */

/** Playback target of the short-video platforms. */
export const DEFAULT_LOUDNESS_TARGET_LUFS = -14;
const ABSOLUTE_GATE_LUFS = -70;
const RELATIVE_GATE_LU = -10;
const BLOCK_SECONDS = 0.4;
const BLOCK_STEP_SECONDS = 0.1;
/** A quiet take is raised at most this much: more would mostly raise room noise. */
const MAX_GAIN_DB = 18;
const MIN_GAIN_DB = -24;
/** Below this difference the mix is left untouched. */
const GAIN_DEAD_ZONE_DB = 0.3;
/**
 * Sample-peak ceiling of a mastered export: -1.5 dBFS. Lossy encoding raises
 * peaks by up to a decibel or so, and a mix left at full scale comes out of
 * AAC over 0 dBTP.
 */
const MASTER_PEAK_CEILING = 0.841;
const TRIM_DEAD_ZONE_DB = 0.15;

interface Biquad {
	b0: number;
	b1: number;
	b2: number;
	a1: number;
	a2: number;
}

/** The two K-weighting stages, derived for the buffer's own sample rate. */
function kWeighting({ sampleRate }: { sampleRate: number }): [Biquad, Biquad] {
	// Stage 1: high shelf modelling the head's acoustic effect.
	const shelfK = Math.tan((Math.PI * 1681.974450955533) / sampleRate);
	const shelfQ = 0.7071752369554196;
	const shelfGain = Math.pow(10, 3.999843853973347 / 20);
	const shelfBoost = Math.pow(shelfGain, 0.4996667741545416);
	const shelfA0 = 1 + shelfK / shelfQ + shelfK * shelfK;
	const shelf: Biquad = {
		b0: (shelfGain + (shelfBoost * shelfK) / shelfQ + shelfK * shelfK) / shelfA0,
		b1: (2 * (shelfK * shelfK - shelfGain)) / shelfA0,
		b2: (shelfGain - (shelfBoost * shelfK) / shelfQ + shelfK * shelfK) / shelfA0,
		a1: (2 * (shelfK * shelfK - 1)) / shelfA0,
		a2: (1 - shelfK / shelfQ + shelfK * shelfK) / shelfA0,
	};
	// Stage 2: high pass (the "RLB" curve).
	const passK = Math.tan((Math.PI * 38.13547087602444) / sampleRate);
	const passQ = 0.5003270373238773;
	const passA0 = 1 + passK / passQ + passK * passK;
	const pass: Biquad = {
		b0: 1,
		b1: -2,
		b2: 1,
		a1: (2 * (passK * passK - 1)) / passA0,
		a2: (1 - passK / passQ + passK * passK) / passA0,
	};
	return [shelf, pass];
}

function filterInto({
	input,
	filter,
}: {
	input: Float32Array | Float64Array;
	filter: Biquad;
}): Float64Array {
	const output = new Float64Array(input.length);
	let x1 = 0;
	let x2 = 0;
	let y1 = 0;
	let y2 = 0;
	for (let index = 0; index < input.length; index++) {
		const x0 = input[index];
		const y0 =
			filter.b0 * x0 +
			filter.b1 * x1 +
			filter.b2 * x2 -
			filter.a1 * y1 -
			filter.a2 * y2;
		output[index] = y0;
		x2 = x1;
		x1 = x0;
		y2 = y1;
		y1 = y0;
	}
	return output;
}

const toLufs = (meanSquare: number) => -0.691 + 10 * Math.log10(meanSquare);

/**
 * Integrated loudness in LUFS of mono or stereo audio. Returns `-Infinity`
 * for silence or for audio shorter than one 400 ms measurement block.
 */
export function measureIntegratedLoudness({
	channels,
	sampleRate,
}: {
	channels: Float32Array[];
	sampleRate: number;
}): number {
	const length = channels[0]?.length ?? 0;
	const blockSize = Math.round(BLOCK_SECONDS * sampleRate);
	const step = Math.round(BLOCK_STEP_SECONDS * sampleRate);
	if (length < blockSize || blockSize === 0) return Number.NEGATIVE_INFINITY;

	const [shelf, pass] = kWeighting({ sampleRate });
	const weighted = channels.map((channel) =>
		filterInto({ input: filterInto({ input: channel, filter: shelf }), filter: pass }),
	);

	// Mean square of every 400 ms block (75% overlap), summed over channels.
	const blocks: number[] = [];
	for (let start = 0; start + blockSize <= length; start += step) {
		let total = 0;
		for (const channel of weighted) {
			let sum = 0;
			for (let index = start; index < start + blockSize; index++) {
				sum += channel[index] * channel[index];
			}
			total += sum / blockSize;
		}
		blocks.push(total);
	}

	const mean = (values: number[]) =>
		values.reduce((sum, value) => sum + value, 0) / values.length;
	const audible = blocks.filter((block) => toLufs(block) > ABSOLUTE_GATE_LUFS);
	if (audible.length === 0) return Number.NEGATIVE_INFINITY;
	// Pauses must not drag the reading down: blocks 10 LU under the average of
	// the audible ones are left out.
	const relativeGate = toLufs(mean(audible)) + RELATIVE_GATE_LU;
	const gated = audible.filter((block) => toLufs(block) > relativeGate);
	if (gated.length === 0) return Number.NEGATIVE_INFINITY;
	return toLufs(mean(gated));
}

export interface LoudnessReport {
	targetLufs: number;
	/** Loudness of the timeline mix before the master. `null` for silence. */
	measuredLufs: number | null;
	gainDb: number;
	/** Loudness of what was exported, after gain and limiter. */
	finalLufs: number | null;
}

const round1 = (value: number) => Math.round(value * 10) / 10;

function readChannels({ audioBuffer }: { audioBuffer: AudioBuffer }) {
	return Array.from({ length: audioBuffer.numberOfChannels }, (_, channel) =>
		audioBuffer.getChannelData(channel),
	);
}

/** The one gain that takes `measured` to `target`, within safe bounds. */
export function loudnessGainDb({
	measuredLufs,
	targetLufs,
}: {
	measuredLufs: number;
	targetLufs: number;
}): number {
	if (!Number.isFinite(measuredLufs)) return 0;
	const gain = Math.min(
		MAX_GAIN_DB,
		Math.max(MIN_GAIN_DB, targetLufs - measuredLufs),
	);
	return Math.abs(gain) < GAIN_DEAD_ZONE_DB ? 0 : gain;
}

/**
 * Brings the export mix to `targetLufs` with a single gain, then limits the
 * peaks. The buffer is changed in place when gain applies.
 */
export function masterToLoudness({
	audioBuffer,
	targetLufs,
}: {
	audioBuffer: AudioBuffer;
	targetLufs: number;
}): { audioBuffer: AudioBuffer; report: LoudnessReport } {
	const sampleRate = audioBuffer.sampleRate;
	const measured = measureIntegratedLoudness({
		channels: readChannels({ audioBuffer }),
		sampleRate,
	});
	const gainDb = loudnessGainDb({ measuredLufs: measured, targetLufs });
	if (gainDb !== 0) {
		const gain = Math.pow(10, gainDb / 20);
		for (const channel of readChannels({ audioBuffer })) {
			for (let index = 0; index < channel.length; index++) {
				channel[index] *= gain;
			}
		}
	}
	// The ceiling applies whether or not gain did: a mix already on target can
	// still peak at full scale.
	const limited = audioBuffer;
	limitPeaks({
		channels: readChannels({ audioBuffer: limited }),
		sampleRate,
		ceiling: MASTER_PEAK_CEILING,
	});
	let final = measureIntegratedLoudness({
		channels: readChannels({ audioBuffer: limited }),
		sampleRate,
	});
	// Should the result still sit over the target, trim it back; trimming down
	// needs no second limiter pass.
	const overshootDb = final - targetLufs;
	if (Number.isFinite(final) && overshootDb >= TRIM_DEAD_ZONE_DB) {
		const trim = Math.pow(10, -overshootDb / 20);
		for (const channel of readChannels({ audioBuffer: limited })) {
			for (let index = 0; index < channel.length; index++) {
				channel[index] *= trim;
			}
		}
		final -= overshootDb;
	}
	return {
		audioBuffer: limited,
		report: {
			targetLufs,
			measuredLufs: Number.isFinite(measured) ? round1(measured) : null,
			gainDb: round1(gainDb),
			finalLufs: Number.isFinite(final) ? round1(final) : null,
		},
	};
}
