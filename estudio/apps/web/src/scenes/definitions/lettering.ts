import { defineCanvasScene } from "../define-canvas";
import {
	ACCENT_PARAM,
	SCENE_ACCENT,
	SCENE_INK,
	measureWith,
	sceneFont,
	type SceneContext,
} from "../draw";
import {
	clamp01,
	easeOutCubic,
	fitFontSize,
	parseBeats,
	progress,
	readableInk,
	resolveItemBeats,
	sceneEnvelope,
} from "../engine";
import {
	layoutLettering,
	parseLettering,
	splitGraphemes,
	type PlacedWord,
} from "../lettering";

const FONT_WEIGHT = 900;
const SUPPORT_WEIGHT = 800;
/** Width the text may use: the platform's safe zone, 800 of 1080 px. */
const SAFE_WIDTH = 0.74;
const SAFE_TOP = 0.13;
const SAFE_BOTTOM = 0.79;
/** A word's letters all land within this long, so it is readable as it is said. */
const WORD_REVEAL_SECONDS = 0.2;
const LETTER_SECONDS = 0.16;
/** Letters may start this much before the word, so eye and ear arrive together. */
const LEAD_SECONDS = 0.05;
const POP_SECONDS = 0.24;
const SUPPORT_DELAY_SECONDS = 0.28;

const BLOCK_CENTER: Record<string, number> = {
	topo: 0.21,
	centro: 0.5,
	base: 0.69,
};

function drawWord({
	ctx,
	word,
	left,
	baseline,
	fontSize,
	start,
	time,
	accent,
	style,
	opacity,
}: {
	ctx: SceneContext;
	word: PlacedWord;
	left: number;
	baseline: number;
	fontSize: number;
	start: number;
	time: number;
	accent: string;
	style: string;
	/** Opacity of the whole block; each letter's own fade multiplies it. */
	opacity: number;
}): void {
	const letters = splitGraphemes({ text: word.text });
	const step = Math.min(
		0.04,
		(WORD_REVEAL_SECONDS - LETTER_SECONDS) / Math.max(1, letters.length - 1),
	);
	const landed = start + step * (letters.length - 1) + LETTER_SECONDS;
	// The emphasised word lands with one small bump: it is the beat of the line.
	const pop = word.emphasis
		? Math.sin(
				Math.PI * progress({ time, start: landed - 0.06, duration: POP_SECONDS }),
			)
		: 0;
	const boxed = style === "faixa" && word.emphasis;

	ctx.save();
	if (pop > 0) {
		const centerX = left + word.width / 2;
		const centerY = baseline - fontSize * 0.36;
		ctx.translate(centerX, centerY);
		ctx.scale(1 + 0.07 * pop, 1 + 0.07 * pop);
		ctx.translate(-centerX, -centerY);
	}

	if (boxed) {
		// The band wipes in from the left under the word it carries.
		const wipe = easeOutCubic(
			progress({ time, start, duration: WORD_REVEAL_SECONDS }),
		);
		if (wipe > 0) {
			const padX = fontSize * 0.16;
			const top = baseline - fontSize * 0.86;
			ctx.beginPath();
			ctx.roundRect(
				left - padX,
				top,
				(word.width + padX * 2) * wipe,
				fontSize * 1.08,
				fontSize * 0.14,
			);
			ctx.globalAlpha = opacity;
			ctx.fillStyle = accent;
			ctx.fill();
		}
	}

	ctx.font = sceneFont({ size: fontSize, weight: FONT_WEIGHT });
	ctx.textAlign = "left";
	ctx.textBaseline = "alphabetic";
	ctx.lineJoin = "round";
	ctx.lineWidth = fontSize * 0.16;
	ctx.strokeStyle = SCENE_INK;
	const fill = boxed
		? readableInk({ background: accent })
		: word.emphasis
			? accent
			: "#ffffff";

	let prefix = "";
	letters.forEach((letter, index) => {
		// Each letter sits where the whole word would put it, kerning included.
		const x = left + ctx.measureText(prefix).width;
		prefix += letter;
		const shown = easeOutCubic(
			progress({ time, start: start + step * index, duration: LETTER_SECONDS }),
		);
		if (shown <= 0) return;
		const y = baseline + (1 - shown) * fontSize * 0.34;
		ctx.globalAlpha = shown * opacity;
		if (!boxed) ctx.strokeText(letter, x, y);
		ctx.fillStyle = fill;
		ctx.fillText(letter, x, y);
	});
	ctx.restore();
}

/**
 * Large text revealed letter by letter, each word on the instant it is spoken.
 * Use it for the one to four expressions that change how the video is read;
 * it is a decision about emphasis, not a second caption.
 */
export const letteringScene = defineCanvasScene({
	id: "scene-lettering",
	name: "Lettering",
	description:
		"Texto grande sobre o vídeo, revelado letra por letra, cada palavra no instante em que é dita. `texto` é o trecho exato da fala (até 8 palavras; 1 a 4 leem melhor), com a parte que manda entre asteriscos: `Uma vez *só*`. `tempos` são os segundos em que cada palavra de `texto` é dita, na ordem. `apoio` é um complemento curto e menor, que só entra depois do texto principal. Sem `posicao`, o texto vai para cima ou para baixo, fora do rosto de quem fala.",
	keywords: ["cena", "lettering", "texto", "título", "frase", "destaque", "tipografia"],
	defaultDurationSeconds: 3,
	previewTime: 1.6,
	timeParams: ["tempos", "apoioEm"],
	avoidsFace: true,
	params: [
		{
			key: "texto",
			label: "Texto (destaque entre *asteriscos*)",
			type: "text",
			default: "Uma vez *só*",
		},
		{
			key: "tempos",
			label: "Tempo de cada palavra (s)",
			type: "text",
			default: "",
		},
		{
			key: "apoio",
			label: "Apoio (opcional)",
			type: "text",
			default: "",
		},
		{
			key: "apoioEm",
			label: "Apoio entra em (s, 0 = depois do texto)",
			type: "number",
			default: 0,
			min: 0,
			max: 600,
			step: 0.01,
		},
		{
			key: "estilo",
			label: "Estilo",
			type: "select",
			default: "bloco",
			options: [
				{ value: "bloco", label: "Bloco (destaque na cor)" },
				{ value: "faixa", label: "Faixa (destaque em tarja)" },
			],
		},
		{
			key: "caixaAlta",
			label: "Caixa alta",
			type: "boolean",
			default: true,
		},
		{
			key: "posicao",
			label: "Posição",
			type: "select",
			default: "topo",
			options: [
				{ value: "topo", label: "Topo" },
				{ value: "centro", label: "Centro" },
				{ value: "base", label: "Base" },
			],
		},
		{
			key: "atras",
			label: "Atrás da pessoa (letra grande na cabeça)",
			type: "boolean",
			default: false,
		},
		{
			key: "limite",
			label: "Limite do rosto (0 = sem limite)",
			type: "number",
			default: 0,
			min: 0,
			max: 1,
			step: 0.001,
		},
		{
			key: "piso",
			label: "Limite de baixo (0 = área segura)",
			type: "number",
			default: 0,
			min: 0,
			max: 1,
			step: 0.001,
		},
		ACCENT_PARAM,
	],
	draw({ ctx, params, width, height, time, duration }) {
		const upper = params.caixaAlta !== false;
		const words = parseLettering({ text: params.texto }).map((word) => ({
			...word,
			text: upper ? word.text.toLocaleUpperCase("pt-BR") : word.text,
		}));
		if (words.length === 0) return;

		const accent = String(params.cor ?? SCENE_ACCENT);
		const style = String(params.estilo ?? "bloco");
		const unit = Math.min(width, height);
		const maxWidth = width * SAFE_WIDTH;
		const measure = measureWith({ ctx, weight: FONT_WEIGHT });
		const support = String(params.apoio ?? "").trim();
		// `limite` is where the speaker's head (top placement) or chin (bottom
		// placement) is, as a fraction of the height: the block shrinks to stay
		// on its side of it.
		const placement = String(params.posicao);
		const limit = Number(params.limite ?? 0);
		// Behind the speaker the word is as large as the frame allows and sits on
		// the top of the head, which then covers the lower part of the letters.
		const behind = params.atras === true;
		// `piso` is the top of whatever sits under the block (the captions): the
		// block stops above it instead of at the edge of the safe zone.
		const floorParam = Number(params.piso ?? 0);
		const floor =
			floorParam > 0 ? Math.min(SAFE_BOTTOM, floorParam) : SAFE_BOTTOM;
		const room = behind
			? Number.POSITIVE_INFINITY
			: limit > 0 && placement === "topo"
				? (limit - SAFE_TOP) * height
				: limit > 0 && placement === "base"
					? Math.max(0, floor - limit) * height
					: Number.POSITIVE_INFINITY;
		const layout = layoutLettering({
			words,
			maxWidth,
			maxLines: behind ? 2 : 3,
			maxFontSize: behind ? Math.max(width, height) * 0.16 : unit * 0.14,
			minFontSize: unit * 0.06,
			// The support line, when there is one, takes about a third of the room.
			maxHeight: room * (support ? 0.7 : 1),
			measure,
		});

		const beats = resolveItemBeats({
			count: words.length,
			beats: parseBeats({ text: params.tempos }),
			duration,
			firstAt: 0.1,
			tail: 1.2,
		});

		const supportMeasure = measureWith({ ctx, weight: SUPPORT_WEIGHT });
		const supportSize = support
			? fitFontSize({
					text: support,
					maxWidth,
					max: layout.fontSize * 0.44,
					min: unit * 0.032,
					measure: supportMeasure,
				})
			: 0;
		const supportGap = support ? layout.fontSize * 0.22 : 0;
		const blockHeight = layout.height + supportGap + supportSize * 1.2;

		// Keep the whole block inside the safe zone whatever the placement.
		const wanted = BLOCK_CENTER[placement] ?? BLOCK_CENTER.topo;
		const highest = height * SAFE_TOP + blockHeight / 2;
		const lowest = height * floor - blockHeight / 2;
		// Behind the speaker, the head covers about the lower third of the last
		// line: enough to read as depth, little enough to still read the word.
		const beside = behind
			? height * (limit > 0 ? limit : 0.26) +
				layout.lineHeight * 0.35 -
				blockHeight / 2
			: limit > 0 && placement === "topo"
				? Math.min(height * wanted, limit * height - blockHeight / 2)
				: limit > 0 && placement === "base"
					? Math.max(height * wanted, limit * height + blockHeight / 2)
					: height * wanted;
		// The safe zone wins over the face limit: text never leaves the frame.
		const centerY = Math.min(lowest, Math.max(highest, beside));
		const top = centerY - blockHeight / 2;
		const left = (width - layout.width) / 2;

		const alpha = sceneEnvelope({ time, duration, fadeIn: 0, fadeOut: 0.22 });
		// On the way out the block drifts up a little as it fades.
		const leaving = 1 - alpha;
		ctx.save();
		ctx.translate(0, -leaving * layout.fontSize * 0.25);
		layout.lines.forEach((line, lineIndex) => {
			const baseline =
				top + lineIndex * layout.lineHeight + layout.fontSize * 0.86;
			for (const word of line) {
				drawWord({
					ctx,
					word,
					left: left + word.x,
					baseline,
					fontSize: layout.fontSize,
					start: Math.max(0, beats[word.index] - LEAD_SECONDS),
					time,
					accent,
					style,
					opacity: alpha,
				});
			}
		});

		if (support) {
			const mainLanded = Math.max(...beats) + WORD_REVEAL_SECONDS;
			const supplied = Number(params.apoioEm ?? 0);
			// The support never arrives before the main text has finished.
			const supportAt =
				supplied > 0
					? Math.max(supplied, mainLanded)
					: mainLanded + SUPPORT_DELAY_SECONDS;
			const shown = easeOutCubic(
				progress({ time, start: supportAt, duration: 0.26 }),
			);
			if (shown > 0) {
				ctx.globalAlpha = clamp01(alpha * shown);
				ctx.font = sceneFont({ size: supportSize, weight: SUPPORT_WEIGHT });
				ctx.textAlign = "center";
				ctx.textBaseline = "alphabetic";
				ctx.lineJoin = "round";
				ctx.lineWidth = supportSize * 0.2;
				ctx.strokeStyle = SCENE_INK;
				const y =
					top +
					layout.height +
					supportGap +
					supportSize +
					(1 - shown) * supportSize * 0.5;
				ctx.strokeText(support, width / 2, y);
				ctx.fillStyle = "#ffffff";
				ctx.fillText(support, width / 2, y);
			}
		}
		ctx.restore();
	},
});

