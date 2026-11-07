import type { ParamDefinition, ParamValues } from "@/params";

export const DEFAULT_GRAPHIC_SOURCE_SIZE = 512;

export interface GraphicRenderContext {
	ctx: CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D;
	params: ParamValues;
	width: number;
	height: number;
	/** Seconds since the element started. Shapes ignore it; scenes are a pure function of it. */
	time: number;
	/** Element duration in seconds. */
	duration: number;
}

export interface GraphicDefinition {
	id: string;
	name: string;
	keywords: string[];
	params: ParamDefinition[];
	/** "scene" marks a programmed, time-driven composition (see `@/scenes`). */
	kind?: "shape" | "scene";
	description?: string;
	/** "canvas" renders at the project canvas size instead of the 512px square. */
	source?: "square" | "canvas";
	/** Re-render on every frame, with `time` in the cache key. */
	timeDriven?: boolean;
	/** Second shown in thumbnails and pickers, where there is no playhead. */
	previewTime?: number;
	defaultDurationSeconds?: number;
	/** Number params holding a scene-relative second, and text params holding a beat list. */
	timeParams?: string[];
	/**
	 * The scene has a `posicao` param and should sit clear of the speaker's
	 * face: when the caller does not choose, the position is picked from where
	 * the face is.
	 */
	avoidsFace?: boolean;
	/** Loads fonts and lazy modules. Rendering before it settles draws a placeholder. */
	prepare?(): Promise<void>;
	isReady?(): boolean;
	render(context: GraphicRenderContext): void;
}

export interface GraphicInstance {
	definitionId: string;
	params: ParamValues;
}
