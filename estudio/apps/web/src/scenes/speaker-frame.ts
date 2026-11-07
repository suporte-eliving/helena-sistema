import { clamp } from "@/utils/math";

/**
 * The "speaker frame" layout: while a scene explains something, the speaker
 * stays on screen inside a rounded window and the scene takes the rest of the
 * canvas. Pure geometry, shared by the scene (which draws the window) and by
 * the command that moves the footage into it.
 */

export interface Rect {
	x: number;
	y: number;
	width: number;
	height: number;
}

/** A face in source-frame fractions: centre and size from 0 to 1. */
export interface FaceBox {
	centerX: number;
	centerY: number;
	width: number;
	height: number;
}

/** Where a talking head usually sits when nothing was measured. */
export const DEFAULT_FACE: FaceBox = {
	centerX: 0.5,
	centerY: 0.4,
	width: 0.3,
	height: 0.2,
};

/** Share of the window's width the face takes: head and shoulders, not a close-up. */
const FACE_SHARE_OF_WINDOW = 0.36;
/** The face sits above the window's middle, leaving room for the shoulders. */
const FACE_CENTER_IN_WINDOW = 0.42;

export interface SpeakerFrameLayout {
	/** The window the speaker shows through, in canvas pixels. */
	window: Rect;
	cornerRadius: number;
	/** The area left for the scene's subject. */
	free: Rect;
}

export function speakerFrameLayout({
	canvasWidth,
	canvasHeight,
}: {
	canvasWidth: number;
	canvasHeight: number;
}): SpeakerFrameLayout {
	const portrait = canvasHeight >= canvasWidth;
	const unit = Math.min(canvasWidth, canvasHeight);
	if (portrait) {
		// Speaker in the lower part, subject above: the eye reads the scene first
		// and the face stays clear of the platform's bottom captions.
		return {
			window: {
				x: canvasWidth * 0.2,
				y: canvasHeight * 0.56,
				width: canvasWidth * 0.6,
				height: canvasHeight * 0.37,
			},
			cornerRadius: unit * 0.06,
			free: {
				x: canvasWidth * 0.05,
				y: canvasHeight * 0.07,
				width: canvasWidth * 0.9,
				height: canvasHeight * 0.45,
			},
		};
	}
	return {
		window: {
			x: canvasWidth * 0.62,
			y: canvasHeight * 0.14,
			width: canvasWidth * 0.33,
			height: canvasHeight * 0.72,
		},
		cornerRadius: unit * 0.06,
		free: {
			x: canvasWidth * 0.04,
			y: canvasHeight * 0.1,
			width: canvasWidth * 0.54,
			height: canvasHeight * 0.8,
		},
	};
}

/**
 * Where a scene puts its subject. Shifts are fractions of the frame (positive
 * right/down); fills scale the share of the frame the subject may take.
 */
export interface SceneLayout {
	shiftX: number;
	shiftY: number;
	fillX: number;
	fillY: number;
	frame: SpeakerFrameLayout | null;
}

/** The free area is the subject's alone, so it may fill more of it. */
const FREE_AREA_FILL = 1.35;

export function resolveSceneLayout({
	speakerFrame,
	placementShiftY,
	width,
	height,
}: {
	speakerFrame: boolean;
	placementShiftY: number;
	width: number;
	height: number;
}): SceneLayout {
	if (!speakerFrame) {
		return {
			shiftX: 0,
			shiftY: placementShiftY,
			fillX: 1,
			fillY: 1,
			frame: null,
		};
	}
	const frame = speakerFrameLayout({
		canvasWidth: width,
		canvasHeight: height,
	});
	const { free } = frame;
	return {
		shiftX: (free.x + free.width / 2) / width - 0.5,
		shiftY: (free.y + free.height / 2) / height - 0.5,
		fillX: free.width / width,
		fillY: Math.min(1, (free.height / height) * FREE_AREA_FILL),
		frame,
	};
}

export interface ClipTransform {
	scale: number;
	positionX: number;
	positionY: number;
}

/**
 * Scale and offset that put `face` inside `window`, in the editor's transform
 * units (scale over the contain fit, position in canvas pixels from the canvas
 * centre). The footage always covers the whole window: a face near the edge of
 * the recording is moved off-centre rather than showing an empty strip.
 */
export function frameSpeakerTransform({
	canvasWidth,
	canvasHeight,
	sourceWidth,
	sourceHeight,
	face,
	window,
}: {
	canvasWidth: number;
	canvasHeight: number;
	sourceWidth: number;
	sourceHeight: number;
	face: FaceBox;
	window: Rect;
}): ClipTransform {
	const contain = Math.min(
		canvasWidth / sourceWidth,
		canvasHeight / sourceHeight,
	);
	const fittedWidth = sourceWidth * contain;
	const fittedHeight = sourceHeight * contain;

	const facePixels = Math.max(1, face.width * fittedWidth);
	const cover = Math.max(
		window.width / fittedWidth,
		window.height / fittedHeight,
	);
	const scale = Math.max(
		cover,
		(window.width * FACE_SHARE_OF_WINDOW) / facePixels,
	);
	const videoWidth = fittedWidth * scale;
	const videoHeight = fittedHeight * scale;

	const targetX = window.x + window.width / 2;
	const targetY = window.y + window.height * FACE_CENTER_IN_WINDOW;
	const wantedX = targetX - canvasWidth / 2 - (face.centerX - 0.5) * videoWidth;
	const wantedY =
		targetY - canvasHeight / 2 - (face.centerY - 0.5) * videoHeight;

	// Keep every edge of the footage outside the window.
	const positionX = clamp({
		value: wantedX,
		min: window.x + window.width - canvasWidth / 2 - videoWidth / 2,
		max: window.x - canvasWidth / 2 + videoWidth / 2,
	});
	const positionY = clamp({
		value: wantedY,
		min: window.y + window.height - canvasHeight / 2 - videoHeight / 2,
		max: window.y - canvasHeight / 2 + videoHeight / 2,
	});

	return {
		scale: Math.round(scale * 10000) / 10000,
		positionX: Math.round(positionX * 100) / 100,
		positionY: Math.round(positionY * 100) / 100,
	};
}

/**
 * How long the speaker takes to shrink into the window, and to grow back out.
 * The footage gets keyframes at these steps and the scene draws its window
 * from the same table, so both move together frame by frame.
 */
export const FRAME_TRANSITION_SECONDS = 0.45;
const FRAME_TRANSITION_STEPS = [0, 0.2, 0.4, 0.6, 0.8, 1];
/** A scene shorter than this cuts in and out: two moves would leave no hold. */
const MIN_ANIMATED_SCENE_SECONDS = FRAME_TRANSITION_SECONDS * 2 + 0.6;

function easeInOutCubic(value: number): number {
	return value < 0.5 ? 4 * value ** 3 : 1 - (-2 * value + 2) ** 3 / 2;
}

/** The transition as keyframe steps: seconds from its start, and how far it got (0 to 1). */
export function frameTransitionSteps(): Array<{ seconds: number; amount: number }> {
	return FRAME_TRANSITION_STEPS.map((step) => ({
		seconds: Math.round(step * FRAME_TRANSITION_SECONDS * 1000) / 1000,
		amount: easeInOutCubic(step),
	}));
}

export function canAnimateFrame({
	sceneSeconds,
	firstClipSeconds,
	lastClipSeconds,
}: {
	sceneSeconds: number;
	firstClipSeconds: number;
	lastClipSeconds: number;
}): boolean {
	return (
		sceneSeconds >= MIN_ANIMATED_SCENE_SECONDS &&
		firstClipSeconds >= FRAME_TRANSITION_SECONDS &&
		lastClipSeconds >= FRAME_TRANSITION_SECONDS
	);
}

/**
 * How far into the window the speaker is at `time` (seconds from the scene's
 * start): 0 at both edges, 1 for the hold. Straight lines between the same
 * steps the footage is keyframed on, which is how the editor interpolates it.
 */
export function frameAmount({
	time,
	duration,
}: {
	time: number;
	duration: number;
}): number {
	const fromEdge = Math.min(time, duration - time);
	if (fromEdge >= FRAME_TRANSITION_SECONDS) return 1;
	if (fromEdge <= 0) return 0;
	const steps = frameTransitionSteps();
	for (let index = 1; index < steps.length; index++) {
		const previous = steps[index - 1];
		const next = steps[index];
		if (fromEdge <= next.seconds) {
			const share = (fromEdge - previous.seconds) / (next.seconds - previous.seconds);
			return previous.amount + (next.amount - previous.amount) * share;
		}
	}
	return 1;
}

/**
 * The frame part way through the transition: the window opens out to the
 * whole canvas, so at 0 the backdrop is entirely cut away and the footage
 * shows as it was before the scene.
 */
export function frameAtAmount({
	frame,
	amount,
	width,
	height,
}: {
	frame: SpeakerFrameLayout;
	amount: number;
	width: number;
	height: number;
}): SpeakerFrameLayout {
	if (amount >= 1) return frame;
	const mix = ([from, to]: [number, number]) => from + (to - from) * amount;
	return {
		...frame,
		window: {
			x: mix([0, frame.window.x]),
			y: mix([0, frame.window.y]),
			width: mix([width, frame.window.width]),
			height: mix([height, frame.window.height]),
		},
		cornerRadius: mix([0, frame.cornerRadius]),
	};
}

/**
 * One face from several samples. The median ignores the odd frame where the
 * detector found nothing useful or the speaker turned away.
 */
export function medianFace({ faces }: { faces: FaceBox[] }): FaceBox | null {
	if (faces.length === 0) return null;
	const median = (values: number[]) => {
		const sorted = values.slice().sort((a, b) => a - b);
		const middle = Math.floor(sorted.length / 2);
		return sorted.length % 2 === 1
			? sorted[middle]
			: (sorted[middle - 1] + sorted[middle]) / 2;
	};
	return {
		centerX: median(faces.map((face) => face.centerX)),
		centerY: median(faces.map((face) => face.centerY)),
		width: median(faces.map((face) => face.width)),
		height: median(faces.map((face) => face.height)),
	};
}
