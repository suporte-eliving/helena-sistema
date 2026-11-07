import React, { useCallback, useEffect, useRef, useState } from "react";
import {
	AbsoluteFill,
	cancelRender,
	continueRender,
	delayRender,
	useCurrentFrame,
	useVideoConfig,
} from "remotion";

/**
 * A scene written for one video: a complete HTML document that draws itself at
 * any time through `window.renderAt(seconds)`. Remotion seeks it frame by frame,
 * so the document must never animate on its own clock.
 */
export type CustomSceneProps = {
	html: string;
	transparent: boolean;
	/** Width the document was laid out for; it is scaled to the output. */
	designWidth: number;
	/** Stage of the render, read by the composition metadata. */
	width: number;
	height: number;
	fps: number;
	durationInFrames: number;
};

type SceneWindow = Window & {
	renderAt?: (seconds: number) => unknown;
	Promise: PromiseConstructor;
};

const LOAD_TIMEOUT_MS = 20_000;

export const CustomScene: React.FC<CustomSceneProps> = ({
	html,
	transparent,
	designWidth,
}) => {
	const frame = useCurrentFrame();
	const { fps, width, height } = useVideoConfig();
	const frameRef = useRef<HTMLIFrameElement>(null);
	const [ready, setReady] = useState(false);
	const [loading] = useState(() => delayRender("Loading the custom scene"));

	const onLoad = useCallback(() => {
		const target = frameRef.current?.contentWindow as SceneWindow | null;
		if (!target) return;
		const started = Date.now();
		const wait = async () => {
			try {
				await target.document.fonts.ready;
				while (typeof target.renderAt !== "function") {
					if (Date.now() - started > LOAD_TIMEOUT_MS)
						throw new Error(
							"The scene never defined window.renderAt(seconds).",
						);
					await new Promise((resolve) => setTimeout(resolve, 50));
				}
				setReady(true);
				continueRender(loading);
			} catch (error) {
				cancelRender(error);
			}
		};
		void wait();
	}, [loading]);

	useEffect(() => {
		if (!ready) return;
		const target = frameRef.current?.contentWindow as SceneWindow | null;
		if (!target?.renderAt) return;
		const handle = delayRender(`Drawing the scene at frame ${frame}`);
		let done = false;
		const draw = async () => {
			try {
				// Only a real promise is awaited: animation libraries return
				// "thenable" timelines that never settle while paused.
				const drawn = target.renderAt?.(frame / fps);
				if (drawn instanceof Promise || drawn instanceof target.Promise)
					await drawn;
				await target.document.fonts.ready;
				// Reading layout flushes pending style changes before the screenshot.
				void target.document.body?.offsetHeight;
			} catch (error) {
				cancelRender(error);
				return;
			}
			done = true;
			continueRender(handle);
		};
		void draw();
		return () => {
			if (!done) continueRender(handle);
		};
	}, [frame, fps, ready]);

	return (
		<AbsoluteFill
			style={{ backgroundColor: transparent ? "transparent" : "#000000" }}
		>
			<iframe
				ref={frameRef}
				title="scene"
				srcDoc={html}
				onLoad={onLoad}
				style={{
					// Out of the flex flow: a stage taller than the output must not shrink.
					position: "absolute",
					top: 0,
					left: 0,
					width: designWidth,
					height: Math.round((designWidth * height) / width),
					transform: `scale(${width / designWidth})`,
					transformOrigin: "0 0",
					border: 0,
					backgroundColor: "transparent",
				}}
			/>
		</AbsoluteFill>
	);
};
