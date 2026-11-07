"use client";

import { useEffect, useRef } from "react";
import { ArrowUpDown, ImagePlus, Play, Video } from "lucide-react";
import {
	AUDIO_CHOICES,
	DIVIDER_CHOICES,
	SPLIT_CANVASES,
	defaultAudioForLayout,
	slotIndexes,
	volumesFor,
	type SplitSettings,
} from "@/layouts/settings";
import { SPLIT_LAYOUTS, type SplitLayout } from "@/layouts/split-layouts";

/**
 * Everything a split screen needs, on one screen, with the result in view.
 *
 * The two files have roles, not places: the main one leads the edit wherever it sits,
 * and "Trocar posições" only moves the areas around.
 */

export interface SplitFile {
	name: string;
	url: string;
	image?: boolean;
	seconds?: number;
}

function clock(value?: number) {
	if (value === undefined) return "";
	const whole = Math.round(value);
	return `${Math.floor(whole / 60)}:${String(whole % 60).padStart(2, "0")}`;
}

/** What the person must know before queueing: the two clips do not last the same. */
export function durationNotice({
	main,
	support,
	settings,
}: {
	main?: SplitFile;
	support?: SplitFile;
	settings: SplitSettings;
}) {
	if (!main?.seconds || !support || support.image || !support.seconds)
		return "";
	if (support.seconds > main.seconds + 0.05)
		return `O apoio é mais longo (${clock(support.seconds)}) e será aparado em ${clock(main.seconds)}.`;
	if (support.seconds < main.seconds - 0.05)
		return settings.repeatSupport
			? `O apoio tem ${clock(support.seconds)} e vai repetir até ${clock(main.seconds)}.`
			: `O apoio acaba em ${clock(support.seconds)}; a área dele fica vazia depois disso.`;
	return "";
}

function Area({
	file,
	badge,
	style,
	videoRef,
}: {
	file?: SplitFile;
	badge: "Principal" | "Apoio";
	style: React.CSSProperties;
	videoRef?: React.Ref<HTMLVideoElement>;
}) {
	return (
		<div className={"ops-split-area" + (file ? " filled" : "")} style={style}>
			<span className="badge">{badge}</span>
			{file ? (
				file.image ? (
					// eslint-disable-next-line @next/next/no-img-element -- local preview of a local file
					<img src={file.url} alt="" />
				) : (
					// eslint-disable-next-line jsx-a11y/media-has-caption -- local preview of a local upload
					<video
						ref={videoRef}
						src={file.url + "#t=0.5"}
						preload="metadata"
						playsInline
					/>
				)
			) : (
				<div className="empty">
					{badge === "Principal" ? (
						<Video size={18} />
					) : (
						<ImagePlus size={18} />
					)}
					<strong>
						{badge === "Principal"
							? "Seu vídeo principal"
							: "Vídeo ou imagem de apoio"}
					</strong>
					<small>Envie para visualizar</small>
				</div>
			)}
		</div>
	);
}

export function SplitComposer({
	settings,
	onSettings,
	main,
	support,
	onPick,
	onRemove,
}: {
	settings: SplitSettings;
	onSettings: (next: SplitSettings) => void;
	main?: SplitFile;
	support?: SplitFile;
	onPick: (role: "main" | "support") => void;
	onRemove: (role: "main" | "support") => void;
}) {
	const layout: SplitLayout =
		SPLIT_LAYOUTS.find((item) => item.id === settings.layoutId) ??
		SPLIT_LAYOUTS[0];
	const canvas =
		SPLIT_CANVASES.find((item) => item.id === settings.canvasId) ??
		SPLIT_CANVASES[0];
	const slots = slotIndexes(settings);
	const mainVideo = useRef<HTMLVideoElement>(null);
	const supportVideo = useRef<HTMLVideoElement>(null);
	const playing = useRef(false);
	const volumes = volumesFor(settings.audio);

	// The preview is only honest if it obeys the audio choice.
	useEffect(() => {
		const gain = (db: number) => (db <= -60 ? 0 : Math.min(1, 10 ** (db / 20)));
		for (const [node, db] of [
			[mainVideo.current, volumes.main],
			[supportVideo.current, volumes.support],
		] as const) {
			if (!node) continue;
			node.volume = gain(db);
			node.muted = gain(db) === 0;
		}
	}, [volumes.main, volumes.support]);

	const toggle = () => {
		const nodes = [mainVideo.current, supportVideo.current].filter(
			(node): node is HTMLVideoElement => Boolean(node),
		);
		if (!nodes.length) return;
		playing.current = !playing.current;
		for (const node of nodes) {
			if (playing.current) {
				node.currentTime = 0;
				void node.play().catch(() => {});
			} else node.pause();
		}
	};

	const area = (index: 0 | 1) => {
		const slot = layout.slots[index];
		return {
			left: `${slot.x * 100}%`,
			top: `${slot.y * 100}%`,
			width: `${slot.width * 100}%`,
			height: `${slot.height * 100}%`,
		};
	};
	const notice = durationNotice({ main, support, settings });
	// The seam is where the second area begins: a row below, or a column to the right.
	const second = layout.slots[1];
	const seam: React.CSSProperties =
		second.y > 0
			? { left: 0, right: 0, top: `${second.y * 100}%` }
			: { top: 0, bottom: 0, left: `${second.x * 100}%` };

	return (
		<div className="ops-split">
			<div className="ops-split-controls">
				<div className="ops-field">
					Formato da tela
					<div
						className="ops-split-segmented"
						role="group"
						aria-label="Formato da tela"
					>
						{SPLIT_CANVASES.map((item) => (
							<button
								key={item.id}
								type="button"
								aria-pressed={item.id === settings.canvasId}
								className={item.id === settings.canvasId ? "active" : ""}
								onClick={() => onSettings({ ...settings, canvasId: item.id })}
							>
								{item.label}
							</button>
						))}
					</div>
				</div>

				<label className="ops-field">
					Composição
					<select
						value={settings.layoutId}
						onChange={(event) =>
							onSettings({
								...settings,
								layoutId: event.target.value,
								audio: defaultAudioForLayout(event.target.value),
							})
						}
					>
						{SPLIT_LAYOUTS.map((item) => (
							<option key={item.id} value={item.id}>
								{item.name}
							</option>
						))}
					</select>
					<small>{layout.detail}</small>
				</label>

				<div className="ops-field">
					Arquivos
					<div className="ops-split-slots">
						{(["main", "support"] as const).map((role) => {
							const file = role === "main" ? main : support;
							return (
								<div
									key={role}
									className={"ops-split-slot" + (file ? " filled" : "")}
								>
									<button type="button" onClick={() => onPick(role)}>
										{role === "main" ? (
											<Video size={16} />
										) : (
											<ImagePlus size={16} />
										)}
										<span>
											<strong>
												{role === "main"
													? "Vídeo principal"
													: "Vídeo ou imagem de apoio"}
											</strong>
											<small>
												{file
													? `${file.name}${file.image ? " · foto" : file.seconds ? ` · ${clock(file.seconds)}` : ""}`
													: role === "main"
														? "Conduz a edição, a transcrição e a legenda"
														: "Selecionar arquivo"}
											</small>
										</span>
									</button>
									{file && (
										<button
											type="button"
											className="clear"
											aria-label={`Remover ${file.name}`}
											onClick={() => onRemove(role)}
										>
											&times;
										</button>
									)}
								</div>
							);
						})}
					</div>
				</div>

				<label className="ops-field">
					O que será ouvido?
					<select
						value={settings.audio}
						onChange={(event) => {
							const choice = AUDIO_CHOICES.find(
								(item) => item.id === event.target.value,
							);
							if (choice) onSettings({ ...settings, audio: choice.id });
						}}
					>
						{AUDIO_CHOICES.map((choice) => (
							<option key={choice.id} value={choice.id}>
								{choice.label}
							</option>
						))}
					</select>
					<small>
						{
							AUDIO_CHOICES.find((choice) => choice.id === settings.audio)
								?.detail
						}
					</small>
				</label>

				<label className="ops-field">
					Divisória
					<select
						value={settings.divider}
						onChange={(event) => {
							const choice = DIVIDER_CHOICES.find(
								(item) => item.id === event.target.value,
							);
							if (choice) onSettings({ ...settings, divider: choice.id });
						}}
					>
						{DIVIDER_CHOICES.map((choice) => (
							<option key={choice.id} value={choice.id}>
								{choice.label}
							</option>
						))}
					</select>
				</label>
			</div>

			<div className="ops-split-preview">
				<div className="head">
					<span>Prévia</span>
					<span>{canvas.label}</span>
				</div>
				<div
					className={"frame divider-" + settings.divider}
					style={{
						aspectRatio: `${canvas.size.width} / ${canvas.size.height}`,
					}}
				>
					<Area
						file={main}
						badge="Principal"
						style={area(slots.main)}
						videoRef={mainVideo}
					/>
					<Area
						file={support}
						badge="Apoio"
						style={area(slots.support)}
						videoRef={supportVideo}
					/>
					{settings.divider !== "none" && (
						<span className="seam" style={seam} aria-hidden="true" />
					)}
				</div>
				{notice && <p className="notice">{notice}</p>}
				<div className="actions">
					<button
						type="button"
						onClick={() =>
							onSettings({ ...settings, swapped: !settings.swapped })
						}
					>
						<ArrowUpDown size={15} /> Trocar posições
					</button>
					<button type="button" onClick={toggle} disabled={!main && !support}>
						<Play size={15} /> Reproduzir
					</button>
				</div>
				<p className="hint">
					{settings.swapped
						? "Sua fala está na área 2 e continua conduzindo a edição."
						: "Sua fala está na área 1 e conduz a edição."}
				</p>
			</div>
		</div>
	);
}
