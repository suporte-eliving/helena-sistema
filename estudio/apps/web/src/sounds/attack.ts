/**
 * Where a sound effect "hits": the moment the ear takes as the beat. An effect
 * placed by its start lands late by its own build-up (a whoosh peaks well after
 * it begins), so effects that mark a visual event are placed by this instead.
 */

/** Samples within this of the absolute peak count as the hit. */
const NEAR_PEAK_DB = 1;

/**
 * Seconds from the start of the sound to its hit: the first sample that comes
 * within 1 dB of the loudest one. Sounds with several similar peaks (a glitch,
 * a saturated impact) are therefore timed by the first of them. Silence is 0.
 */
export function findAttackSeconds({
	channels,
	sampleRate,
}: {
	channels: Float32Array[];
	sampleRate: number;
}): number {
	let peak = 0;
	for (const channel of channels) {
		for (let index = 0; index < channel.length; index++) {
			const magnitude = Math.abs(channel[index]);
			if (magnitude > peak) peak = magnitude;
		}
	}
	if (peak <= 0 || sampleRate <= 0) return 0;

	const nearPeak = peak * Math.pow(10, -NEAR_PEAK_DB / 20);
	const length = channels[0]?.length ?? 0;
	for (let index = 0; index < length; index++) {
		for (const channel of channels) {
			if (Math.abs(channel[index]) >= nearPeak) return index / sampleRate;
		}
	}
	return 0;
}

/**
 * Start time that puts the sound's hit on `peakSeconds`. A hit that would
 * need the sound to start before the timeline does starts it at 0 instead.
 */
export function startForPeak({
	peakSeconds,
	attackSeconds,
}: {
	peakSeconds: number;
	attackSeconds: number;
}): number {
	return Math.max(0, Math.round((peakSeconds - attackSeconds) * 1000) / 1000);
}
