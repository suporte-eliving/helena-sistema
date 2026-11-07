import { defineThreeScene } from "../define";
import {
	SCENE_ACCENT,
	SCENE_INK,
	measureWith,
	sceneFont,
	type SceneContext,
} from "../draw";
import {
	beatsStarted,
	easeInOutCubic,
	easeOutBack,
	easeOutCubic,
	fitFontSize,
	lerp,
	parseBeats,
	parseItems,
	progress,
	readableInk,
	resolveItemBeats,
	wrapText,
} from "../engine";
import {
	createStageScene,
	disposeScene,
	fitDistance,
	orbitCamera,
	shiftView,
} from "../three-stage";

const BODY_WIDTH = 2.15;
const BODY_HEIGHT = 4.4;
const BODY_DEPTH = 0.24;
const SCREEN_WIDTH = 1.95;
const SCREEN_HEIGHT = 4.2;
const SCREEN_PIXELS_WIDTH = 600;
const SCREEN_PIXELS_HEIGHT = Math.round(
	(SCREEN_PIXELS_WIDTH * SCREEN_HEIGHT) / SCREEN_WIDTH,
);
const PHONE_CENTER_Y = 2.75;
const FIELD_OF_VIEW = 28;
const YAW_FROM = -24;
const YAW_TO = 16;

function drawScreen({
	ctx,
	title,
	items,
	beats,
	time,
	accent,
}: {
	ctx: SceneContext;
	title: string;
	items: string[];
	beats: number[];
	time: number;
	accent: string;
}): void {
	const width = SCREEN_PIXELS_WIDTH;
	const height = SCREEN_PIXELS_HEIGHT;
	const padding = width * 0.075;
	const ink = SCENE_INK;

	ctx.clearRect(0, 0, width, height);
	ctx.save();
	ctx.beginPath();
	ctx.roundRect(0, 0, width, height, width * 0.11);
	ctx.clip();
	ctx.fillStyle = "#f6faf3";
	ctx.fillRect(0, 0, width, height);

	// Camera island.
	ctx.beginPath();
	ctx.roundRect(width * 0.36, height * 0.022, width * 0.28, height * 0.026, 999);
	ctx.fillStyle = ink;
	ctx.fill();

	const measure = measureWith({ ctx, weight: 900 });
	const maxWidth = width - padding * 2;
	const titleSize = fitFontSize({
		text: title,
		maxWidth,
		max: width * 0.12,
		min: width * 0.06,
		measure,
	});
	const titleLines = wrapText({
		text: title,
		maxWidth,
		maxLines: 2,
		fontSize: titleSize,
		measure,
	});
	ctx.font = sceneFont({ size: titleSize, weight: 900 });
	ctx.fillStyle = ink;
	ctx.textAlign = "left";
	ctx.textBaseline = "alphabetic";
	let cursor = height * 0.115;
	for (const line of titleLines) {
		cursor += titleSize * 1.1;
		ctx.fillText(line, padding, cursor, maxWidth);
	}

	// Progress bar: how many items have been said so far.
	const started = beatsStarted({ beats, time });
	const barTop = cursor + height * 0.03;
	const barHeight = height * 0.012;
	ctx.beginPath();
	ctx.roundRect(padding, barTop, maxWidth, barHeight, barHeight);
	ctx.fillStyle = "#dbe5d3";
	ctx.fill();
	let filled = 0;
	items.forEach((_, index) => {
		filled += easeOutCubic(
			progress({ time, start: beats[index], duration: 0.4 }),
		);
	});
	if (filled > 0) {
		ctx.beginPath();
		ctx.roundRect(
			padding,
			barTop,
			maxWidth * (filled / Math.max(1, items.length)),
			barHeight,
			barHeight,
		);
		ctx.fillStyle = accent;
		ctx.fill();
	}

	// One row per item; each slides in on its beat and is ticked right after.
	const rowsTop = barTop + height * 0.05;
	const rowGap = height * 0.018;
	const rowHeight = Math.min(
		height * 0.15,
		(height * 0.94 - rowsTop - rowGap * (items.length - 1)) / items.length,
	);
	const rowMeasure = measureWith({ ctx, weight: 800 });
	const checkSize = rowHeight * 0.46;
	const textLeft = padding + rowHeight * 0.3 + checkSize + rowHeight * 0.24;
	const textWidth = width - padding - rowHeight * 0.25 - textLeft;
	// One size for every row. An item too long for one line at the smallest
	// size wraps to two; text is never squeezed horizontally to fit.
	const rowFont = Math.min(
		...items.map((item) =>
			fitFontSize({
				text: item,
				maxWidth: textWidth,
				max: rowHeight * 0.4,
				min: rowHeight * 0.27,
				measure: rowMeasure,
			}),
		),
	);
	items.forEach((item, index) => {
		const enter = easeOutBack({
			amount: progress({ time, start: beats[index] - 0.08, duration: 0.38 }),
			overshoot: 1.2,
		});
		const visible = progress({ time, start: beats[index] - 0.08, duration: 0.2 });
		if (visible <= 0) return;
		const top = rowsTop + index * (rowHeight + rowGap) + (1 - enter) * rowHeight * 0.5;
		const isCurrent = index === started - 1;

		ctx.globalAlpha = visible;
		ctx.beginPath();
		ctx.roundRect(padding, top, maxWidth, rowHeight, rowHeight * 0.26);
		ctx.fillStyle = isCurrent ? accent : "#ffffff";
		ctx.fill();
		if (!isCurrent) {
			ctx.lineWidth = 2;
			ctx.strokeStyle = "#dbe5d3";
			ctx.stroke();
		}
		const rowInk = isCurrent ? readableInk({ background: accent }) : ink;

		const tick = easeOutCubic(
			progress({ time, start: beats[index] + 0.18, duration: 0.25 }),
		);
		const checkX = padding + rowHeight * 0.3 + checkSize / 2;
		const checkY = top + rowHeight / 2;
		ctx.beginPath();
		ctx.arc(checkX, checkY, checkSize / 2, 0, Math.PI * 2);
		ctx.fillStyle = isCurrent ? rowInk : accent;
		ctx.fill();
		if (tick > 0) {
			// The tick is drawn along its path, so a seek lands mid-stroke exactly.
			const points: Array<[number, number]> = [
				[checkX - checkSize * 0.2, checkY + checkSize * 0.02],
				[checkX - checkSize * 0.05, checkY + checkSize * 0.17],
				[checkX + checkSize * 0.22, checkY - checkSize * 0.15],
			];
			const firstLeg = Math.min(1, tick / 0.4);
			const secondLeg = Math.max(0, (tick - 0.4) / 0.6);
			ctx.beginPath();
			ctx.moveTo(points[0][0], points[0][1]);
			ctx.lineTo(
				lerp({ from: points[0][0], to: points[1][0], amount: firstLeg }),
				lerp({ from: points[0][1], to: points[1][1], amount: firstLeg }),
			);
			if (secondLeg > 0) {
				ctx.lineTo(
					lerp({ from: points[1][0], to: points[2][0], amount: secondLeg }),
					lerp({ from: points[1][1], to: points[2][1], amount: secondLeg }),
				);
			}
			ctx.lineWidth = checkSize * 0.14;
			ctx.lineCap = "round";
			ctx.lineJoin = "round";
			// Drawn in the colour that contrasts with its disc, whatever the accent.
			ctx.strokeStyle = isCurrent ? accent : readableInk({ background: accent });
			ctx.stroke();
		}

		ctx.font = sceneFont({ size: rowFont, weight: 800 });
		ctx.fillStyle = rowInk;
		ctx.textBaseline = "middle";
		const lines = wrapText({
			text: item,
			maxWidth: textWidth,
			maxLines: 2,
			fontSize: rowFont,
			measure: rowMeasure,
		});
		const lineHeight = rowFont * 1.12;
		lines.forEach((line, lineIndex) => {
			ctx.fillText(
				line,
				textLeft,
				checkY +
					rowFont * 0.04 +
					(lineIndex - (lines.length - 1) / 2) * lineHeight,
			);
		});
		ctx.globalAlpha = 1;
	});
	ctx.restore();
}

/**
 * A phone in 3D whose screen fills in a checklist as the items are spoken,
 * while it slowly turns to show its body. Use it for steps or a checklist.
 */
export const phone3dScene = defineThreeScene({
	id: "scene-phone-3d",
	name: "Celular 3D",
	description:
		"Celular 3D que gira devagar enquanto a tela preenche uma lista: cada item entra e é marcado no seu tempo. Para passos ou checklist (2 a 6 itens). `tempos` são os segundos em que cada item é dito, na ordem.",
	keywords: ["cena", "3d", "celular", "telefone", "checklist", "passos", "phone"],
	defaultDurationSeconds: 6,
	previewTime: 3.4,
	timeParams: ["tempos"],
	params: [
		{
			key: "titulo",
			label: "Título",
			type: "text",
			default: "Passo a passo",
		},
		{
			key: "itens",
			label: "Itens (separe com |)",
			type: "text",
			default: "Grave uma vez | A IA corta | Publique",
		},
		{
			key: "tempos",
			label: "Tempos de cada item (s)",
			type: "text",
			default: "",
		},
	],
	build({ kit, params }) {
		const { THREE } = kit;
		const parsed = parseItems({ text: params.itens });
		const items = parsed.length > 0 ? parsed : ["Item"];
		const title = String(params.titulo ?? "").trim() || "Lista";
		const accent = String(params.cor ?? SCENE_ACCENT);
		const suppliedBeats = parseBeats({ text: params.tempos });

		const { scene } = createStageScene({ kit });
		const camera = new THREE.PerspectiveCamera(FIELD_OF_VIEW, 1, 0.1, 100);
		const phone = new THREE.Group();
		scene.add(phone);

		const body = new THREE.Mesh(
			new kit.RoundedBoxGeometry(BODY_WIDTH, BODY_HEIGHT, BODY_DEPTH, 6, 0.11),
			new THREE.MeshPhysicalMaterial({
				color: "#141a15",
				roughness: 0.32,
				metalness: 0.7,
				clearcoat: 0.6,
				clearcoatRoughness: 0.2,
			}),
		);
		body.castShadow = true;
		phone.add(body);

		const screenCanvas = new OffscreenCanvas(
			SCREEN_PIXELS_WIDTH,
			SCREEN_PIXELS_HEIGHT,
		);
		const screenContext = screenCanvas.getContext("2d");
		const screenTexture = new THREE.CanvasTexture(screenCanvas);
		screenTexture.colorSpace = THREE.SRGBColorSpace;
		screenTexture.anisotropy = 8;
		// The screen is a flat, self-lit plane: it shows the list, it has no
		// volume of its own.
		const screen = new THREE.Mesh(
			new THREE.PlaneGeometry(SCREEN_WIDTH, SCREEN_HEIGHT),
			new THREE.MeshBasicMaterial({
				map: screenTexture,
				transparent: true,
				toneMapped: false,
			}),
		);
		screen.position.z = BODY_DEPTH / 2 + 0.004;
		phone.add(screen);

		return {
			scene,
			camera,
			update({ time, duration, width, height, layout }) {
				const beats = resolveItemBeats({
					count: items.length,
					beats: suppliedBeats,
					duration,
					firstAt: 0.7,
				});
				if (screenContext) {
					drawScreen({
						ctx: screenContext,
						title,
						items,
						beats,
						time,
						accent,
					});
					screenTexture.needsUpdate = true;
				}

				const rise = easeOutBack({
					amount: progress({ time, start: 0, duration: 0.7 }),
					overshoot: 0.9,
				});
				phone.position.y = PHONE_CENTER_Y - (1 - rise) * 1.6;
				// One slow turn across the whole scene shows the body's thickness
				// without ever hiding the screen.
				const turn = easeInOutCubic(
					progress({ time, start: 0, duration: Math.max(1, duration) }),
				);
				phone.rotation.y =
					(lerp({ from: YAW_FROM, to: YAW_TO, amount: turn }) * Math.PI) / 180;
				phone.rotation.x = (-5 * Math.PI) / 180;

				orbitCamera({
					camera,
					azimuth: 0,
					elevation: 3,
					distance: fitDistance({
						width: BODY_WIDTH * 1.06,
						height: BODY_HEIGHT,
						depth: BODY_DEPTH,
						fovDegrees: FIELD_OF_VIEW,
						aspect: width / height,
						fillX: 0.7 * layout.fillX,
						fillY: 0.66 * layout.fillY,
					}),
					target: { x: 0, y: PHONE_CENTER_Y, z: 0 },
				});
				shiftView({
					camera,
					width,
					height,
					shiftX: layout.shiftX,
					shiftY: layout.shiftY,
				});
				return [];
			},
			dispose() {
				disposeScene({ kit, scene });
			},
		};
	},
});
