import { SPLIT_LAYOUTS } from "./split-layouts";

/**
 * The decisions a split screen needs, kept apart on purpose:
 *
 * - who LEADS the edit (the main file) decides the transcript, the captions and the
 *   length of the scene;
 * - where each file APPEARS is only a position, so swapping never changes who leads;
 * - who is HEARD follows the file, not the area.
 *
 * "Lado a lado" has no top or bottom, which is why none of this is written as
 * "the one on top".
 */

export type SplitCanvasId = "9:16" | "4:5" | "1:1";
export type SplitAudio = "main" | "main-support" | "both" | "none";
export type SplitDivider = "none" | "line" | "shadow";

export interface SplitSettings {
	layoutId: string;
	canvasId: SplitCanvasId;
	/** The main file goes to area 2 instead of area 1. It still leads the edit. */
	swapped: boolean;
	audio: SplitAudio;
	divider: SplitDivider;
	/** When the support is shorter than the main, repeat it instead of leaving a hole. */
	repeatSupport: boolean;
}

export const SPLIT_CANVASES: Array<{
	id: SplitCanvasId;
	label: string;
	size: { width: number; height: number };
}> = [
	{ id: "9:16", label: "9:16", size: { width: 1080, height: 1920 } },
	{ id: "4:5", label: "4:5", size: { width: 1080, height: 1350 } },
	{ id: "1:1", label: "1:1", size: { width: 1080, height: 1080 } },
];

export function canvasSizeOf(id: SplitCanvasId) {
	return (
		SPLIT_CANVASES.find((canvas) => canvas.id === id) ?? SPLIT_CANVASES[0]
	).size;
}

export const AUDIO_CHOICES: Array<{
	id: SplitAudio;
	label: string;
	detail: string;
}> = [
	{
		id: "main",
		label: "Só o principal",
		detail: "O apoio entra mudo. Bom quando o apoio é print, demonstração ou b-roll.",
	},
	{
		id: "main-support",
		label: "Principal + apoio reduzido",
		detail: "O apoio entra 10 dB abaixo o tempo todo — não abaixa só quando você fala.",
	},
	{
		id: "both",
		label: "Os dois no mesmo nível",
		detail: "Use quando as duas falas têm o mesmo peso.",
	},
	{ id: "none", label: "Sem áudio", detail: "Nenhum dos dois é ouvido." },
];

export const DIVIDER_CHOICES: Array<{
	id: SplitDivider;
	label: string;
	detail: string;
}> = [
	{ id: "line", label: "Linha fina", detail: "Um traço claro na junção." },
	{ id: "shadow", label: "Sombra suave", detail: "A emenda se dissolve entre as áreas." },
	{ id: "none", label: "Nenhuma", detail: "Corte seco entre as áreas." },
];

/** Reaction keeps the other video audible; b-roll and a photo do not need it. */
export function defaultAudioForLayout(layoutId: string): SplitAudio {
	return layoutId === "reacao-40-60" || layoutId === "meio-a-meio"
		? "main-support"
		: "main";
}

export function defaultSplitSettings(
	layoutId = SPLIT_LAYOUTS[0].id,
): SplitSettings {
	return {
		layoutId,
		canvasId: "9:16",
		swapped: false,
		audio: defaultAudioForLayout(layoutId),
		divider: "line",
		repeatSupport: true,
	};
}

/** Silence: the renderer treats anything at or below -60 dB as zero. */
export const MUTED_DB = -60;
const REDUCED_DB = -10;

/** The volume of each file, in dB, for the chosen audio. Never mixes up the areas. */
export function volumesFor(audio: SplitAudio): { main: number; support: number } {
	switch (audio) {
		case "main":
			return { main: 0, support: MUTED_DB };
		case "main-support":
			return { main: 0, support: REDUCED_DB };
		case "both":
			return { main: 0, support: 0 };
		case "none":
			return { main: MUTED_DB, support: MUTED_DB };
	}
}

/** Where each role sits, which is the only thing "Trocar posições" changes. */
export function slotIndexes(settings: Pick<SplitSettings, "swapped">) {
	return settings.swapped
		? { main: 1 as const, support: 0 as const }
		: { main: 0 as const, support: 1 as const };
}
