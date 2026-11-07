/**
 * The "agency finish": what the agent adds on top of a cut and its captions with
 * the programmed scenes, the measured clean-up and the automatic check. Shared
 * by the guided intake (presets, templates, prompt shortcuts) so the three
 * ways of asking say the same thing.
 *
 * Wording note: "respiros" and "hesitações" ask for the thorough clean-up,
 * which is wanted here; words about framing ("posição", "zoom", "enquadrar")
 * read as permission to move the footage and are deliberately absent.
 */

export type FinishOption =
	| "tight"
	| "lettering"
	| "scene3d"
	| "behind"
	| "zoom"
	| "sfx"
	| "verify";

export const FINISH_OPTIONS: Array<{
	id: FinishOption;
	label: string;
	detail: string;
}> = [
	{
		id: "tight",
		label: "Tirar pausas e ééé",
		detail: "Nenhuma pausa de 0,25 s ou mais; hesitações saem pela onda do áudio.",
	},
	{
		id: "lettering",
		label: "Lettering nas frases fortes",
		detail: "2 ou 3 expressões grandes, cada palavra quando é dita, fora do rosto.",
	},
	{
		id: "scene3d",
		label: "Cena 3D quando houver lista",
		detail: "Itens da fala em 3D, com você num quadro. Só se a fala enumerar algo.",
	},
	{
		id: "behind",
		label: "Palavra atrás de você",
		detail: "Uma palavra forte, grande, passando por trás da cabeça.",
	},
	{
		id: "zoom",
		label: "Zoom de ênfase no rosto",
		detail: "A câmera aproxima no rosto nas palavras fortes e volta, sem cortar a cabeça.",
	},
	{
		id: "sfx",
		label: "Efeitos sonoros no ritmo",
		detail: "Um som curto em cada entrada, com o pico na palavra.",
	},
	{
		id: "verify",
		label: "Conferir antes de entregar",
		detail: "Mede pausas, texto no rosto, área segura e sons colados, e corrige.",
	},
];

/** After a preset cut: the cut and the captions are their own options there. */
export const PRESET_FINISH: FinishOption[] = [
	"lettering",
	"scene3d",
	"behind",
	"zoom",
	"sfx",
	"verify",
];
export const PRESET_FINISH_DEFAULT: FinishOption[] = [
	"lettering",
	"scene3d",
	"zoom",
	"sfx",
	"verify",
];

/**
 * After a complete template: the theme already brings its own titles, emphasis
 * zooms and sounds, so lettering, zooms and extra sounds would pile on top.
 */
export const TEMPLATE_FINISH: FinishOption[] = [
	"scene3d",
	"behind",
	"verify",
];
export const TEMPLATE_FINISH_DEFAULT: FinishOption[] = ["verify"];

const HEX_COLOR = /^#[\da-f]{6}$/i;

/**
 * One instruction per chosen option, in the order the work has to happen.
 * `accent` is the theme colour the scenes should take; `afterTemplate` words
 * the clean-up as a pass over an edit that already has captions.
 */
export function finishInstructions({
	enabled,
	accent,
	afterTemplate = false,
}: {
	enabled: ReadonlySet<FinishOption>;
	accent?: string;
	afterTemplate?: boolean;
}): string[] {
	const color =
		accent && HEX_COLOR.test(accent) ? ` Use cor "${accent}" na cena.` : "";
	const scenes =
		enabled.has("lettering") || enabled.has("scene3d") || enabled.has("behind");
	const lines: string[] = [];
	if (enabled.has("tight")) {
		lines.push(
			"Tire as pausas de 0,25 s ou mais, os respiros e as hesitações (ééé, ããã): analyze_audio na faixa da voz com mode pauses_breaths_and_fillers e a transcrição, depois apply_audio_cleanup com includePossibleBreaths e includePossibleFillers, uma vez só." +
				(afterTemplate && scenes
					? " Depois desses cortes, transcreva de novo com tempo de palavra antes de adicionar qualquer cena: os tempos antigos deixam de valer."
					: ""),
		);
	}
	if (enabled.has("lettering")) {
		lines.push(
			`Coloque 2 ou 3 letterings (add_scene com sceneId scene-lettering) nas expressões mais fortes da fala: 1 a 4 palavras da própria fala, em uma linha, com o destaque entre asteriscos e timesSeconds.tempos com um tempo por palavra tirado da transcrição final. Deixe a cena escolher o lugar pelo rosto.${color}`,
		);
	}
	if (enabled.has("scene3d")) {
		lines.push(
			`Se a fala enumerar itens, passos ou partes, adicione UMA cena 3D (leia list_scenes e escolha camadas, carrossel ou celular) com frameSpeaker:true, itens curtos com as palavras da própria fala e cada item no tempo da palavra que o chama.${afterTemplate ? " Escolha um trecho em que o tema não colocou painel nem movimento." : ""} Se a fala não enumerar nada, não adicione cena.${color}`,
		);
	}
	if (enabled.has("behind")) {
		lines.push(
			`Em UMA palavra forte e larga da fala, use add_scene com sceneId scene-lettering e behindSpeaker:true: uma palavra só, de 2 a 5 s, com o tempo dela em timesSeconds.tempos.${color}`,
		);
	}
	if (enabled.has("zoom")) {
		lines.push(
			"Escolha de 2 a 5 palavras fortes por minuto de fala (o gancho, a virada, um número, a chamada final) e use add_emphasis_zoom com atSeconds no começo de cada uma, tirado da transcrição final. Nunca em intervalos fixos e nunca fora de uma palavra que pede ênfase.",
		);
	}
	if (enabled.has("sfx")) {
		lines.push(
			"Ponha um efeito sonoro curto em cada lettering e em cada item da cena: list_sound_effects, depois add_sound_effect com peakSeconds no tempo da palavra, com pelo menos 0,65 s entre um som e outro.",
		);
	}
	if (enabled.has("verify")) {
		lines.push(
			"Por último rode verify_timeline, corrija o que ele acusar (pausas, texto sobre o rosto, texto fora da área segura, sons colados, cenas sobrepostas) e rode de novo. Diga o que ainda sobrou.",
		);
	}
	return lines;
}

/** Ready-made requests for the free-text mode. */
export const PROMPT_IDEAS: Array<{ label: string; prompt: string }> = [
	{
		label: "Acabamento de agência",
		prompt: [
			"Capricha neste vídeo com acabamento de agência, nesta ordem:",
			"",
			"1. Transcreva a voz com tempo de palavra, tire os respiros, as pausas e os ééé (hesitações) e transcreva de novo.",
			"2. Crie legenda editável, até 3 palavras por vez, fora do rosto.",
			...finishInstructions({
				enabled: new Set<FinishOption>(["lettering", "scene3d", "behind", "sfx", "verify"]),
			}).map((line, index) => `${index + 3}. ${line}`),
			"",
			"Não exporte. No fim, me diga o que fez, o que a conferência apontou e o que ficou pendente.",
		].join("\n"),
	},
	{
		label: "Corte seco, sem pausas nem ééé",
		prompt:
			"Deixe a fala enxuta: transcreva com tempo de palavra, tire os respiros, as pausas de 0,25 s ou mais e as hesitações (ééé), sem morder o fim de nenhuma palavra. Transcreva de novo e crie legenda editável, até 3 palavras por vez. Rode verify_timeline no fim e me diga quantos segundos saíram. Não exporte.",
	},
	{
		label: "Lista em 3D com você no quadro",
		prompt: [
			"Tire os respiros, as pausas e as hesitações (ééé), transcreva de novo e crie legenda editável.",
			...finishInstructions({
				enabled: new Set<FinishOption>(["scene3d", "sfx", "verify"]),
			}),
			"Não exporte.",
		].join("\n"),
	},
	{
		label: "Corte curto de até 60 s",
		prompt:
			"Transforme em um corte curto de até 60 s: abra com o trecho mais forte, tire os respiros, as pausas e as hesitações (ééé), legenda editável e a chamada final que já está na fala. Rode verify_timeline no fim. Não exporte.",
	},
];
