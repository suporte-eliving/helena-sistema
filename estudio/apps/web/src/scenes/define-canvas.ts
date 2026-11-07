import type { GraphicDefinition } from "@/graphics/types";
import type { ParamDefinition, ParamValues } from "@/params";
import {
	isSceneFontSettled,
	loadSceneFont,
	type SceneContext,
} from "./draw";

export interface CanvasSceneSpec {
	id: string;
	name: string;
	description: string;
	keywords: string[];
	params: ParamDefinition[];
	timeParams: string[];
	defaultDurationSeconds: number;
	previewTime: number;
	/** The scene picks top or bottom by where the speaker's face is, unless told. */
	avoidsFace?: boolean;
	draw(input: {
		ctx: SceneContext;
		params: ParamValues;
		width: number;
		height: number;
		time: number;
		duration: number;
	}): void;
}

/**
 * Wraps a 2D drawing as a time-driven graphic. Like the 3D scenes, every frame
 * comes from `(params, time)` alone; unlike them it needs no WebGL, only the
 * scene font.
 */
export function defineCanvasScene(spec: CanvasSceneSpec): GraphicDefinition {
	return {
		id: spec.id,
		name: spec.name,
		description: spec.description,
		keywords: spec.keywords,
		params: spec.params,
		kind: "scene",
		source: "canvas",
		timeDriven: true,
		timeParams: spec.timeParams,
		defaultDurationSeconds: spec.defaultDurationSeconds,
		previewTime: spec.previewTime,
		avoidsFace: spec.avoidsFace,
		prepare: loadSceneFont,
		// Before the font settles the text would be measured with a fallback and
		// jump once it arrives; a thumbnail drawn then is not cached.
		isReady: isSceneFontSettled,
		render({ ctx, params, width, height, time, duration }) {
			ctx.clearRect(0, 0, width, height);
			spec.draw({
				ctx,
				params,
				width,
				height,
				time,
				duration: duration > 0 ? duration : spec.defaultDurationSeconds,
			});
		},
	};
}
