"use client";

import { useState } from "react";
import { toast } from "sonner";
import { ArrowUpDown } from "lucide-react";
import { Button } from "@/components/ui/button";
import { useEditor } from "@/editor/use-editor";
import { cn } from "@/utils/ui";
import {
	applySplitLayout,
	canPlaceInLayout,
	clearSplitLayout,
	resolveLayoutTargets,
	type LayoutTarget,
} from "../apply";
import {
	AUDIO_CHOICES,
	DIVIDER_CHOICES,
	defaultSplitSettings,
	type SplitSettings,
} from "../settings";
import { SPLIT_LAYOUTS, type SplitLayout } from "../split-layouts";
import { LayoutPreview } from "./layout-preview";

/**
 * Split screen inside the Editor: pick two clips, say who leads, choose a frame.
 *
 * The first clip selected is the main one — it keeps leading the edit even when the
 * areas are swapped, which is the same rule the guided flow uses.
 */

export function LayoutsView() {
	const editor = useEditor();
	const selected = useEditor((instance) =>
		instance.selection.getSelectedElements(),
	);
	const [settings, setSettings] = useState<SplitSettings>(() =>
		defaultSplitSettings(),
	);
	const [busy, setBusy] = useState("");

	const targets = resolveLayoutTargets({ editor, placements: selected }).filter(
		(target) => canPlaceInLayout(target.element),
	);
	const pair: [LayoutTarget, LayoutTarget] | null =
		targets.length === 2 ? [targets[0], targets[1]] : null;

	const apply = (layout: SplitLayout) => {
		if (!pair) {
			toast.error("Selecione dois clipes (vídeo ou foto) na linha do tempo.");
			return;
		}
		setBusy(layout.id);
		try {
			const result = applySplitLayout({
				editor,
				layout,
				settings: { ...settings, layoutId: layout.id },
				main: pair[0],
				support: pair[1],
			});
			setSettings((current) => ({ ...current, layoutId: layout.id }));
			toast.success(
				result.warning
					? `${layout.name} aplicado. ${result.warning}`
					: `${layout.name} aplicado. Ctrl+Z desfaz.`,
			);
		} catch (error) {
			toast.error(
				error instanceof Error ? error.message : "Não foi possível aplicar.",
			);
		} finally {
			setBusy("");
		}
	};

	return (
		<div className="flex h-full flex-col gap-3 overflow-y-auto p-4">
			<div>
				<strong className="text-sm">Tela dividida</strong>
				<p className="text-muted-foreground mt-1 text-[11px] leading-4">
					Selecione dois clipes na linha do tempo. O primeiro é o principal: ele
					conduz a edição mesmo se você trocar as posições.
				</p>
			</div>
			<p
				className={cn(
					"rounded-md border px-2.5 py-2 text-[11px]",
					pair
						? "border-primary/40 text-primary"
						: "text-muted-foreground border-dashed",
				)}
			>
				{pair
					? `Principal: ${pair[0].element.name} · Apoio: ${pair[1].element.name}`
					: `Selecionados: ${selected.length}. Segure Ctrl e clique no segundo clipe.`}
			</p>

			<label className="flex flex-col gap-1 text-[11px]">
				O que será ouvido?
				<select
					className="bg-card rounded-md border px-2 py-1.5 text-xs"
					value={settings.audio}
					onChange={(event) => {
						const choice = AUDIO_CHOICES.find(
							(item) => item.id === event.target.value,
						);
						if (choice) setSettings({ ...settings, audio: choice.id });
					}}
				>
					{AUDIO_CHOICES.map((choice) => (
						<option key={choice.id} value={choice.id}>
							{choice.label}
						</option>
					))}
				</select>
			</label>

			<label className="flex flex-col gap-1 text-[11px]">
				Divisória
				<select
					className="bg-card rounded-md border px-2 py-1.5 text-xs"
					value={settings.divider}
					onChange={(event) => {
						const choice = DIVIDER_CHOICES.find(
							(item) => item.id === event.target.value,
						);
						if (choice) setSettings({ ...settings, divider: choice.id });
					}}
				>
					{DIVIDER_CHOICES.map((choice) => (
						<option key={choice.id} value={choice.id}>
							{choice.label}
						</option>
					))}
				</select>
			</label>

			<Button
				variant={settings.swapped ? "secondary" : "outline"}
				size="sm"
				onClick={() => setSettings({ ...settings, swapped: !settings.swapped })}
			>
				<ArrowUpDown size={14} />
				{settings.swapped ? "Principal na área 2" : "Principal na área 1"}
			</Button>

			<div className="grid grid-cols-2 gap-3">
				{SPLIT_LAYOUTS.map((layout) => (
					<button
						key={layout.id}
						type="button"
						disabled={!pair || busy === layout.id}
						onClick={() => apply(layout)}
						className="group bg-card hover:border-primary flex flex-col gap-2 rounded-xl border p-2 text-left transition-colors disabled:opacity-60"
					>
						<LayoutPreview layout={layout} />
						<span className="text-xs font-semibold">{layout.name}</span>
						<span className="text-muted-foreground text-[10px] leading-4">
							{layout.detail}
						</span>
					</button>
				))}
			</div>
			<p className="text-muted-foreground text-[10px] leading-4">
				Cada clipe é recortado para a sua área, sem distorcer. O principal
				define a duração: um apoio mais longo é aparado, e um mais curto se
				repete.
			</p>
			<Button
				variant="outline"
				size="sm"
				disabled={!targets.length}
				onClick={() => {
					clearSplitLayout({ editor, targets });
					toast.success("Enquadramento restaurado.");
				}}
			>
				Voltar para tela cheia
			</Button>
		</div>
	);
}
