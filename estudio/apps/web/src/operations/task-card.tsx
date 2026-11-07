"use client";

import { useRef, useState, type ReactNode } from "react";
import {
	Clock3,
	Film,
	Layers,
	Music4,
	Scissors,
	Subtitles,
	Volume2,
} from "lucide-react";
import { assetUrl, crmAiPost, workspaceRequest } from "./client";
import type { EditTask } from "./types";

export function taskProviderLabel(
	providerChoice?: EditTask["providerChoice"],
): "OpenAI" | "Claude" | "Agente IA" {
	return providerChoice === "openai"
		? "OpenAI"
		: providerChoice === "claude"
			? "Claude"
			: "Agente IA";
}

export function taskExtraMetaLabels(
	task: Pick<EditTask, "sourceAssetIds" | "elevenLabs">,
): string[] {
	const items: string[] = [];
	if (task.sourceAssetIds && task.sourceAssetIds.length > 1) {
		items.push(`Compilado · ${task.sourceAssetIds.length} vídeos`);
	}
	if (task.elevenLabs?.enabled) {
		items.push("Locução ElevenLabs");
	}
	return items;
}

export function canOpenTaskTimeline(
	task: Pick<EditTask, "projectId" | "status">,
): boolean {
	return Boolean(
		task.projectId && task.status !== "editing" && task.status !== "queued",
	);
}

export async function cancelEditTask(taskId: string): Promise<void> {
	void crmAiPost({ action: "cancel_editor_agent", taskId }).catch(() => {});
	await workspaceRequest({ action: "cancel_edit", taskId });
}

/**
 * The card that stands for one edit anywhere in the workspace.
 *
 * Claude's report is a wall of text — useful when something goes wrong, unreadable as a
 * list. What the person actually scans for is "which video is this, how long, what was
 * done to it", so the thumbnail and a few numbers lead, and the report waits behind a
 * disclosure.
 */

function formatDuration(seconds: number | null) {
	if (!seconds || !Number.isFinite(seconds)) return null;
	const total = Math.round(seconds);
	return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, "0")}`;
}

const relative = new Intl.RelativeTimeFormat("pt-BR", { numeric: "auto" });
const STEPS: Array<[number, Intl.RelativeTimeFormatUnit]> = [
	[60, "second"],
	[60, "minute"],
	[24, "hour"],
	[7, "day"],
];

export function formatWhen(value?: string) {
	if (!value) return "";
	const stamp = new Date(value).getTime();
	if (!Number.isFinite(stamp)) return "";
	let amount = (stamp - Date.now()) / 1000;
	for (const [size, unit] of STEPS) {
		if (Math.abs(amount) < size) return relative.format(Math.round(amount), unit);
		amount /= size;
	}
	return relative.format(Math.round(amount), "week");
}

/**
 * Counts Claude wrote in her report. They are read, never required: a report that does not
 * mention cuts simply shows no cut chip.
 */
export function readReport(message?: string) {
	const find = (pattern: RegExp) => {
		const match = message?.match(pattern);
		const value = match ? Number(match[1].replace(",", ".")) : Number.NaN;
		return Number.isFinite(value) ? value : null;
	};
	return {
		cuts: find(/cortes(?:\s+criados)?[^0-9]{0,20}(\d+)/i),
		captions: find(/legendas[^0-9]{0,40}(\d+)/i),
		sounds: find(/sons[^0-9]{0,30}(\d+)/i),
		layers: find(/(?:camadas visuais|elementos na cena[^0-9]{0,20})[^0-9]{0,10}(\d+)/i),
		duration: find(/dura[çc][ãa]o final[^0-9]{0,20}([\d.,]+)/i),
	};
}

/** A muted frame of the video that plays while the pointer is over it. */
export function TaskThumbnail({
	assetId,
	onDuration,
	className = "",
}: {
	assetId?: string;
	onDuration?: (seconds: number) => void;
	className?: string;
}) {
	const video = useRef<HTMLVideoElement>(null);
	if (!assetId) {
		return (
			<div className={"ops-task-thumb empty " + className}>
				<Film size={18} />
			</div>
		);
	}
	return (
		<div
			className={"ops-task-thumb " + className}
			onMouseEnter={() => {
				const element = video.current;
				if (element) void element.play().catch(() => undefined);
			}}
			onMouseLeave={() => {
				const element = video.current;
				if (!element) return;
				element.pause();
				element.currentTime = Math.min(0.5, element.duration || 0.5);
			}}
		>
			<video
				ref={video}
				// Starting at half a second avoids the black first frame most cameras record.
				src={assetUrl(assetId) + "#t=0.5"}
				preload="metadata"
				muted
				loop
				playsInline
				onLoadedMetadata={({ currentTarget }) => {
					if (Number.isFinite(currentTarget.duration))
						onDuration?.(currentTarget.duration);
				}}
			/>
		</div>
	);
}

export function TaskChips({
	task,
	duration,
	compact = false,
}: {
	task: EditTask;
	duration: number | null;
	compact?: boolean;
}) {
	const report = readReport(task.message);
	const length = formatDuration(duration ?? report.duration);
	const chips: Array<{ icon: ReactNode; label: string; title: string }> = [];
	if (task.sourceAssetIds && task.sourceAssetIds.length > 1) {
		chips.push({
			icon: <Film size={12} />,
			label: `Compilado · ${task.sourceAssetIds.length} vídeos`,
			title: `Reel compilado de ${task.sourceAssetIds.length} vídeos`,
		});
	}
	if (task.elevenLabs?.enabled) {
		chips.push({
			icon: <Volume2 size={12} />,
			label: "Locução ElevenLabs",
			title: task.elevenLabs.voiceName
				? `Locução ElevenLabs · ${task.elevenLabs.voiceName}`
				: "Locução ElevenLabs",
		});
	}
	if (length) chips.push({ icon: <Clock3 size={12} />, label: length, title: "Duração" });
	if (report.cuts)
		chips.push({
			icon: <Scissors size={12} />,
			label: String(report.cuts),
			title: "Cortes",
		});
	if (report.captions)
		chips.push({
			icon: <Subtitles size={12} />,
			label: String(report.captions),
			title: "Legendas",
		});
	if (report.sounds)
		chips.push({
			icon: <Music4 size={12} />,
			label: String(report.sounds),
			title: "Efeitos sonoros",
		});
	if (!compact && report.layers)
		chips.push({
			icon: <Layers size={12} />,
			label: String(report.layers),
			title: "Camadas na cena",
		});
	if (!chips.length) return null;
	return (
		<div className="ops-task-chips">
			{chips.slice(0, compact ? 4 : 7).map((chip) => (
				<span key={chip.title} title={chip.title}>
					{chip.icon}
					{chip.label}
				</span>
			))}
		</div>
	);
}

/** Agent's full report, out of the way until someone wants it. */
export function TaskReport({
	message,
	providerChoice,
}: {
	message?: string;
	providerChoice?: EditTask["providerChoice"];
}) {
	if (!message?.trim()) return null;
	const label = taskProviderLabel(providerChoice);
	return (
		<details className="ops-task-report">
			<summary>Relatório · {label}</summary>
			<p>{message}</p>
		</details>
	);
}

/** The measured length of one asset, forgotten as soon as the card shows another. */
export function useAssetDuration(assetId?: string) {
	const [measured, setMeasured] = useState<{
		assetId?: string;
		seconds: number | null;
	}>({ assetId, seconds: null });
	const seconds = measured.assetId === assetId ? measured.seconds : null;
	const remember = (value: number) => setMeasured({ assetId, seconds: value });
	return [seconds, remember] as const;
}
