import type { GraphicDefinition } from "@/graphics/types";
import type { ParamDefinition, ParamValues } from "@/params";
import {
	ACCENT_PARAM,
	BACKDROP_PARAM,
	PLACEMENT_PARAM,
	SCENE_ACCENT,
	SPEAKER_FRAME_MOTION_PARAM,
	SPEAKER_FRAME_PARAM,
	cutSpeakerWindow,
	drawBackdrop,
	drawPlaceholder,
	isDarkBackdrop,
	loadSceneFont,
	placementShift,
	type SceneContext,
} from "./draw";
import { sceneEnvelope } from "./engine";
import {
	frameAmount,
	frameAtAmount,
	resolveSceneLayout,
} from "./speaker-frame";
import {
	getBuiltScene,
	getThreeKit,
	loadThreeKit,
	renderBuiltScene,
	type BuiltScene,
	type SceneLabel,
	type ThreeKit,
} from "./three-stage";

export interface ThreeSceneSpec {
	id: string;
	name: string;
	description: string;
	keywords: string[];
	/** Scene-specific params. Accent, backdrop, placement and frame are appended. */
	params: ParamDefinition[];
	timeParams: string[];
	defaultDurationSeconds: number;
	previewTime: number;
	build(input: { kit: ThreeKit; params: ParamValues }): BuiltScene;
	drawOverlay?(input: {
		ctx: SceneContext;
		labels: SceneLabel[];
		params: ParamValues;
		width: number;
		height: number;
		accent: string;
		dark: boolean;
	}): void;
}

/**
 * Wraps a three.js scene as a time-driven graphic: it is placed, trimmed,
 * masked and exported like any other graphic clip, and every frame is drawn
 * from `(params, time)` alone.
 */
export function defineThreeScene(spec: ThreeSceneSpec): GraphicDefinition {
	const sceneParams = [
		...spec.params,
		ACCENT_PARAM,
		BACKDROP_PARAM,
		PLACEMENT_PARAM,
		SPEAKER_FRAME_PARAM,
		SPEAKER_FRAME_MOTION_PARAM,
	];
	const paramKeys = sceneParams.map((param) => param.key);
	return {
		id: spec.id,
		name: spec.name,
		description: spec.description,
		keywords: spec.keywords,
		params: sceneParams,
		kind: "scene",
		source: "canvas",
		timeDriven: true,
		timeParams: spec.timeParams,
		defaultDurationSeconds: spec.defaultDurationSeconds,
		previewTime: spec.previewTime,
		prepare: () =>
			Promise.all([loadThreeKit(), loadSceneFont()]).then(() => undefined),
		isReady: () => getThreeKit() !== null,
		render({ ctx, params, width, height, time, duration }) {
			ctx.clearRect(0, 0, width, height);
			const kit = getThreeKit();
			if (!kit) {
				drawPlaceholder({
					ctx,
					width,
					height,
					title: spec.name,
					note: "Carregando cena 3D…",
				});
				return;
			}

			const sceneDuration =
				duration > 0 ? duration : spec.defaultDurationSeconds;
			const alpha = sceneEnvelope({ time, duration: sceneDuration });
			const accent = String(params.cor ?? SCENE_ACCENT);
			const layout = resolveSceneLayout({
				speakerFrame: params.moldura === true,
				placementShiftY: placementShift({ placement: params.posicao }),
				width,
				height,
			});
			// The frame needs something to cut the window out of, so it always has
			// a backdrop, and that backdrop cuts in and out with the clip: fading it
			// would show the resized footage through a half-drawn frame.
			const backdrop =
				layout.frame && params.fundo !== "claro" ? "escuro" : params.fundo;
			const dark = isDarkBackdrop({ backdrop });
			drawBackdrop({
				ctx,
				backdrop,
				accent,
				width,
				height,
				alpha: layout.frame ? 1 : alpha,
				glowX: (0.5 + layout.shiftX) * width,
				glowY: (0.46 + layout.shiftY) * height,
			});

			// `params` also carries the clip's transform and opacity. Keying on the
			// scene's own params keeps a drag or a zoom from rebuilding the meshes.
			const built = getBuiltScene({
				key: JSON.stringify([
					spec.id,
					paramKeys.map((key) => params[key] ?? null),
				]),
				build: () => spec.build({ kit, params }),
			});
			const frame = renderBuiltScene({
				kit,
				built,
				input: { time, duration: sceneDuration, width, height, layout },
			});
			if (!frame) {
				drawPlaceholder({
					ctx,
					width,
					height,
					title: spec.name,
					note: "3D indisponível neste navegador",
				});
				return;
			}

			ctx.save();
			ctx.globalAlpha = alpha;
			ctx.drawImage(frame.canvas, 0, 0, width, height);
			ctx.restore();

			spec.drawOverlay?.({
				ctx,
				labels: frame.labels.map((label) => ({
					...label,
					alpha: label.alpha * alpha,
				})),
				params,
				width,
				height,
				accent,
				dark,
			});

			if (layout.frame) {
				// With the footage keyframed to shrink in, the window opens from the
				// whole canvas in step with it, so nothing pops.
				const amount =
					params.molduraAnimada === true
						? frameAmount({ time, duration: sceneDuration })
						: 1;
				cutSpeakerWindow({
					ctx,
					frame: frameAtAmount({ frame: layout.frame, amount, width, height }),
					accent,
					width,
					height,
					ringAlpha: amount,
				});
			}
		},
	};
}
