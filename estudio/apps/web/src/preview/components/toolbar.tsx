"use client";

import { useState, useEffect } from "react";
import { useEditor } from "@/editor/use-editor";
import { formatTimecode } from "opencut-wasm";
import { invokeAction } from "@/actions";
import { EditableTimecode } from "@/components/editable-timecode";
import { Button } from "@/components/ui/button";
import {
	FullScreenIcon,
	PauseIcon,
	PlayIcon,
} from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import { Separator } from "@/components/ui/separator";
import {
	Select,
	SelectTrigger,
	SelectContent,
	SelectItem,
	SelectSeparator,
} from "@/components/ui/select";
import { PREVIEW_ZOOM_PRESETS } from "@/preview/zoom";
import { usePreviewViewport } from "./preview-viewport";
import type { MediaTime } from "@/wasm";

export function PreviewToolbar({
	onToggleFullscreen,
}: {
	onToggleFullscreen: () => void;
}) {
	return (
		<div className="@container w-full min-w-0 shrink-0 overflow-hidden">
			<div className="flex min-w-0 items-center justify-between gap-1.5 px-2 py-1.5 @[420px]:grid @[420px]:grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)] @[420px]:gap-2 @[420px]:px-5 @[420px]:pt-5 @[420px]:pb-3">
				<TimecodeDisplay />
				<PlayPauseButton />
				<div className="hidden min-w-0 items-center justify-end gap-2.5 justify-self-end @[420px]:flex">
					<span className="text-muted-foreground hidden truncate text-xs whitespace-nowrap @[540px]:inline-flex">
						Prévia: Canvas
					</span>
					<Separator
						orientation="vertical"
						className="hidden h-4 @[540px]:inline-flex"
					/>
					<ZoomSelect />
					<Separator orientation="vertical" className="h-4" />
					{/* v0.4.0 */}
					{/* <GridPopover>
						<Button
							variant={activeGuideDefinition ? "secondary" : "text"}
							size="icon"
						>
							{activeGuideDefinition ? (
								activeGuideDefinition.renderTriggerIcon()
							) : (
								<HugeiconsIcon icon={GridTableIcon} />
							)}
						</Button>
					</GridPopover> */}
					<Button
						variant="text"
						size="icon"
						className="shrink-0"
						onClick={onToggleFullscreen}
					>
						<HugeiconsIcon icon={FullScreenIcon} />
					</Button>
				</div>
			</div>
		</div>
	);
}

function TimecodeDisplay() {
	const editor = useEditor();
	const totalDuration = useEditor((e) => e.timeline.getTotalDuration());
	const fps = useEditor((e) => e.project.getActive().settings.fps);
	const [currentTime, setCurrentTime] = useState<MediaTime>(() =>
		editor.playback.getCurrentTime(),
	);

	useEffect(() => {
		const unsubscribeUpdate = editor.playback.onUpdate(setCurrentTime);
		const unsubscribeSeek = editor.playback.onSeek(setCurrentTime);
		return () => {
			unsubscribeUpdate();
			unsubscribeSeek();
		};
	}, [editor.playback]);

	return (
		<div className="flex min-w-0 items-center overflow-hidden tabular-nums">
			<EditableTimecode
				time={currentTime}
				duration={totalDuration}
				format="HH:MM:SS:FF"
				fps={fps}
				onTimeChange={({ time }) => editor.playback.seek({ time })}
				className="truncate text-center text-[11px] tabular-nums @[420px]:text-xs"
			/>
			<span className="text-muted-foreground shrink-0 px-1 font-mono text-[11px] @[420px]:px-2 @[420px]:text-xs">
				/
			</span>
			<span className="text-muted-foreground truncate font-mono text-[11px] tabular-nums @[420px]:text-xs">
				{formatTimecode({
					time: totalDuration,
					format: "HH:MM:SS:FF",
					rate: fps,
				})}
			</span>
		</div>
	);
}

function ZoomSelect() {
	const { isAtFit, zoomPercent, fitToScreen, setViewportPercent } =
		usePreviewViewport();

	const displayLabel = isAtFit ? "Fit" : `${zoomPercent}%`;

	const onValueChange = (value: string) => {
		if (value === "fit") {
			fitToScreen();
		} else {
			setViewportPercent({ percent: Number(value) });
		}
	};

	return (
		<Select
			value={isAtFit ? "fit" : String(zoomPercent)}
			onValueChange={onValueChange}
		>
			<SelectTrigger className="tabular-nums">{displayLabel}</SelectTrigger>
			<SelectContent>
				<SelectItem value="fit">Fit</SelectItem>
				<SelectSeparator />
				{PREVIEW_ZOOM_PRESETS.map((preset) => (
					<SelectItem key={preset} value={String(preset)}>
						{preset}%
					</SelectItem>
				))}
			</SelectContent>
		</Select>
	);
}

function PlayPauseButton() {
	const isPlaying = useEditor((e) => e.playback.getIsPlaying());

	return (
		<Button
			variant="text"
			size="icon"
			className="shrink-0"
			onClick={() => invokeAction("toggle-play")}
		>
			<HugeiconsIcon icon={isPlaying ? PauseIcon : PlayIcon} />
		</Button>
	);
}
