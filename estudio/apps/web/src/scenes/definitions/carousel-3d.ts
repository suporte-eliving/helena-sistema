import { defineThreeScene } from "../define";
import {
	SCENE_ACCENT,
	SCENE_SURFACE,
	measureWith,
	sceneFont,
} from "../draw";
import {
	easeInOutCubic,
	easeOutCubic,
	fitFontSize,
	lerp,
	clamp01,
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

const CARD_WIDTH = 2;
const CARD_HEIGHT = 2.7;
const CARD_THICKNESS = 0.1;
const CARD_LIFT = 0.3;
const FACE_WIDTH = 640;
const FACE_HEIGHT = Math.round((FACE_WIDTH * CARD_HEIGHT) / CARD_WIDTH);
const FIELD_OF_VIEW = 30;
const TURN_SECONDS = 0.55;
/** Brightness of a card one step away from the front. */
const SIDE_BRIGHTNESS = 0.42;
/**
 * Cards sit on an arc, a fixed angle apart, like a cover flow: the neighbours
 * of the front card stay turned towards the viewer instead of showing their
 * backs, as they would on a closed ring of three.
 */
const STEP_DEGREES = 44;
const ARC_RADIUS = 3;
/** Cards further than this many steps from the front are not drawn. */
const VISIBLE_STEPS = 2.2;

function drawCardFace({
	text,
	index,
	accent,
	surface,
}: {
	text: string;
	index: number;
	accent: string;
	surface: string;
}): OffscreenCanvas {
	const canvas = new OffscreenCanvas(FACE_WIDTH, FACE_HEIGHT);
	const ctx = canvas.getContext("2d");
	if (!ctx) return canvas;
	const ink = readableInk({ background: surface });
	const padding = FACE_WIDTH * 0.1;

	ctx.fillStyle = surface;
	ctx.fillRect(0, 0, FACE_WIDTH, FACE_HEIGHT);

	// Number badge, top left.
	const badge = FACE_WIDTH * 0.2;
	ctx.beginPath();
	ctx.roundRect(padding, padding, badge * 1.25, badge, badge * 0.32);
	ctx.fillStyle = accent;
	ctx.fill();
	ctx.fillStyle = readableInk({ background: accent });
	ctx.font = sceneFont({ size: badge * 0.56, weight: 900 });
	ctx.textAlign = "center";
	ctx.textBaseline = "middle";
	ctx.fillText(
		String(index + 1).padStart(2, "0"),
		padding + (badge * 1.25) / 2,
		padding + badge * 0.53,
	);

	// The item itself: as large as fits in up to four lines.
	const measure = measureWith({ ctx, weight: 900 });
	const maxWidth = FACE_WIDTH - padding * 2;
	const longestWord = text
		.split(/\s+/)
		.reduce((longest, word) => (word.length > longest.length ? word : longest), "");
	const fontSize = fitFontSize({
		text: longestWord,
		maxWidth,
		max: FACE_WIDTH * 0.16,
		min: FACE_WIDTH * 0.07,
		measure,
	});
	const lines = wrapText({ text, maxWidth, maxLines: 4, fontSize, measure });
	ctx.font = sceneFont({ size: fontSize, weight: 900 });
	ctx.textAlign = "left";
	ctx.textBaseline = "alphabetic";
	ctx.fillStyle = ink;
	const lineHeight = fontSize * 1.12;
	const blockTop = FACE_HEIGHT * 0.5 - (lines.length * lineHeight) / 2;
	lines.forEach((line, lineIndex) => {
		ctx.fillText(line, padding, blockTop + fontSize + lineIndex * lineHeight, maxWidth);
	});

	ctx.fillStyle = accent;
	ctx.fillRect(padding, FACE_HEIGHT - padding - 14, FACE_WIDTH * 0.28, 14);
	return canvas;
}

/**
 * Cards on an arc; each beat brings the next one to the front. Use it for a
 * list the speaker walks through one item at a time.
 */
export const carousel3dScene = defineThreeScene({
	id: "scene-carousel-3d",
	name: "Carrossel 3D",
	description:
		"Cartões 3D numerados em arco; a cada tempo o próximo vem para a frente. Para listas faladas item por item (2 a 6 itens). `tempos` são os segundos em que cada item entra em foco, na ordem (o primeiro pode ser 0).",
	keywords: ["cena", "3d", "carrossel", "lista", "cartões", "itens", "carousel"],
	defaultDurationSeconds: 6,
	previewTime: 0.7,
	timeParams: ["tempos"],
	params: [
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
		{
			key: "corBase",
			label: "Cor dos cartões",
			type: "color",
			default: SCENE_SURFACE,
		},
	],
	build({ kit, params }) {
		const { THREE } = kit;
		const parsed = parseItems({ text: params.itens });
		const items = parsed.length > 0 ? parsed : ["Item"];
		const count = items.length;
		const accent = String(params.cor ?? SCENE_ACCENT);
		const surface = String(params.corBase ?? SCENE_SURFACE);
		const suppliedBeats = parseBeats({ text: params.tempos });

		const step = (STEP_DEGREES * Math.PI) / 180;
		const ringRadius = count <= 1 ? 0 : ARC_RADIUS;

		const { scene } = createStageScene({ kit, shadowRadius: ringRadius + 4 });
		const camera = new THREE.PerspectiveCamera(FIELD_OF_VIEW, 1, 0.1, 100);
		const ring = new THREE.Group();
		ring.position.z = -ringRadius;
		scene.add(ring);

		const geometry = new kit.RoundedBoxGeometry(
			CARD_WIDTH,
			CARD_HEIGHT,
			CARD_THICKNESS,
			4,
			0.045,
		);
		const cards = items.map((text, index) => {
			const texture = new THREE.CanvasTexture(
				drawCardFace({ text, index, accent, surface }),
			);
			texture.colorSpace = THREE.SRGBColorSpace;
			texture.anisotropy = 8;
			const side = new THREE.MeshStandardMaterial({
				color: surface,
				roughness: 0.5,
			});
			const front = new THREE.MeshStandardMaterial({
				map: texture,
				roughness: 0.55,
			});
			// BoxGeometry face order: +x, -x, +y, -y, +z (front), -z.
			const mesh = new THREE.Mesh(geometry, [
				side,
				side,
				side,
				side,
				front,
				side,
			]);
			const angle = index * step;
			mesh.position.set(
				Math.sin(angle) * ringRadius,
				CARD_LIFT + CARD_HEIGHT / 2,
				Math.cos(angle) * ringRadius,
			);
			mesh.rotation.y = angle;
			mesh.castShadow = true;
			ring.add(mesh);
			return { mesh, angle, side, front };
		});

		return {
			scene,
			camera,
			update({ time, duration, width, height, layout }) {
				const beats = resolveItemBeats({
					count,
					beats: suppliedBeats,
					duration,
					firstAt: 0,
				});
				// Item 0 is in front from the start; every later beat adds one turn.
				let active = 0;
				for (let index = 1; index < count; index++) {
					active += easeInOutCubic(
						progress({
							time,
							start: Math.max(0, beats[index] - 0.1),
							duration: TURN_SECONDS,
						}),
					);
				}
				ring.rotation.y = -active * step;
				ring.position.y = lerp({
					from: -1.2,
					to: 0,
					amount: easeOutCubic(progress({ time, start: 0, duration: 0.6 })),
				});

				for (const card of cards) {
					const offset = card.angle - active * step;
					const steps = Math.abs(offset) / step;
					card.mesh.visible = steps <= VISIBLE_STEPS;
					const brightness = lerp({
						from: 1,
						to: SIDE_BRIGHTNESS,
						amount: clamp01(steps),
					});
					card.front.color.setScalar(brightness);
					card.side.color.set(surface).multiplyScalar(brightness);
				}

				orbitCamera({
					camera,
					azimuth: 0,
					elevation: 7,
					// The front card fills most of the frame; its neighbours peek in
					// from the sides.
					distance: fitDistance({
						width: CARD_WIDTH,
						height: CARD_HEIGHT,
						depth: CARD_THICKNESS,
						fovDegrees: FIELD_OF_VIEW,
						aspect: width / height,
						fillX: 0.58 * layout.fillX,
						fillY: 0.6 * layout.fillY,
					}),
					target: {
						x: 0,
						y: ring.position.y + CARD_LIFT + CARD_HEIGHT / 2,
						z: 0,
					},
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
