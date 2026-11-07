import type { GraphicDefinition } from "@/graphics/types";
import { carousel3dScene } from "./definitions/carousel-3d";
import { layers3dScene } from "./definitions/layers-3d";
import { letteringScene } from "./definitions/lettering";
import { phone3dScene } from "./definitions/phone-3d";

/**
 * Programmed scenes: compositions drawn from `(params, time)`. They register
 * as graphics, so a scene is a normal clip on a graphic track.
 */
export const sceneDefinitions: GraphicDefinition[] = [
	layers3dScene,
	carousel3dScene,
	phone3dScene,
	letteringScene,
];

export function isSceneDefinition(definition: GraphicDefinition): boolean {
	return definition.kind === "scene";
}
