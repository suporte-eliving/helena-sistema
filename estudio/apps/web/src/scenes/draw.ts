import type { ParamDefinition } from "@/params";
import {
	clamp01,
	fitFontSize,
	mixColors,
	readableInk,
	type MeasureText,
} from "./engine";
import type { SpeakerFrameLayout } from "./speaker-frame";
import type { SceneLabel } from "./three-stage";

export type SceneContext =
	| CanvasRenderingContext2D
	| OffscreenCanvasRenderingContext2D;

export const SCENE_FONT_FAMILY = "Montserrat";
/** AI Edita brand lime (`--brand-primary`) and its near-black green ink. */
export const SCENE_ACCENT = "#b9f443";
export const SCENE_SURFACE = "#f3f8f4";
export const SCENE_INK = "#11170f";

export function sceneFont({
	size,
	weight = 800,
}: {
	size: number;
	weight?: number;
}): string {
	return `${weight} ${Math.round(size)}px ${SCENE_FONT_FAMILY}, "Segoe UI", sans-serif`;
}

export function measureWith({
	ctx,
	weight = 800,
}: {
	ctx: SceneContext;
	weight?: number;
}): MeasureText {
	return ({ text, fontSize }) => {
		ctx.font = sceneFont({ size: fontSize, weight });
		return ctx.measureText(text).width;
	};
}

/** Loads the scene font once; canvas text silently falls back without it. */
let fontLoading: Promise<void> | null = null;
let fontSettled = false;
export function loadSceneFont(): Promise<void> {
	if (typeof document === "undefined" || !document.fonts) {
		fontSettled = true;
		return Promise.resolve();
	}
	fontLoading ??= Promise.all(
		[600, 800, 900].map((weight) =>
			document.fonts.load(sceneFont({ size: 40, weight })),
		),
	)
		.then(
			() => undefined,
			() => undefined,
		)
		.then(() => {
			fontSettled = true;
		});
	return fontLoading;
}

/** True once the font loaded (or failed for good): text metrics are final. */
export function isSceneFontSettled(): boolean {
	return fontSettled;
}

export const BACKDROP_PARAM: ParamDefinition = {
	key: "fundo",
	label: "Fundo",
	type: "select",
	default: "escuro",
	options: [
		{ value: "transparente", label: "Transparente (sobre o vídeo)" },
		{ value: "escuro", label: "Escuro" },
		{ value: "claro", label: "Claro" },
	],
};

export const PLACEMENT_PARAM: ParamDefinition = {
	key: "posicao",
	label: "Posição",
	type: "select",
	default: "centro",
	options: [
		{ value: "topo", label: "Topo" },
		{ value: "centro", label: "Centro" },
		{ value: "base", label: "Base" },
	],
};

export const SPEAKER_FRAME_PARAM: ParamDefinition = {
	key: "moldura",
	label: "Pessoa em quadro",
	type: "boolean",
	default: false,
};

/**
 * Set by the speaker-frame command when it keyframed the footage to shrink
 * into the window: the scene then opens its window in step with it. On its
 * own, without those keyframes, it would show an empty canvas around the
 * footage during the move.
 */
export const SPEAKER_FRAME_MOTION_PARAM: ParamDefinition = {
	key: "molduraAnimada",
	label: "Pessoa encolhe para o quadro (precisa dos quadros-chave do vídeo)",
	type: "boolean",
	default: false,
};

export const ACCENT_PARAM: ParamDefinition = {
	key: "cor",
	label: "Cor de destaque",
	type: "color",
	default: SCENE_ACCENT,
};

/** Vertical shift of the subject, as a fraction of the frame height. */
export function placementShift({ placement }: { placement: unknown }): number {
	if (placement === "topo") return -0.2;
	if (placement === "base") return 0.2;
	return 0;
}

export function isDarkBackdrop({ backdrop }: { backdrop: unknown }): boolean {
	return backdrop !== "claro";
}

export function drawBackdrop({
	ctx,
	backdrop,
	accent,
	width,
	height,
	alpha,
	glowX = width / 2,
	glowY = height * 0.46,
}: {
	ctx: SceneContext;
	backdrop: unknown;
	accent: string;
	width: number;
	height: number;
	alpha: number;
	/** Centre of the accent glow, in pixels. Defaults to just above the middle. */
	glowX?: number;
	glowY?: number;
}): void {
	if (backdrop !== "escuro" && backdrop !== "claro") return;
	const dark = backdrop === "escuro";
	ctx.save();
	ctx.globalAlpha = clamp01(alpha);
	const base = ctx.createLinearGradient(0, 0, 0, height);
	base.addColorStop(0, dark ? "#070a08" : "#fbfdf9");
	base.addColorStop(1, dark ? "#121a14" : "#e4ecdd");
	ctx.fillStyle = base;
	ctx.fillRect(0, 0, width, height);

	// One soft pool of the accent colour behind the subject gives depth without
	// competing with it.
	const radius = Math.max(width, height) * 0.62;
	const glow = ctx.createRadialGradient(
		glowX,
		glowY,
		0,
		glowX,
		glowY,
		radius,
	);
	const tint = mixColors({
		from: accent,
		to: dark ? "#000000" : "#ffffff",
		amount: dark ? 0.45 : 0.5,
	});
	glow.addColorStop(0, `${tint}${dark ? "4d" : "59"}`);
	glow.addColorStop(1, `${tint}00`);
	ctx.fillStyle = glow;
	ctx.fillRect(0, 0, width, height);
	ctx.restore();
}

/**
 * Opens the window the speaker shows through and rings it with the accent.
 * Called last, so nothing the scene drew can cover the person.
 */
export function cutSpeakerWindow({
	ctx,
	frame,
	accent,
	width,
	height,
	ringAlpha = 1,
}: {
	ctx: SceneContext;
	frame: SpeakerFrameLayout;
	accent: string;
	width: number;
	height: number;
	/** The ring fades in while the window closes around the speaker. */
	ringAlpha?: number;
}): void {
	const { window, cornerRadius } = frame;
	const border = Math.max(3, Math.min(width, height) * 0.007);
	ctx.save();
	ctx.globalAlpha = 1;
	ctx.globalCompositeOperation = "destination-out";
	ctx.beginPath();
	ctx.roundRect(
		window.x,
		window.y,
		window.width,
		window.height,
		cornerRadius,
	);
	ctx.fillStyle = "#000000";
	ctx.fill();
	ctx.globalCompositeOperation = "source-over";
	// The ring sits just outside the opening so it never eats into the footage.
	ctx.beginPath();
	ctx.roundRect(
		window.x - border / 2,
		window.y - border / 2,
		window.width + border,
		window.height + border,
		cornerRadius + border / 2,
	);
	ctx.lineWidth = border;
	ctx.strokeStyle = accent;
	ctx.globalAlpha = clamp01(ringAlpha);
	ctx.stroke();
	ctx.restore();
}

/** Shown in thumbnails while three.js loads, or when WebGL is unavailable. */
export function drawPlaceholder({
	ctx,
	width,
	height,
	title,
	note,
}: {
	ctx: SceneContext;
	width: number;
	height: number;
	title: string;
	note: string;
}): void {
	const unit = Math.min(width, height);
	const boxWidth = unit * 0.78;
	const boxHeight = unit * 0.34;
	const left = (width - boxWidth) / 2;
	const top = (height - boxHeight) / 2;
	ctx.save();
	ctx.beginPath();
	ctx.roundRect(left, top, boxWidth, boxHeight, unit * 0.05);
	ctx.fillStyle = "#121a14e6";
	ctx.fill();
	ctx.lineWidth = Math.max(2, unit * 0.006);
	ctx.strokeStyle = SCENE_ACCENT;
	ctx.stroke();
	ctx.textAlign = "center";
	ctx.textBaseline = "middle";
	const measure = measureWith({ ctx });
	const titleSize = fitFontSize({
		text: title,
		maxWidth: boxWidth * 0.86,
		max: unit * 0.085,
		min: 10,
		measure,
	});
	ctx.font = sceneFont({ size: titleSize });
	ctx.fillStyle = "#ffffff";
	ctx.fillText(title, width / 2, top + boxHeight * 0.4);
	const noteSize = fitFontSize({
		text: note,
		maxWidth: boxWidth * 0.86,
		max: unit * 0.045,
		min: 8,
		measure: measureWith({ ctx, weight: 600 }),
	});
	ctx.font = sceneFont({ size: noteSize, weight: 600 });
	ctx.fillStyle = "#b7c4b0";
	ctx.fillText(note, width / 2, top + boxHeight * 0.7);
	ctx.restore();
}

/**
 * Labels in a column beside the subject, each tied to its part by a hairline.
 * They are drawn in 2D so the text stays crisp at any camera angle.
 */
export function drawLabelColumn({
	ctx,
	labels,
	columnX,
	maxWidth,
	width,
	height,
	accent,
	dark,
}: {
	ctx: SceneContext;
	labels: SceneLabel[];
	columnX: number;
	maxWidth: number;
	width: number;
	height: number;
	accent: string;
	dark: boolean;
}): void {
	const visible = labels.filter((label) => label.alpha > 0.01);
	if (visible.length === 0) return;

	const unit = Math.min(width, height);
	const measure = measureWith({ ctx });
	const paddingX = unit * 0.026;
	// One size for the whole column, set by its longest label.
	const fontSize = Math.min(
		...visible.map((label) =>
			fitFontSize({
				text: label.text,
				maxWidth: maxWidth - paddingX * 2,
				max: unit * 0.04,
				min: unit * 0.022,
				measure,
			}),
		),
	);
	const pillHeight = fontSize * 1.9;
	const minGap = pillHeight * 1.12;

	// Keep each label level with its part, then push neighbours apart so no two
	// pills touch.
	const ordered = visible
		.map((label) => ({ label, y: label.anchorY }))
		.sort((a, b) => a.y - b.y);
	for (let index = 1; index < ordered.length; index++) {
		ordered[index].y = Math.max(ordered[index].y, ordered[index - 1].y + minGap);
	}
	const overflow = (ordered.at(-1)?.y ?? 0) + pillHeight / 2 - height * 0.96;
	if (overflow > 0) {
		for (const entry of ordered) entry.y -= overflow;
	}

	ctx.save();
	ctx.textBaseline = "middle";
	ctx.textAlign = "left";
	for (const { label, y } of ordered) {
		const surface = label.accent ? accent : dark ? "#18211a" : "#ffffff";
		const ink = readableInk({ background: surface });
		ctx.font = sceneFont({ size: fontSize });
		const textWidth = Math.min(
			ctx.measureText(label.text).width,
			maxWidth - paddingX * 2,
		);
		const pillWidth = textWidth + paddingX * 2;
		const slide = (1 - label.alpha) * unit * 0.03;
		const left = columnX + slide;

		ctx.globalAlpha = clamp01(label.alpha);
		ctx.strokeStyle = dark ? "#ffffff88" : "#11170f66";
		ctx.lineWidth = Math.max(1.5, unit * 0.003);
		ctx.beginPath();
		ctx.moveTo(label.anchorX, label.anchorY);
		ctx.lineTo(left - unit * 0.012, y);
		ctx.stroke();
		ctx.beginPath();
		ctx.arc(label.anchorX, label.anchorY, unit * 0.007, 0, Math.PI * 2);
		ctx.fillStyle = accent;
		ctx.fill();

		ctx.beginPath();
		ctx.roundRect(left, y - pillHeight / 2, pillWidth, pillHeight, pillHeight / 2);
		ctx.fillStyle = surface;
		ctx.fill();
		if (!label.accent) {
			ctx.strokeStyle = dark ? "#ffffff2e" : "#11170f1f";
			ctx.lineWidth = Math.max(1, unit * 0.002);
			ctx.stroke();
		}
		ctx.fillStyle = ink;
		ctx.fillText(label.text, left + paddingX, y + fontSize * 0.04, textWidth);
	}
	ctx.restore();
}
