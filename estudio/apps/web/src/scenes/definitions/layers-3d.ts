import { defineThreeScene } from "../define";
import {
	SCENE_ACCENT,
	SCENE_SURFACE,
	drawLabelColumn,
} from "../draw";
import {
	easeInOutCubic,
	easeOutCubic,
	lerp,
	mixColors,
	parseItems,
	progress,
} from "../engine";
import {
	createStageScene,
	disposeScene,
	fitDistance,
	orbitCamera,
	projectToSurface,
	shiftView,
	type SceneLabel,
} from "../three-stage";

const SLAB_WIDTH = 3.2;
const SLAB_HEIGHT = 0.4;
const SLAB_DEPTH = 2.3;
const SLAB_GAP = 0.05;
const SLAB_SPREAD = 0.9;
const FIELD_OF_VIEW = 30;
const OPEN_SECONDS = 0.9;
const CLOSE_SECONDS = 0.8;
/** With labels on, the stack takes the left half and the labels the right. */
const LABELLED_SUBJECT_WIDTH = 0.5;
const LABELLED_SHIFT_X = -0.2;

/**
 * A stack of slabs that separates into its layers, with one label per layer.
 * Use it when the speech names the parts of a whole: the layers of a product,
 * the steps a file goes through, what a price includes.
 */
export const layers3dScene = defineThreeScene({
	id: "scene-layers-3d",
	name: "Camadas 3D",
	description:
		"Pilha de placas 3D que se separa em camadas, cada uma com seu rótulo, enquanto a câmera gira. Para explicar as partes de um todo (2 a 6 itens). `abre` é o segundo em que as camadas se separam; `fecha` (opcional) é quando voltam a se juntar.",
	keywords: ["cena", "3d", "camadas", "pilha", "partes", "layers", "explodida"],
	defaultDurationSeconds: 5,
	previewTime: 2.6,
	timeParams: ["abre", "fecha"],
	params: [
		{
			key: "itens",
			label: "Camadas (separe com |)",
			type: "text",
			default: "Gravação | Áudio | Legendas | Cortes",
		},
		{
			key: "abre",
			label: "Abre em (s)",
			type: "number",
			default: 1,
			min: 0,
			max: 600,
			step: 0.01,
		},
		{
			key: "fecha",
			label: "Fecha em (s, 0 = fica aberta)",
			type: "number",
			default: 0,
			min: 0,
			max: 600,
			step: 0.01,
		},
		{
			key: "giro",
			label: "Giro da câmera (graus)",
			type: "number",
			default: 28,
			min: -90,
			max: 90,
			step: 1,
		},
		{
			key: "rotulos",
			label: "Mostrar rótulos",
			type: "boolean",
			default: true,
		},
		{
			key: "corBase",
			label: "Cor das camadas",
			type: "color",
			default: SCENE_SURFACE,
		},
	],
	build({ kit, params }) {
		const { THREE } = kit;
		const parsed = parseItems({ text: params.itens });
		const items = parsed.length > 0 ? parsed : ["Camada"];
		const count = items.length;
		const accent = String(params.cor ?? SCENE_ACCENT);
		const surface = String(params.corBase ?? SCENE_SURFACE);
		const openAt = Math.max(0, Number(params.abre ?? 1));
		const closeAt = Math.max(0, Number(params.fecha ?? 0));
		const turn = Number(params.giro ?? 28);
		const showLabels = params.rotulos !== false;

		const { scene } = createStageScene({ kit });
		const camera = new THREE.PerspectiveCamera(FIELD_OF_VIEW, 1, 0.1, 100);
		const stack = new THREE.Group();
		scene.add(stack);

		const geometry = new kit.RoundedBoxGeometry(
			SLAB_WIDTH,
			SLAB_HEIGHT,
			SLAB_DEPTH,
			5,
			0.1,
		);
		// items[0] is the top layer and carries the accent; the rest fade towards
		// the base colour so the eye reads the stack from the top down.
		const slabs = items.map((_, index) => {
			const color =
				index === 0
					? accent
					: mixColors({
							from: accent,
							to: surface,
							amount: count === 1 ? 0 : 0.4 + 0.6 * (index / (count - 1)),
						});
			const slab = new THREE.Mesh(
				geometry,
				new THREE.MeshPhysicalMaterial({
					color,
					roughness: 0.42,
					metalness: 0.05,
					clearcoat: 0.5,
					clearcoatRoughness: 0.3,
				}),
			);
			slab.castShadow = true;
			slab.receiveShadow = true;
			stack.add(slab);
			return slab;
		});

		const openHeight =
			count * SLAB_HEIGHT + (count - 1) * (SLAB_GAP + SLAB_SPREAD);
		// Fit the fully open stack, seen across its diagonal, once: the camera
		// never pumps in and out as the layers separate.
		const subjectWidth =
			Math.sqrt(SLAB_WIDTH * SLAB_WIDTH + SLAB_DEPTH * SLAB_DEPTH) * 0.96;
		const subjectHeight = openHeight + SLAB_DEPTH * 0.55;

		return {
			scene,
			camera,
			update({ time, width, height, layout }) {
				const opening = easeInOutCubic(
					progress({ time, start: openAt, duration: OPEN_SECONDS }),
				);
				const closing =
					closeAt > openAt
						? easeInOutCubic(
								progress({ time, start: closeAt, duration: CLOSE_SECONDS }),
							)
						: 0;
				const spread = opening * (1 - closing);
				const pitch = SLAB_HEIGHT + SLAB_GAP + SLAB_SPREAD * spread;

				stack.position.y = lerp({
					from: -0.5,
					to: 0,
					amount: easeOutCubic(progress({ time, start: 0, duration: 0.5 })),
				});
				slabs.forEach((slab, index) => {
					const level = count - 1 - index;
					slab.position.y = SLAB_HEIGHT / 2 + level * pitch;
				});

				const currentHeight = count * SLAB_HEIGHT + (count - 1) * (pitch - SLAB_HEIGHT);
				const aspect = width / height;
				orbitCamera({
					camera,
					azimuth: 32 + turn * spread,
					elevation: 20 + 8 * spread,
					distance: fitDistance({
						width: subjectWidth,
						height: subjectHeight,
						depth: SLAB_DEPTH,
						fovDegrees: FIELD_OF_VIEW,
						aspect,
						fillX:
							(showLabels ? LABELLED_SUBJECT_WIDTH : 0.82) * layout.fillX,
						fillY: 0.6 * layout.fillY,
					}),
					target: { x: 0, y: stack.position.y + currentHeight / 2, z: 0 },
				});
				shiftView({
					camera,
					width,
					height,
					shiftX:
						layout.shiftX + (showLabels ? LABELLED_SHIFT_X * layout.fillX : 0),
					shiftY: layout.shiftY,
				});

				if (!showLabels) return [];
				return items.map((text, index): SceneLabel => {
					const y = stack.position.y + slabs[index].position.y;
					// The label points at the middle of the right face and starts
					// past the back-right corner, the slab's rightmost point on
					// screen from this side.
					const anchor = projectToSurface({
						kit,
						camera,
						point: { x: SLAB_WIDTH / 2, y, z: 0 },
						width,
						height,
					});
					const corner = projectToSurface({
						kit,
						camera,
						point: { x: SLAB_WIDTH / 2, y, z: -SLAB_DEPTH / 2 },
						width,
						height,
					});
					const appear = easeOutCubic(
						progress({
							time,
							start: openAt + 0.35 + index * 0.09,
							duration: 0.3,
						}),
					);
					return {
						text,
						anchorX: anchor.x,
						anchorY: anchor.y,
						clearX: Math.max(anchor.x, corner.x),
						alpha: appear * (1 - closing),
						accent: index === 0,
					};
				});
			},
			dispose() {
				disposeScene({ kit, scene });
			},
		};
	},
	drawOverlay({ ctx, labels, width, height, accent, dark }) {
		if (labels.length === 0) return;
		// The column starts just past the stack's edge, wherever the camera put it.
		const edge = Math.max(
			...labels.map((label) => label.clearX ?? label.anchorX),
		);
		const columnX = Math.min(
			width * 0.72,
			edge + Math.min(width, height) * 0.05,
		);
		drawLabelColumn({
			ctx,
			labels,
			columnX,
			maxWidth: width * 0.965 - columnX,
			width,
			height,
			accent,
			dark,
		});
	},
});
