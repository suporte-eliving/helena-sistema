import { createCanvasSurface } from "../canvas-utils";
import { getGraphicDefinition, registerDefaultGraphics } from "@/graphics";
import type { ParamValues } from "@/params";
import {
	VisualNode,
	type ResolvedVisualNodeState,
	type VisualNodeParams,
} from "./visual-node";

export interface GraphicNodeParams extends VisualNodeParams {
	definitionId: string;
	params: ParamValues;
}

export interface ResolvedGraphicNodeState extends ResolvedVisualNodeState {
	resolvedParams: ParamValues;
	sourceWidth: number;
	sourceHeight: number;
	/** Seconds since the element started, and its duration in seconds. */
	timeSeconds: number;
	durationSeconds: number;
}

export interface GraphicSource {
	canvas: OffscreenCanvas;
	/** Set when the canvas object is reused across frames, so uploads key on content. */
	version?: string;
}

export class GraphicNode extends VisualNode<
	GraphicNodeParams,
	ResolvedGraphicNodeState
> {
	private cachedKey: string | null = null;
	private cachedSource: OffscreenCanvas | null = null;
	private cachedContext: OffscreenCanvasRenderingContext2D | null = null;

	constructor(params: GraphicNodeParams) {
		super(params);
		registerDefaultGraphics();
	}

	getSource({
		resolved,
	}: {
		resolved: ResolvedGraphicNodeState;
	}): GraphicSource {
		const definition = getGraphicDefinition({
			definitionId: this.params.definitionId,
		});
		const { resolvedParams, sourceWidth, sourceHeight } = resolved;
		const timeDriven = Boolean(definition.timeDriven);
		const cacheKey = JSON.stringify({
			definitionId: this.params.definitionId,
			params: resolvedParams,
			size: [sourceWidth, sourceHeight],
			...(timeDriven && {
				time: resolved.timeSeconds,
				duration: resolved.durationSeconds,
				// A scene draws a placeholder until its modules load.
				ready: definition.isReady?.() ?? true,
			}),
		});
		if (this.cachedSource && this.cachedKey === cacheKey) {
			return {
				canvas: this.cachedSource,
				version: timeDriven ? cacheKey : undefined,
			};
		}

		// Time-driven sources redraw every frame: reuse one surface instead of
		// allocating a canvas-sized buffer per frame.
		const reusable =
			timeDriven &&
			this.cachedSource &&
			this.cachedContext &&
			this.cachedSource.width === sourceWidth &&
			this.cachedSource.height === sourceHeight;
		let canvas: OffscreenCanvas;
		let context: OffscreenCanvasRenderingContext2D;
		if (reusable && this.cachedSource && this.cachedContext) {
			canvas = this.cachedSource;
			context = this.cachedContext;
			context.setTransform(1, 0, 0, 1, 0, 0);
			context.globalAlpha = 1;
			context.globalCompositeOperation = "source-over";
			context.clearRect(0, 0, sourceWidth, sourceHeight);
		} else {
			({ canvas, context } = createCanvasSurface({
				width: sourceWidth,
				height: sourceHeight,
			}));
		}

		definition.render({
			ctx: context,
			params: resolvedParams,
			width: sourceWidth,
			height: sourceHeight,
			time: resolved.timeSeconds,
			duration: resolved.durationSeconds,
		});

		this.cachedKey = cacheKey;
		this.cachedSource = canvas;
		this.cachedContext = context;
		return { canvas, version: timeDriven ? cacheKey : undefined };
	}
}
