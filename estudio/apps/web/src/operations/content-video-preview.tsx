"use client";

import { Play } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { useI18n } from "../i18n/i18n-provider";

export function ContentVideoPreview({
	src,
	name,
	onDuration,
}: {
	src: string;
	name: string;
	onDuration?: (duration: number) => void;
}) {
	const { locale } = useI18n();
	const pt = locale === "pt-BR";
	const label = pt ? "Assistir prévia" : "Play preview";
	const video = useRef<HTMLVideoElement>(null);
	const button = useRef<HTMLButtonElement>(null);
	const pending = useRef(false);
	const recoverFocus = useRef(false);
	const [started, setStarted] = useState(false);
	const [error, setError] = useState(false);

	useEffect(() => {
		if (error && recoverFocus.current) {
			if (document.activeElement === video.current || document.activeElement === document.body) {
				button.current?.focus({ preventScroll: true });
			}
			recoverFocus.current = false;
		}
	}, [error]);

	function failed() {
		pending.current = false;
		recoverFocus.current = document.activeElement === video.current;
		setStarted(false);
		setError(true);
	}

	async function play() {
		const media = video.current;
		if (!media || pending.current) return;
		pending.current = true;
		try {
			if (media.error) media.load();
			await media.play();
		} catch {
			failed();
		} finally {
			pending.current = false;
		}
	}

	return (
		<>
			<video
				ref={video}
				src={src}
				preload="metadata"
				playsInline
				controls={started}
				tabIndex={started ? 0 : -1}
				aria-label={`${pt ? "Prévia de" : "Preview of"} ${name}`}
				onLoadedMetadata={({ currentTarget }) => {
					if (Number.isFinite(currentTarget.duration)) {
						onDuration?.(currentTarget.duration);
					}
				}}
				onPlay={({ currentTarget }) => {
					if (button.current && document.activeElement === button.current) {
						currentTarget.focus({ preventScroll: true });
					}
					setStarted(true);
					setError(false);
					document.querySelectorAll<HTMLVideoElement>(".ops-content-video video").forEach((other) => {
						if (other !== currentTarget) other.pause();
					});
				}}
				onError={failed}
			/>
			{!started && (
				<button
					ref={button}
					type="button"
					className="ops-content-play"
					aria-label={`${label}: ${name}`}
					onClick={() => void play()}
				>
					<Play size={24} fill="currentColor" aria-hidden />
					<span>{label}</span>
				</button>
			)}
			{error && (
				<span className="ops-content-play-error" role="status">
					{pt ? "Não foi possível reproduzir. Tente novamente." : "Could not play the preview. Try again."}
				</span>
			)}
		</>
	);
}
