import React from "react";
import { Composition, registerRoot } from "remotion";
import { AiEditaRemotionComposition } from "./composition";
import { CustomScene } from "./custom-scene";
import type { RemotionProjectSnapshot } from "./types";

const placeholder: RemotionProjectSnapshot = {
	schema: "ai-edita.remotion-snapshot",
	version: 1,
	projectId: "placeholder",
	sceneId: "placeholder",
	projectVersion: 1,
	name: "AI Edita",
	createdAt: new Date(0).toISOString(),
	width: 1080,
	height: 1920,
	fps: 30,
	durationInFrames: 30,
	includeAudio: true,
	background: { type: "color", color: "#000000" },
	media: [],
	visual: [],
	audio: [],
	warnings: [],
};

type CustomSceneInput = {
	html: string;
	transparent: boolean;
	designWidth: number;
	width: number;
	height: number;
	fps: number;
	durationInFrames: number;
};
const emptyScene: CustomSceneInput = {
	html: "<script>window.renderAt = () => {};</script>",
	transparent: true,
	designWidth: 1080,
	width: 1080,
	height: 1920,
	fps: 30,
	durationInFrames: 30,
};

const RemotionRoot: React.FC = () => (
	<>
	<Composition
		id="AiEditaVideo"
		component={AiEditaRemotionComposition}
		width={placeholder.width}
		height={placeholder.height}
		fps={placeholder.fps}
		durationInFrames={placeholder.durationInFrames}
		defaultProps={placeholder}
		calculateMetadata={({ props }) => ({
			width: props.width,
			height: props.height,
			fps: props.fps,
			durationInFrames: props.durationInFrames,
		})}
	/>
	<Composition
		id="AiEditaCustomScene"
		component={CustomScene}
		width={emptyScene.width}
		height={emptyScene.height}
		fps={emptyScene.fps}
		durationInFrames={emptyScene.durationInFrames}
		defaultProps={emptyScene}
		calculateMetadata={({ props }) => ({
			width: props.width,
			height: props.height,
			fps: props.fps,
			durationInFrames: props.durationInFrames,
		})}
	/>
	</>
);

registerRoot(RemotionRoot);
