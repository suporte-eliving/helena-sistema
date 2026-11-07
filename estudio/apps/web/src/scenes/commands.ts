import { graphicsRegistry, registerDefaultGraphics } from "@/graphics";
import type { GraphicDefinition } from "@/graphics/types";
import { coerceParamValue, type ParamValues } from "@/params";
import type { CreateGraphicElement } from "@/timeline";
import { buildGraphicElement } from "@/timeline/element-utils";
import { mediaTimeFromSeconds } from "@/wasm";
import { formatBeats } from "./engine";
import { parseLettering } from "./lettering";

export interface AddSceneInput {
	sceneId: string;
	startSeconds: number;
	durationSeconds: number;
	params?: Record<string, number | string | boolean>;
	timesSeconds?: Record<string, number | number[]>;
	frameSpeaker?: boolean;
	behindSpeaker?: boolean;
}

const LETTERING_SCENE_ID = "scene-lettering";
/** Behind the head only a large, short word still reads. */
const MAX_WORDS_BEHIND_SPEAKER = 2;

/**
 * What the lettering needs to land on the speech: one line of text, one time
 * per word, and a short word when it goes behind the speaker.
 */
function checkLettering({
	input,
	params,
}: {
	input: AddSceneInput;
	params: ParamValues;
}): void {
	if (typeof params.texto === "string") {
		// A line break is the scene's job: it wraps by width.
		params.texto = params.texto.replace(/\s+/g, " ").trim();
	}
	const words = parseLettering({ text: params.texto }).length;
	const times = input.timesSeconds?.tempos;
	const given = times === undefined ? 0 : Array.isArray(times) ? times.length : 1;
	if (given > 0 && words > 0 && given !== words) {
		throw new Error(
			`timesSeconds.tempos needs one time per word of texto: texto has ${words} word(s), ${given} time(s) were given. Use the start of each word from the transcript.`,
		);
	}
	if (input.behindSpeaker && words > MAX_WORDS_BEHIND_SPEAKER) {
		throw new Error(
			`behindSpeaker reads with one or two words: the head covers the rest. texto has ${words} words; shorten it to the strongest word or place it without behindSpeaker.`,
		);
	}
}

function getScenes(): GraphicDefinition[] {
	registerDefaultGraphics();
	return graphicsRegistry
		.getAll()
		.filter((definition) => definition.kind === "scene");
}

/** Catalogue for agents: what each scene shows and which params drive it. */
export function listScenes() {
	return getScenes().map((definition) => ({
		sceneId: definition.id,
		name: definition.name,
		description: definition.description ?? "",
		defaultDurationSeconds: definition.defaultDurationSeconds ?? 5,
		timeParams: definition.timeParams ?? [],
		params: definition.params.map((param) => ({
			key: param.key,
			label: param.label,
			type: param.type,
			default: param.default,
			...(param.type === "number" && { min: param.min, max: param.max }),
			...(param.type === "select" && {
				options: param.options.map((option) => option.value),
			}),
		})),
	}));
}

/**
 * Validates an agent's request against the scene's own param definitions and
 * converts timeline seconds into the scene-relative seconds the scene stores.
 * Throws with a message the agent can act on; nothing is inserted on failure.
 */
export function buildSceneElement({
	input,
}: {
	input: AddSceneInput;
}): CreateGraphicElement {
	const definition = getScenes().find((scene) => scene.id === input.sceneId);
	if (!definition) {
		throw new Error(
			"Unknown sceneId. Read list_scenes and use one of its sceneIds.",
		);
	}

	const params: ParamValues = {};
	for (const [key, value] of Object.entries(input.params ?? {})) {
		const param = definition.params.find((candidate) => candidate.key === key);
		if (!param) throw new Error(`Unknown scene parameter: ${key}`);
		const normalized = coerceParamValue({ param, value });
		if (
			normalized === null ||
			(param.type === "color" &&
				!/^#[\da-f]{6}$/i.test(String(value)))
		) {
			throw new Error(`Invalid value for scene parameter: ${key}`);
		}
		params[key] = normalized;
	}

	if (definition.id === LETTERING_SCENE_ID) checkLettering({ input, params });

	const sceneEnd = input.startSeconds + input.durationSeconds;
	for (const [key, value] of Object.entries(input.timesSeconds ?? {})) {
		const param = definition.params.find((candidate) => candidate.key === key);
		if (!param || !definition.timeParams?.includes(key)) {
			throw new Error(
				`${key} is not a time parameter of this scene. Time parameters: ${(definition.timeParams ?? []).join(", ") || "none"}.`,
			);
		}
		const times = Array.isArray(value) ? value : [value];
		for (const time of times) {
			if (time < input.startSeconds || time > sceneEnd) {
				throw new Error(
					`timesSeconds.${key} must fall inside the scene (${input.startSeconds}s to ${sceneEnd}s on the timeline).`,
				);
			}
		}
		const relative = times.map((time) => time - input.startSeconds);
		if (param.type === "number") {
			if (Array.isArray(value)) {
				throw new Error(`timesSeconds.${key} takes a single time.`);
			}
			params[key] = Math.round(relative[0] * 1000) / 1000;
		} else {
			params[key] = formatBeats({ beats: relative });
		}
	}

	if (input.frameSpeaker) {
		if (!definition.params.some((param) => param.key === "moldura")) {
			throw new Error(
				"This scene is drawn over the footage and has no speaker frame. Call it without frameSpeaker.",
			);
		}
		params.moldura = true;
	}

	return {
		...buildGraphicElement({
			definitionId: definition.id,
			name: definition.name,
			startTime: mediaTimeFromSeconds({ seconds: input.startSeconds }),
			params,
		}),
		duration: mediaTimeFromSeconds({ seconds: input.durationSeconds }),
	};
}
