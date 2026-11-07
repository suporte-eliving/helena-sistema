/**
 * Look-ahead peak limiter. It sees a peak coming and eases the gain down
 * before it arrives, so no sample exceeds the ceiling and nothing is clipped:
 * clipping a transient flat is what makes a lossy encoder overshoot afterwards.
 * Pure and deterministic; the same input always gives the same output.
 */

const LOOKAHEAD_SECONDS = 0.005;
const RELEASE_SECONDS = 0.08;

/** Smallest value in each window `[index, index + size)`, in one pass. */
function slidingMinimum({
	values,
	size,
}: {
	values: Float32Array;
	size: number;
}): Float32Array {
	const result = new Float32Array(values.length);
	// Indices of candidates, their values ascending from the front.
	const queue = new Int32Array(values.length);
	let head = 0;
	let tail = 0;
	let next = 0;
	for (let index = 0; index < values.length; index++) {
		const end = Math.min(values.length, index + size);
		while (next < end) {
			while (tail > head && values[queue[tail - 1]] >= values[next]) tail--;
			queue[tail++] = next++;
		}
		while (queue[head] < index) head++;
		result[index] = values[queue[head]];
	}
	return result;
}

/**
 * Limits `channels` in place so that no sample exceeds `ceiling` (linear,
 * 1 = full scale). All channels share one gain, so the stereo image holds.
 * Returns the largest reduction applied, in dB (0 when nothing was limited).
 */
export function limitPeaks({
	channels,
	sampleRate,
	ceiling,
}: {
	channels: Float32Array[];
	sampleRate: number;
	ceiling: number;
}): number {
	const length = channels[0]?.length ?? 0;
	if (length === 0 || ceiling <= 0) return 0;

	// Gain each sample would need on its own.
	const needed = new Float32Array(length).fill(1);
	let limited = false;
	for (const channel of channels) {
		for (let index = 0; index < length; index++) {
			const magnitude = Math.abs(channel[index]);
			if (magnitude > ceiling) {
				needed[index] = Math.min(needed[index], ceiling / magnitude);
				limited = true;
			}
		}
	}
	if (!limited) return 0;

	// Look ahead: the gain is already down when the peak arrives, and averaging
	// over the same window turns the step into a ramp without ever rising above
	// what the peak needs.
	const lookahead = Math.max(1, Math.round(LOOKAHEAD_SECONDS * sampleRate));
	const ahead = slidingMinimum({ values: needed, size: lookahead });
	const release = Math.exp(-1 / (RELEASE_SECONDS * sampleRate));
	const gain = new Float32Array(length);
	let held = 1;
	for (let index = 0; index < length; index++) {
		// Drop at once to what is needed, recover slowly.
		held = Math.min(ahead[index], 1 - (1 - held) * release);
		gain[index] = held;
	}
	const smooth = new Float32Array(length);
	let sum = 0;
	for (let index = 0; index < length; index++) {
		sum += gain[index];
		if (index >= lookahead) sum -= gain[index - lookahead];
		smooth[index] = sum / Math.min(index + 1, lookahead);
	}

	let lowest = 1;
	for (let index = 0; index < length; index++) {
		// The average can sit a hair above the instantaneous need at the very
		// first samples of a ramp; the need always wins.
		const applied = Math.min(smooth[index], needed[index]);
		if (applied < lowest) lowest = applied;
		if (applied >= 1) continue;
		for (const channel of channels) channel[index] *= applied;
	}
	return Math.round(-20 * Math.log10(lowest) * 10) / 10;
}
