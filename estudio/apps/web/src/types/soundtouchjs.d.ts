declare module "soundtouchjs" {
	export class SoundTouch {
		tempo: number;
		pitch: number;
	}

	export class WebAudioBufferSource {
		constructor(buffer: AudioBuffer);
	}

	export class SimpleFilter {
		constructor(
			source: WebAudioBufferSource,
			pipe: SoundTouch,
			onEnd?: () => void,
		);
		extract(target: Float32Array, numFrames: number): number;
	}
}
