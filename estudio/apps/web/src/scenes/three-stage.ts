import type * as ThreeTypes from "three";
import type { RoundedBoxGeometry as RoundedBoxGeometryType } from "three/examples/jsm/geometries/RoundedBoxGeometry.js";
import type { RoomEnvironment as RoomEnvironmentType } from "three/examples/jsm/environments/RoomEnvironment.js";
import type { SceneLayout } from "./speaker-frame";

/**
 * Shared three.js stage for 3D scenes. three.js is loaded on demand (it never
 * enters the editor's first bundle) and one WebGL context renders every scene
 * into an offscreen canvas that the 2D scene surface then copies.
 */
export interface ThreeKit {
	THREE: typeof ThreeTypes;
	RoundedBoxGeometry: typeof RoundedBoxGeometryType;
	RoomEnvironment: typeof RoomEnvironmentType;
}

let kit: ThreeKit | null = null;
let loading: Promise<ThreeKit> | null = null;

export function loadThreeKit(): Promise<ThreeKit> {
	if (kit) return Promise.resolve(kit);
	loading ??= Promise.all([
		import("three"),
		import("three/examples/jsm/geometries/RoundedBoxGeometry.js"),
		import("three/examples/jsm/environments/RoomEnvironment.js"),
	])
		.then(([THREE, rounded, room]) => {
			kit = {
				THREE,
				RoundedBoxGeometry: rounded.RoundedBoxGeometry,
				RoomEnvironment: room.RoomEnvironment,
			};
			return kit;
		})
		.catch((error) => {
			loading = null;
			throw error;
		});
	return loading;
}

export function getThreeKit(): ThreeKit | null {
	return kit;
}

interface StageRenderer {
	renderer: ThreeTypes.WebGLRenderer;
	canvas: OffscreenCanvas;
	environment: ThreeTypes.Texture;
}

let stageRenderer: StageRenderer | null = null;
let webglUnavailable = false;

export function isWebglUnavailable(): boolean {
	return webglUnavailable;
}

function getStageRenderer({
	kit,
	width,
	height,
}: {
	kit: ThreeKit;
	width: number;
	height: number;
}): StageRenderer | null {
	if (webglUnavailable) return null;
	const { THREE } = kit;

	if (!stageRenderer) {
		try {
			const canvas = new OffscreenCanvas(width, height);
			const renderer = new THREE.WebGLRenderer({
				canvas,
				antialias: true,
				alpha: true,
				// The 2D surface reads the pixels after render() returns.
				preserveDrawingBuffer: true,
				powerPreference: "high-performance",
			});
			renderer.setPixelRatio(1);
			renderer.setClearColor(0x000000, 0);
			renderer.shadowMap.enabled = true;
			renderer.shadowMap.type = THREE.PCFSoftShadowMap;
			// Neutral keeps brand colours saturated; filmic curves wash a bright
			// accent out towards white.
			renderer.toneMapping = THREE.NeutralToneMapping;
			renderer.toneMappingExposure = 1;

			const pmrem = new THREE.PMREMGenerator(renderer);
			const room = new kit.RoomEnvironment();
			const environment = pmrem.fromScene(room, 0.04).texture;
			room.dispose();
			pmrem.dispose();

			stageRenderer = { renderer, canvas, environment };
		} catch {
			webglUnavailable = true;
			return null;
		}
	}

	if (
		stageRenderer.canvas.width !== width ||
		stageRenderer.canvas.height !== height
	) {
		stageRenderer.renderer.setSize(width, height, false);
	}
	return stageRenderer;
}

export interface SceneLabel {
	text: string;
	/** Point on the object the label describes, in surface pixels. */
	anchorX: number;
	anchorY: number;
	/** Rightmost pixel of the object at this label's height; text starts past it. */
	clearX?: number;
	alpha: number;
	accent: boolean;
}

export interface SceneFrameInput {
	time: number;
	duration: number;
	width: number;
	height: number;
	layout: SceneLayout;
}

export interface BuiltScene {
	scene: ThreeTypes.Scene;
	camera: ThreeTypes.PerspectiveCamera;
	/** Places everything for `time`. Must not depend on earlier calls. */
	update(input: SceneFrameInput): SceneLabel[];
	dispose(): void;
}

const MAX_BUILT_SCENES = 6;
const builtScenes = new Map<string, BuiltScene>();

/** Scenes are rebuilt only when their static params change, not per frame. */
export function getBuiltScene({
	key,
	build,
}: {
	key: string;
	build: () => BuiltScene;
}): BuiltScene {
	const cached = builtScenes.get(key);
	if (cached) {
		builtScenes.delete(key);
		builtScenes.set(key, cached);
		return cached;
	}
	const built = build();
	builtScenes.set(key, built);
	while (builtScenes.size > MAX_BUILT_SCENES) {
		const oldestKey = builtScenes.keys().next().value;
		if (oldestKey === undefined) break;
		builtScenes.get(oldestKey)?.dispose();
		builtScenes.delete(oldestKey);
	}
	return built;
}

/**
 * Renders one frame and returns the WebGL canvas plus the labels to draw in
 * 2D on top. Returns null when this browser has no usable WebGL.
 */
export function renderBuiltScene({
	kit,
	built,
	input,
}: {
	kit: ThreeKit;
	built: BuiltScene;
	input: SceneFrameInput;
}): { canvas: OffscreenCanvas; labels: SceneLabel[] } | null {
	const stage = getStageRenderer({
		kit,
		width: input.width,
		height: input.height,
	});
	if (!stage) return null;

	built.camera.aspect = input.width / input.height;
	built.camera.updateProjectionMatrix();
	const labels = built.update(input);
	built.camera.updateMatrixWorld();
	built.scene.environment = stage.environment;
	stage.renderer.render(built.scene, built.camera);
	return { canvas: stage.canvas, labels };
}

export function createStageScene({
	kit,
	shadowRadius = 6,
}: {
	kit: ThreeKit;
	shadowRadius?: number;
}): { scene: ThreeTypes.Scene; ground: ThreeTypes.Mesh } {
	const { THREE } = kit;
	const scene = new THREE.Scene();

	scene.add(new THREE.HemisphereLight(0xffffff, 0x2c3a2f, 0.55));

	const key = new THREE.DirectionalLight(0xffffff, 2.1);
	key.position.set(4.5, 8, 6);
	key.castShadow = true;
	key.shadow.mapSize.set(2048, 2048);
	key.shadow.camera.near = 0.5;
	key.shadow.camera.far = 40;
	key.shadow.camera.left = -shadowRadius;
	key.shadow.camera.right = shadowRadius;
	key.shadow.camera.top = shadowRadius;
	key.shadow.camera.bottom = -shadowRadius;
	key.shadow.bias = -0.0004;
	key.shadow.radius = 6;
	scene.add(key);

	const rim = new THREE.DirectionalLight(0xd9ffa0, 0.6);
	rim.position.set(-6, 3, -5);
	scene.add(rim);

	// Invisible floor that only shows the shadow, so objects sit on something
	// even over footage.
	const ground = new THREE.Mesh(
		new THREE.PlaneGeometry(60, 60),
		new THREE.ShadowMaterial({ color: 0x000000, opacity: 0.26 }),
	);
	ground.rotation.x = -Math.PI / 2;
	ground.receiveShadow = true;
	scene.add(ground);

	return { scene, ground };
}

/** Camera on a sphere around `target`. Angles in degrees. */
export function orbitCamera({
	camera,
	azimuth,
	elevation,
	distance,
	target,
}: {
	camera: ThreeTypes.PerspectiveCamera;
	azimuth: number;
	elevation: number;
	distance: number;
	target: { x: number; y: number; z: number };
}): void {
	const azimuthRad = (azimuth * Math.PI) / 180;
	const elevationRad = (elevation * Math.PI) / 180;
	const horizontal = Math.cos(elevationRad) * distance;
	camera.position.set(
		target.x + Math.sin(azimuthRad) * horizontal,
		target.y + Math.sin(elevationRad) * distance,
		target.z + Math.cos(azimuthRad) * horizontal,
	);
	camera.lookAt(target.x, target.y, target.z);
}

/**
 * Distance at which a subject `width` × `height` (world units, as seen from the
 * camera) fills at most `fillX` of the frame width and `fillY` of its height.
 * Sizing by the frame, not by a bounding sphere, keeps the subject large in a
 * vertical frame and still inside a horizontal one.
 */
export function fitDistance({
	width,
	height,
	depth = 0,
	fovDegrees,
	aspect,
	fillX,
	fillY,
}: {
	width: number;
	height: number;
	depth?: number;
	fovDegrees: number;
	aspect: number;
	fillX: number;
	fillY: number;
}): number {
	const halfVertical = Math.tan((fovDegrees * Math.PI) / 360);
	const halfHorizontal = halfVertical * aspect;
	const byWidth = width / 2 / (halfHorizontal * fillX);
	const byHeight = height / 2 / (halfVertical * fillY);
	// The near face is depth/2 closer than the centre the camera looks at.
	return Math.max(byWidth, byHeight) + depth / 2;
}

/**
 * Slides the picture inside the frame without changing perspective: positive
 * `shiftX` moves the subject right, positive `shiftY` moves it down. Values are
 * fractions of the frame.
 */
export function shiftView({
	camera,
	width,
	height,
	shiftX,
	shiftY,
}: {
	camera: ThreeTypes.PerspectiveCamera;
	width: number;
	height: number;
	shiftX: number;
	shiftY: number;
}): void {
	if (shiftX === 0 && shiftY === 0) {
		camera.clearViewOffset();
		return;
	}
	camera.setViewOffset(
		width,
		height,
		-shiftX * width,
		-shiftY * height,
		width,
		height,
	);
}

export function projectToSurface({
	kit,
	camera,
	point,
	width,
	height,
}: {
	kit: ThreeKit;
	camera: ThreeTypes.PerspectiveCamera;
	point: { x: number; y: number; z: number };
	width: number;
	height: number;
}): { x: number; y: number } {
	camera.updateMatrixWorld();
	const projected = new kit.THREE.Vector3(point.x, point.y, point.z).project(
		camera,
	);
	return {
		x: ((projected.x + 1) / 2) * width,
		y: ((1 - projected.y) / 2) * height,
	};
}

export function disposeScene({
	kit,
	scene,
}: {
	kit: ThreeKit;
	scene: ThreeTypes.Scene;
}): void {
	const { THREE } = kit;
	scene.traverse((object) => {
		if (!(object instanceof THREE.Mesh)) return;
		object.geometry.dispose();
		const materials: ThreeTypes.Material[] = Array.isArray(object.material)
			? object.material
			: [object.material];
		for (const material of materials) {
			if (
				material instanceof THREE.MeshStandardMaterial ||
				material instanceof THREE.MeshBasicMaterial
			) {
				material.map?.dispose();
			}
			material.dispose();
		}
	});
}
