import { estudioPath } from "../lib/estudio-path";

function encodeWavPcm16Blob({
	samples,
	sampleRate,
	numChannels,
}: {
	samples: Float32Array;
	sampleRate: number;
	numChannels: number;
}): Blob {
	const bytesPerSample = 2;
	const dataSize = samples.length * bytesPerSample;
	const buffer = new ArrayBuffer(44 + dataSize);
	const view = new DataView(buffer);
	const writeAscii = (offset: number, text: string) => {
		for (let i = 0; i < text.length; i++) {
			view.setUint8(offset + i, text.charCodeAt(i));
		}
	};
	writeAscii(0, "RIFF");
	view.setUint32(4, 36 + dataSize, true);
	writeAscii(8, "WAVE");
	writeAscii(12, "fmt ");
	view.setUint32(16, 16, true);
	view.setUint16(20, 1, true);
	view.setUint16(22, numChannels, true);
	view.setUint32(24, sampleRate, true);
	view.setUint32(28, sampleRate * numChannels * bytesPerSample, true);
	view.setUint16(32, numChannels * bytesPerSample, true);
	view.setUint16(34, 16, true);
	writeAscii(36, "data");
	view.setUint32(40, dataSize, true);
	for (let i = 0; i < samples.length; i++) {
		const clamped = Math.max(-1, Math.min(1, samples[i]));
		view.setInt16(
			44 + i * 2,
			clamped < 0 ? clamped * 0x8000 : clamped * 0x7fff,
			true,
		);
	}
	return new Blob([buffer], { type: "audio/wav" });
}

export type MusicTrackId = "energia" | "synth" | "sobria" | "lofi" | "ambient";
export type MusicMood =
	| "energetic"
	| "modern"
	| "corporate"
	| "chill"
	| "ambient";

export interface MusicTrack {
	id: MusicTrackId;
	name: string;
	mood: MusicMood;
	bpm: number;
	durationSeconds: number;
	url: string;
	tags: string[];
}

export type SoundBedProfileId =
	| "ambient-warm"
	| "cinematic-pulse"
	| "corporate-clean"
	| "energetic-drive";

export interface SoundBedProfile {
	id: SoundBedProfileId;
	name: string;
	bpm: number;
	description: string;
	tags: string[];
}

export interface BeatGrid {
	beatGridSeconds: number[];
	barGridSeconds: number[];
	suggestedCutSeconds: number[];
}

const PROCEDURAL_SAMPLE_RATE = 48_000;
const PROCEDURAL_CHANNELS = 2;
const TARGET_PEAK_DBFS = -14;
const TARGET_PEAK_LINEAR = 10 ** (TARGET_PEAK_DBFS / 20);
const TWO_PI = Math.PI * 2;

export const MUSIC_TRACKS: readonly MusicTrack[] = [
	{
		id: "energia",
		name: "Energia / Treino",
		mood: "energetic",
		bpm: 124,
		durationSeconds: 125,
		url: estudioPath("/editing-templates/music/energia.mp3"),
		tags: ["energia", "treino", "energetic", "upbeat", "dinamico", "acao"],
	},
	{
		id: "synth",
		name: "Synth Moderno",
		mood: "modern",
		bpm: 108,
		durationSeconds: 125,
		url: estudioPath("/editing-templates/music/synth.mp3"),
		tags: ["synth", "modern", "moderno", "tech", "produto", "digital"],
	},
	{
		id: "sobria",
		name: "Corporativo Sóbrio",
		mood: "corporate",
		bpm: 90,
		durationSeconds: 125,
		url: estudioPath("/editing-templates/music/sobria.mp3"),
		tags: [
			"sobria",
			"sobrio",
			"corporate",
			"corporativo",
			"institucional",
			"negocios",
		],
	},
	{
		id: "lofi",
		name: "Lo-Fi Suave",
		mood: "chill",
		bpm: 84,
		durationSeconds: 125,
		url: estudioPath("/editing-templates/music/lofi.mp3"),
		tags: ["lofi", "lo-fi", "chill", "suave", "calmo", "lifestyle"],
	},
	{
		id: "ambient",
		name: "Ambiente Cinematográfico",
		mood: "ambient",
		bpm: 70,
		durationSeconds: 125,
		url: estudioPath("/editing-templates/music/ambient.mp3"),
		tags: [
			"ambient",
			"ambiente",
			"cinematografico",
			"cinematic",
			"calmo",
			"inspirador",
		],
	},
];

export const SOUND_BED_PROFILES: readonly SoundBedProfile[] = [
	{
		id: "ambient-warm",
		name: "Pad Harmônico Quente",
		bpm: 72,
		description: "Pad harmônico quente + textura suave",
		tags: [
			"ambient",
			"lofi",
			"lo-fi",
			"chill",
			"warm",
			"quente",
			"suave",
			"pad",
			"calmo",
		],
	},
	{
		id: "cinematic-pulse",
		name: "Pulso Cinematográfico",
		bpm: 92,
		description: "Drone cinematográfico + pulso grave",
		tags: [
			"cinematic",
			"cinematografico",
			"synth",
			"modern",
			"moderno",
			"pulse",
			"drone",
			"grave",
			"epico",
		],
	},
	{
		id: "corporate-clean",
		name: "Corporativo Limpo",
		bpm: 100,
		description: "Camada limpa sutil + marcação leve de compasso",
		tags: [
			"sobria",
			"sobrio",
			"corporate",
			"corporativo",
			"clean",
			"limpo",
			"sutil",
			"produto",
		],
	},
	{
		id: "energetic-drive",
		name: "Drive Rítmico Moderno",
		bpm: 120,
		description: "Pulso rítmico moderno com sub-bass e hi-hat filtrado",
		tags: [
			"energetic",
			"drive",
			"ritmico",
			"energia",
			"treino",
			"upbeat",
			"dinamico",
		],
	},
];

function normalizeTerm({ value }: { value: string }): string {
	return value
		.normalize("NFD")
		.replace(/[\u0300-\u036f]/g, "")
		.trim()
		.toLowerCase();
}

export function findSoundBedProfileById({
	query,
}: {
	query?: string;
}): SoundBedProfile | undefined {
	if (!query) return undefined;
	const normalized = normalizeTerm({ value: query });
	return SOUND_BED_PROFILES.find((profile) => profile.id === normalized);
}

export function resolveSoundBedProfile({
	query,
}: {
	query?: string;
}): SoundBedProfile {
	if (!query) return SOUND_BED_PROFILES[0];
	const exact = findSoundBedProfileById({ query });
	if (exact) return exact;
	const normalized = normalizeTerm({ value: query });
	const byTag = SOUND_BED_PROFILES.find(
		(profile) =>
			normalizeTerm({ value: profile.name }).includes(normalized) ||
			profile.tags.some(
				(tag) => normalized.includes(tag) || tag.includes(normalized),
			),
	);
	return byTag ?? SOUND_BED_PROFILES[0];
}

export function resolveMusicTrack({
	trackIdOrMood,
}: {
	trackIdOrMood?: string;
}): MusicTrack {
	if (!trackIdOrMood) return MUSIC_TRACKS[0];
	const normalized = normalizeTerm({ value: trackIdOrMood });
	const exact = MUSIC_TRACKS.find(
		(track) => track.id === normalized || track.mood === normalized,
	);
	if (exact) return exact;
	const matched = MUSIC_TRACKS.find(
		(track) =>
			normalizeTerm({ value: track.name }).includes(normalized) ||
			track.tags.some(
				(tag) => normalized.includes(tag) || tag.includes(normalized),
			),
	);
	return matched ?? MUSIC_TRACKS[0];
}

function roundMillis({ value }: { value: number }): number {
	return Math.round(value * 1000) / 1000;
}

export function computeBeatGrid({
	bpm,
	durationSeconds,
	beatsPerBar = 4,
}: {
	bpm: number;
	durationSeconds: number;
	beatsPerBar?: number;
}): BeatGrid {
	const safeBpm = Math.max(30, Math.min(240, Number.isFinite(bpm) ? bpm : 100));
	const safeDuration = Math.max(
		0,
		Number.isFinite(durationSeconds) ? durationSeconds : 0,
	);
	const safeBeatsPerBar = Math.max(1, Math.round(beatsPerBar));
	const beatDuration = 60 / safeBpm;
	const barDuration = beatDuration * safeBeatsPerBar;

	const beatGridSeconds: number[] = [];
	const maxBeats = Math.min(4000, Math.floor((safeDuration + 1e-6) / beatDuration));
	for (let beat = 0; beat <= maxBeats; beat++) {
		const time = beat * beatDuration;
		if (time >= safeDuration - 1e-4) break;
		beatGridSeconds.push(roundMillis({ value: time }));
	}

	const barGridSeconds: number[] = [];
	const maxBars = Math.min(1000, Math.floor((safeDuration + 1e-6) / barDuration));
	for (let bar = 0; bar <= maxBars; bar++) {
		const time = bar * barDuration;
		if (time >= safeDuration - 1e-4) break;
		barGridSeconds.push(roundMillis({ value: time }));
	}

	const stepBars = barDuration < 1.75 ? 2 : 1;
	const cutInterval = barDuration * stepBars;
	const suggestedCutSeconds: number[] = [];
	for (
		let cutTime = cutInterval;
		cutTime <= safeDuration - 0.35;
		cutTime += cutInterval
	) {
		suggestedCutSeconds.push(roundMillis({ value: cutTime }));
	}

	return {
		beatGridSeconds,
		barGridSeconds,
		suggestedCutSeconds,
	};
}

function softTriangle({ phase }: { phase: number }): number {
	return (2 / Math.PI) * Math.asin(Math.sin(phase));
}

interface ProfileSynthesisRecipe {
	chordsHz: readonly (readonly number[])[];
	bassHz: readonly number[];
	cutoffHz: number;
	pulseDepth: number;
	subGain: number;
	hatGain: number;
	pluckGain: number;
	shimmerGain: number;
}

const RECIPES: Record<SoundBedProfileId, ProfileSynthesisRecipe> = {
	"ambient-warm": {
		// Am9 -> Fmaj7 -> Cmaj7 -> G6
		chordsHz: [
			[220.0, 261.63, 329.63, 392.0],
			[174.61, 220.0, 261.63, 329.63],
			[196.0, 261.63, 329.63, 392.0],
			[196.0, 246.94, 293.66, 329.63],
		],
		bassHz: [110.0, 87.31, 130.81, 98.0],
		cutoffHz: 1150,
		pulseDepth: 0.16,
		subGain: 0.24,
		hatGain: 0,
		pluckGain: 0,
		shimmerGain: 0.14,
	},
	"cinematic-pulse": {
		// Dm9 -> Bbmaj7 -> Gm7 -> A7sus4
		chordsHz: [
			[146.83, 220.0, 261.63, 329.63],
			[116.54, 174.61, 220.0, 293.66],
			[196.0, 233.08, 293.66, 349.23],
			[164.81, 220.0, 293.66, 329.63],
		],
		bassHz: [73.42, 58.27, 98.0, 82.41],
		cutoffHz: 920,
		pulseDepth: 0.42,
		subGain: 0.48,
		hatGain: 0.03,
		pluckGain: 0.08,
		shimmerGain: 0.08,
	},
	"corporate-clean": {
		// Cadd9 -> G/B -> Am7 -> Fadd9
		chordsHz: [
			[261.63, 329.63, 392.0, 587.33],
			[246.94, 293.66, 392.0, 587.33],
			[220.0, 261.63, 329.63, 493.88],
			[174.61, 261.63, 349.23, 392.0],
		],
		bassHz: [130.81, 123.47, 110.0, 87.31],
		cutoffHz: 1850,
		pulseDepth: 0.24,
		subGain: 0.26,
		hatGain: 0.02,
		pluckGain: 0.22,
		shimmerGain: 0.06,
	},
	"energetic-drive": {
		// Em7 -> Cmaj7 -> G -> Dsus4
		chordsHz: [
			[164.81, 246.94, 293.66, 392.0],
			[196.0, 261.63, 329.63, 493.88],
			[196.0, 246.94, 293.66, 392.0],
			[146.83, 220.0, 293.66, 392.0],
		],
		bassHz: [82.41, 65.41, 98.0, 73.42],
		cutoffHz: 2400,
		pulseDepth: 0.5,
		subGain: 0.58,
		hatGain: 0.12,
		pluckGain: 0.18,
		shimmerGain: 0.05,
	},
};

function renderChordSample({
	chord,
	time,
	stereoSign,
}: {
	chord: readonly number[];
	time: number;
	stereoSign: number;
}): number {
	let sum = 0;
	for (let index = 0; index < chord.length; index++) {
		const baseFreq = chord[index];
		const detune = 1 + stereoSign * (0.0012 + index * 0.0004);
		const phase = TWO_PI * baseFreq * detune * time + index * 0.7;
		const fundamental = Math.sin(phase);
		const warmTri = softTriangle({ phase: phase * 0.5 }) * 0.35;
		const overtone = Math.sin(phase * 2) * 0.12;
		sum += (fundamental + warmTri + overtone) / chord.length;
	}
	return sum;
}

function createStereoAudioBuffer({
	left,
	right,
	sampleRate,
}: {
	left: Float32Array<ArrayBuffer>;
	right: Float32Array<ArrayBuffer>;
	sampleRate: number;
}): AudioBuffer {
	if (typeof AudioBuffer !== "undefined") {
		const buffer = new AudioBuffer({
			length: left.length,
			numberOfChannels: PROCEDURAL_CHANNELS,
			sampleRate,
		});
		buffer.copyToChannel(left, 0);
		buffer.copyToChannel(right, 1);
		return buffer;
	}
	if (typeof OfflineAudioContext !== "undefined") {
		const offline = new OfflineAudioContext(
			PROCEDURAL_CHANNELS,
			left.length,
			sampleRate,
		);
		const buffer = offline.createBuffer(
			PROCEDURAL_CHANNELS,
			left.length,
			sampleRate,
		);
		buffer.copyToChannel(left, 0);
		buffer.copyToChannel(right, 1);
		return buffer;
	}
	return {
		length: left.length,
		duration: left.length / sampleRate,
		sampleRate,
		numberOfChannels: PROCEDURAL_CHANNELS,
		getChannelData: (channel: number) => (channel === 0 ? left : right),
		copyFromChannel: () => undefined,
		copyToChannel: () => undefined,
	} as unknown as AudioBuffer;
}

export async function synthesizeProceduralSoundBed({
	profileId,
	durationSeconds,
	bpmOverride,
}: {
	profileId?: string;
	durationSeconds: number;
	bpmOverride?: number;
}): Promise<{
	file: File;
	audioBuffer: AudioBuffer;
	bpm: number;
	durationSeconds: number;
	profile: SoundBedProfile;
}> {
	const profile = resolveSoundBedProfile({ query: profileId });
	const bpm = Math.round(
		Math.max(50, Math.min(160, bpmOverride ?? profile.bpm)),
	);
	const clampedDuration = Math.max(0.5, Math.min(900, durationSeconds));
	const totalSamples = Math.max(
		1,
		Math.round(clampedDuration * PROCEDURAL_SAMPLE_RATE),
	);
	const left = new Float32Array(new ArrayBuffer(totalSamples * 4));
	const right = new Float32Array(new ArrayBuffer(totalSamples * 4));

	const recipe = RECIPES[profile.id];
	const beatDuration = 60 / bpm;
	const barDuration = beatDuration * 4;
	const chordDuration = barDuration * 2;
	const fadeInSeconds = Math.min(0.8, clampedDuration * 0.25);
	const fadeOutSeconds = Math.min(1.2, clampedDuration * 0.35);

	// Simple one-pole low-pass filter coefficient + hi-hat bandpass state.
	const rc = 1 / (TWO_PI * recipe.cutoffHz);
	const dt = 1 / PROCEDURAL_SAMPLE_RATE;
	const lpAlpha = dt / (rc + dt);
	let lpLeft = 0;
	let lpRight = 0;
	let hatLp = 0;
	let prevNoise = 0;
	let rngState = 0x6d2b79f5;

	for (let i = 0; i < totalSamples; i++) {
		const time = i / PROCEDURAL_SAMPLE_RATE;

		// Smooth chord progression crossfading over the last 15% of each 2-bar chord.
		const chordPos = time / chordDuration;
		const chordIndex = Math.floor(chordPos) % recipe.chordsHz.length;
		const nextChordIndex = (chordIndex + 1) % recipe.chordsHz.length;
		const chordFrac = chordPos - Math.floor(chordPos);
		const crossfade =
			chordFrac > 0.85
				? 0.5 * (1 - Math.cos((Math.PI * (chordFrac - 0.85)) / 0.15))
				: 0;

		const padL0 = renderChordSample({
			chord: recipe.chordsHz[chordIndex],
			time,
			stereoSign: -1,
		});
		const padR0 = renderChordSample({
			chord: recipe.chordsHz[chordIndex],
			time,
			stereoSign: 1,
		});
		const padL =
			crossfade > 0
				? padL0 * (1 - crossfade) +
					renderChordSample({
						chord: recipe.chordsHz[nextChordIndex],
						time,
						stereoSign: -1,
					}) *
						crossfade
				: padL0;
		const padR =
			crossfade > 0
				? padR0 * (1 - crossfade) +
					renderChordSample({
						chord: recipe.chordsHz[nextChordIndex],
						time,
						stereoSign: 1,
					}) *
						crossfade
				: padR0;

		// Beat pulse envelope synchronized to BPM.
		const beatPos = time / beatDuration;
		const beatFrac = beatPos - Math.floor(beatPos);
		const beatAttack = Math.min(1, beatFrac / 0.04);
		const beatDecay = Math.exp(-beatFrac * 4.2);
		const beatPulse = beatAttack * beatDecay;
		const padEnvelope =
			1 - recipe.pulseDepth * 0.45 + recipe.pulseDepth * beatPulse;

		// Sub-bass smoothly following the root note and pulsing on beats.
		const bassFreq =
			recipe.bassHz[chordIndex] * (1 - crossfade) +
			recipe.bassHz[nextChordIndex] * crossfade;
		const subWave =
			Math.sin(TWO_PI * bassFreq * time) * 0.8 +
			softTriangle({ phase: TWO_PI * bassFreq * time }) * 0.2;
		const subEnv = 0.35 + 0.65 * beatPulse;
		const subSample = subWave * subEnv * recipe.subGain;

		// Gentle rhythmic pluck on beats (corporate/energetic/cinematic).
		let pluckSample = 0;
		if (recipe.pluckGain > 0) {
			const beatNumber = Math.floor(beatPos) % 4;
			const noteFreq = recipe.chordsHz[chordIndex][beatNumber] * 2;
			const pluckEnv = Math.min(1, beatFrac / 0.012) * Math.exp(-beatFrac * 9.5);
			pluckSample = Math.sin(TWO_PI * noteFreq * time) * pluckEnv * recipe.pluckGain;
		}

		// Filtered soft hi-hat on eighth notes for modern rhythmic drive.
		let hatSample = 0;
		if (recipe.hatGain > 0) {
			rngState ^= rngState << 13;
			rngState ^= rngState >>> 17;
			rngState ^= rngState << 5;
			const white = ((rngState >>> 0) / 0xffffffff) * 2 - 1;
			const highPassed = white - prevNoise * 0.88;
			prevNoise = white;
			hatLp += 0.32 * (highPassed - hatLp);
			const eighthPos = beatPos * 2;
			const eighthFrac = eighthPos - Math.floor(eighthPos);
			const offbeatBoost = Math.floor(eighthPos) % 2 === 1 ? 1.0 : 0.45;
			const hatEnv =
				Math.min(1, eighthFrac / 0.008) *
				Math.exp(-eighthFrac * 14) *
				offbeatBoost;
			hatSample = hatLp * hatEnv * recipe.hatGain;
		}

		// Subtle high shimmer texture for ambient/warm depth.
		let shimmerL = 0;
		let shimmerR = 0;
		if (recipe.shimmerGain > 0) {
			const lfo = 0.5 + 0.5 * Math.sin(TWO_PI * 0.17 * time);
			const highFreq = recipe.chordsHz[chordIndex][2] * 2;
			shimmerL =
				Math.sin(TWO_PI * highFreq * 1.001 * time) * lfo * recipe.shimmerGain;
			shimmerR =
				Math.cos(TWO_PI * highFreq * 0.999 * time) * lfo * recipe.shimmerGain;
		}

		const rawL =
			padL * padEnvelope * 0.55 +
			subSample +
			pluckSample * 0.92 +
			hatSample * 0.85 +
			shimmerL;
		const rawR =
			padR * padEnvelope * 0.55 +
			subSample +
			pluckSample * 1.08 +
			hatSample * 1.15 +
			shimmerR;

		lpLeft += lpAlpha * (rawL - lpLeft);
		lpRight += lpAlpha * (rawR - lpRight);

		// Smooth cosine fade-in (0.8s) and fade-out (1.2s).
		let masterGain = 1;
		if (fadeInSeconds > 0 && time < fadeInSeconds) {
			masterGain *= 0.5 * (1 - Math.cos((Math.PI * time) / fadeInSeconds));
		}
		const remaining = clampedDuration - time;
		if (fadeOutSeconds > 0 && remaining < fadeOutSeconds) {
			masterGain *=
				0.5 * (1 - Math.cos((Math.PI * Math.max(0, remaining)) / fadeOutSeconds));
		}

		left[i] = lpLeft * masterGain;
		right[i] = lpRight * masterGain;
	}

	// Calibrate peak to ~ -14 dBFS so it sits cleanly without clipping.
	let maxPeak = 0;
	for (let i = 0; i < totalSamples; i++) {
		const absL = Math.abs(left[i]);
		const absR = Math.abs(right[i]);
		if (absL > maxPeak) maxPeak = absL;
		if (absR > maxPeak) maxPeak = absR;
	}
	const scale = maxPeak > 1e-6 ? TARGET_PEAK_LINEAR / maxPeak : 1;
	const interleaved = new Float32Array(totalSamples * PROCEDURAL_CHANNELS);
	for (let i = 0; i < totalSamples; i++) {
		const l = left[i] * scale;
		const r = right[i] * scale;
		left[i] = l;
		right[i] = r;
		interleaved[i * 2] = l;
		interleaved[i * 2 + 1] = r;
	}

	const wavBlob = encodeWavPcm16Blob({
		samples: interleaved,
		sampleRate: PROCEDURAL_SAMPLE_RATE,
		numChannels: PROCEDURAL_CHANNELS,
	});
	const file = new File(
		[wavBlob],
		`sound-bed-${profile.id}-${bpm}bpm.wav`,
		{ type: "audio/wav" },
	);
	const audioBuffer = createStereoAudioBuffer({
		left,
		right,
		sampleRate: PROCEDURAL_SAMPLE_RATE,
	});

	return {
		file,
		audioBuffer,
		bpm,
		durationSeconds: clampedDuration,
		profile,
	};
}
