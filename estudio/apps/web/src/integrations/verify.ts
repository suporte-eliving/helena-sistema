import type { EditorCore } from "@/core";
import { getGraphicDefinition } from "@/graphics";
import { createTimelineAudioBuffer } from "@/media/audio";
import { getAudioBufferPeak } from "@/media/audio-mastering";
import {
	DEFAULT_LOUDNESS_TARGET_LUFS,
	loudnessGainDb,
	measureIntegratedLoudness,
} from "@/media/loudness";
import { getVisibleElementsWithBounds } from "@/preview/element-bounds";
import { getSourceSpanAtClipTime } from "@/retime";
import { faceBoxOnCanvas } from "@/scenes/face-placement";
import type { TimelineElement, VideoElement } from "@/timeline";
import {
	buildEnergyEnvelope,
	silenceThreshold,
} from "@/transcription/word-onsets";
import {
	findCrowded,
	findCutsInSound,
	findOverlaps,
	findSilences,
	overlapShare,
	safeZone,
	sidesOutside,
} from "@/verification/checks";
import { measureSpeakerFace } from "@/vision/face-detection";
import { TICKS_PER_SECOND } from "@/wasm";
import { schemas } from "./catalog";
import { audioInput, hasNoSpeechInScene, start } from "./operations";

const MAX_LISTED = 20;
const MAX_TEXTS_CHECKED = 60;
/** A caption may brush the chin; covering this much of the face is a problem. */
const FACE_COVER_LIMIT = 0.15;
const MIN_SOUND_GAP_SECONDS = 0.65;

type Status = "pass" | "warn" | "skipped";

/** Timeline ticks → seconds, to the millisecond. */
const seconds = (time: number) =>
	Math.round((time / TICKS_PER_SECOND) * 1000) / 1000;

function numberParam({
	element,
	key,
	fallback,
}: {
	element: TimelineElement;
	key: string;
	fallback: number;
}): number {
	const value = element.params[key];
	return typeof value === "number" && Number.isFinite(value) ? value : fallback;
}

/** True when `next` continues `previous` in the same source without a jump. */
function playsStraightThrough({
	previous,
	next,
}: {
	previous: TimelineElement;
	next: TimelineElement;
}): boolean {
	if (
		!("mediaId" in previous) ||
		!("mediaId" in next) ||
		previous.mediaId !== next.mediaId ||
		previous.startTime + previous.duration !== next.startTime
	) {
		return false;
	}
	const retime = "retime" in previous ? previous.retime : undefined;
	const sourceEnd =
		previous.trimStart +
		getSourceSpanAtClipTime({ clipTime: previous.duration, retime });
	// Within a couple of milliseconds: the split snaps source time to ticks.
	return Math.abs(sourceEnd - next.trimStart) <= TICKS_PER_SECOND * 0.002;
}

/**
 * Measures the current edit instead of trusting that it looks right: leftover
 * pauses, cuts that land in sound, loudness, text over the speaker's face or
 * outside the platform's safe zone, crowded sound effects and scenes that
 * overlap. Read-only; never changes the timeline.
 */
export function verifyTimeline({
	editor,
	input,
	source = "local",
}: {
	editor: EditorCore;
	input: unknown;
	source?: "MCP" | "local";
}) {
	const args = schemas.verify_timeline.parse(input);
	const maxPause = args.maxPauseSeconds ?? 0.25;
	return start({
		editor,
		source,
		kind: "Conferência / Verification",
		run: async ({ context, signal, progress }) => {
			const scene = editor.scenes.getActiveScene();
			const { tracks } = scene;
			const project = editor.project.getActive();
			const { canvasSize } = project.settings;
			const assets = editor.media.getAssets();
			const durationTime = editor.timeline.getTotalDuration();
			const warnings: string[] = [];

			// --- Voice: leftover pauses and cuts that land in sound.
			progress({ stage: "Ouvindo a voz / Reading the voice", progress: 10 });
			const mainHasAudio =
				!tracks.main.muted &&
				tracks.main.elements.some(
					(element) =>
						element.type === "video" &&
						!element.params.muted &&
						element.isSourceAudioEnabled !== false &&
						assets.some(
							(asset) =>
								asset.id === element.mediaId && asset.hasAudio !== false,
						),
				);
			const sceneHasNoSpeech = hasNoSpeechInScene({
				projectId: context.projectId,
				sceneId: context.sceneId,
			});
			let silences: ReturnType<typeof findSilences> = [];
			let cutSeconds: number[] = [];
			let cutsInSound: number[] = [];
			let voiceSkipped = false;

			if (!args.trackId && (!mainHasAudio || sceneHasNoSpeech)) {
				voiceSkipped = true;
			} else {
				try {
					const voice = await audioInput({
						editor,
						context,
						signal,
						trackId:
							args.trackId ?? (mainHasAudio ? tracks.main.id : undefined),
					});
					if (sceneHasNoSpeech && !args.trackId) {
						voiceSkipped = true;
					} else {
						const envelope = buildEnergyEnvelope({
							samples: voice.samples,
							sampleRate: voice.sampleRate,
						});
						const threshold = silenceThreshold({ envelope });
						silences = findSilences({
							envelope,
							threshold,
							minSeconds: maxPause,
						});
						const voiceTrack =
							[tracks.main, ...tracks.overlay, ...tracks.audio].find(
								(track) => track.id === voice.trackId,
							) ?? tracks.main;
						// A clip split in two that still plays the source straight through
						// (the speaker frame does this) is not a cut anyone can hear.
						const ordered = voiceTrack.elements
							.slice()
							.sort((a, b) => a.startTime - b.startTime);
						cutSeconds = ordered
							.filter((element, index) => {
								const previous = ordered[index - 1];
								if (!previous) return false;
								return !playsStraightThrough({ previous, next: element });
							})
							.map((element) => seconds(element.startTime));
						cutsInSound = findCutsInSound({
							envelope,
							threshold,
							cutSeconds,
						});
					}
				} catch (error) {
					if (signal.aborted) throw error;
					voiceSkipped = true;
					silences = [];
					cutSeconds = [];
					cutsInSound = [];
				}
			}

			// --- Mix: loudness and peak of what an export would contain.
			progress({ stage: "Medindo o volume / Measuring loudness", progress: 35 });
			const mix = await createTimelineAudioBuffer({
				tracks,
				mediaAssets: assets,
				duration: durationTime,
			});
			signal.throwIfAborted();
			const integrated = mix
				? measureIntegratedLoudness({
						channels: Array.from({ length: mix.numberOfChannels }, (_, channel) =>
							mix.getChannelData(channel),
						),
						sampleRate: mix.sampleRate,
					})
				: Number.NEGATIVE_INFINITY;
			const peak = mix ? getAudioBufferPeak({ audioBuffer: mix }) : 0;

			// --- Picture: text against the face and the safe zone.
			progress({ stage: "Olhando os textos / Checking text", progress: 55 });
			const texts = [...tracks.overlay, tracks.main]
				.flatMap((track) =>
					track.elements.map((element) => ({ trackId: track.id, element })),
				)
				.filter(({ element }) => element.type === "text")
				.slice(0, MAX_TEXTS_CHECKED);
			const zone = safeZone({
				canvasWidth: canvasSize.width,
				canvasHeight: canvasSize.height,
			});
			const outsideSafeZone: Array<Record<string, unknown>> = [];
			const overFace: Array<Record<string, unknown>> = [];
			let facesFound = 0;
			for (const { trackId, element } of texts) {
				signal.throwIfAborted();
				const middle = element.startTime + element.duration / 2;
				const middleSeconds = seconds(middle);
				const visible = getVisibleElementsWithBounds({
					tracks,
					currentTime: middle,
					canvasSize,
					mediaAssets: assets,
				}).find((entry) => entry.elementId === element.id);
				if (!visible) continue;
				const box = {
					left: visible.bounds.cx - Math.abs(visible.bounds.width) / 2,
					right: visible.bounds.cx + Math.abs(visible.bounds.width) / 2,
					top: visible.bounds.cy - Math.abs(visible.bounds.height) / 2,
					bottom: visible.bounds.cy + Math.abs(visible.bounds.height) / 2,
				};
				const label = String(element.params.content ?? element.name).slice(0, 40);
				const sides = sidesOutside({ box, zone });
				if (sides.length > 0) {
					outsideSafeZone.push({
						trackId,
						elementId: element.id,
						text: label,
						atSeconds: middleSeconds,
						sides,
					});
				}

				const clip = tracks.main.elements.find(
					(candidate): candidate is VideoElement =>
						candidate.type === "video" &&
						candidate.startTime <= middle &&
						candidate.startTime + candidate.duration > middle,
				);
				const asset = clip
					? assets.find((candidate) => candidate.id === clip.mediaId)
					: undefined;
				if (!clip || !asset?.width || !asset.height) continue;
				const measured = await measureSpeakerFace({
					editor,
					startSeconds: Math.max(0, middleSeconds - 0.05),
					endSeconds: middleSeconds + 0.05,
					samples: 1,
				});
				if (!measured.face) continue;
				facesFound++;
				const faceBox = faceBoxOnCanvas({
					canvasWidth: canvasSize.width,
					canvasHeight: canvasSize.height,
					sourceWidth: asset.width,
					sourceHeight: asset.height,
					scale: numberParam({ element: clip, key: "transform.scaleY", fallback: 1 }),
					positionX: numberParam({ element: clip, key: "transform.positionX", fallback: 0 }),
					positionY: numberParam({ element: clip, key: "transform.positionY", fallback: 0 }),
					face: measured.face,
				});
				const covered = overlapShare({ inner: faceBox, outer: box });
				if (covered > FACE_COVER_LIMIT) {
					overFace.push({
						trackId,
						elementId: element.id,
						text: label,
						atSeconds: middleSeconds,
						faceCovered: Math.round(covered * 100) / 100,
					});
				}
			}

			// --- Timing: crowded sound effects and overlapping scenes.
			progress({ stage: "Conferindo tempos / Checking timing", progress: 90 });
			const isTemplateNativeAudio = (element: TimelineElement): boolean => {
				if (element.type !== "audio" || element.sourceType !== "library") {
					return false;
				}
				const candidateRefs = [
					element.sourceUrl,
					typeof element.params.mediaUrl === "string"
						? element.params.mediaUrl
						: "",
					typeof element.params.src === "string" ? element.params.src : "",
					element.name,
				];
				return candidateRefs.some(
					(ref) =>
						ref.includes("/editing-templates/music/") ||
						ref.includes("/editing-templates/sfx/"),
				);
			};
			const effectStarts = tracks.audio
				.flatMap((track) => track.elements)
				.filter(
					(element) =>
						element.type === "audio" &&
						element.sourceType === "library" &&
						!isTemplateNativeAudio(element),
				)
				.map((element) => seconds(element.startTime));
			const crowded = findCrowded({
				seconds: effectStarts,
				minGapSeconds: MIN_SOUND_GAP_SECONDS,
			});
			const sceneClips = tracks.overlay
				.flatMap<TimelineElement>((track) => track.elements)
				.filter(
					(element) =>
						element.type === "graphic" &&
						getGraphicDefinition({ definitionId: element.definitionId }).kind ===
							"scene",
				)
				.map((element) => ({
					name: element.name,
					startSeconds: seconds(element.startTime),
					endSeconds: seconds(element.startTime + element.duration),
				}));
			const overlapping = findOverlaps({ items: sceneClips });

			const status = (problem: boolean): Status => (problem ? "warn" : "pass");
			const loudnessKnown = Number.isFinite(integrated);
			const exportGain = loudnessKnown
				? loudnessGainDb({
						measuredLufs: integrated,
						targetLufs: DEFAULT_LOUDNESS_TARGET_LUFS,
					})
				: 0;
			if (silences.length) warnings.push(`${silences.length} pause(s) of ${maxPause} s or more`);
			if (cutsInSound.length) warnings.push(`${cutsInSound.length} cut(s) land in sound`);
			if (overFace.length) warnings.push(`${overFace.length} text(s) over the face`);
			if (outsideSafeZone.length) warnings.push(`${outsideSafeZone.length} text(s) outside the safe zone`);
			if (crowded.length) warnings.push(`${crowded.length} pair(s) of sound effects too close`);
			if (overlapping.length) warnings.push(`${overlapping.length} pair(s) of scenes overlap`);

			return {
				ok: warnings.length === 0,
				warnings,
				durationSeconds: seconds(durationTime),
				checks: {
					pauses: {
						status: voiceSkipped ? "skipped" : status(silences.length > 0),
						limitSeconds: maxPause,
						count: silences.length,
						items: silences.slice(0, MAX_LISTED),
					},
					cutsInSound: {
						status: voiceSkipped ? "skipped" : status(cutsInSound.length > 0),
						cuts: cutSeconds.length,
						count: cutsInSound.length,
						atSeconds: cutsInSound.slice(0, MAX_LISTED),
					},
					loudness: {
						status: loudnessKnown ? "pass" : "skipped",
						integratedLufs: loudnessKnown ? Math.round(integrated * 10) / 10 : null,
						samplePeakDb:
							peak > 0 ? Math.round(20 * Math.log10(peak) * 10) / 10 : null,
						exportTargetLufs: DEFAULT_LOUDNESS_TARGET_LUFS,
						exportGainDb: Math.round(exportGain * 10) / 10,
					},
					textOverFace: {
						status: texts.length === 0 ? "skipped" : status(overFace.length > 0),
						textsChecked: texts.length,
						facesFound,
						count: overFace.length,
						items: overFace.slice(0, MAX_LISTED),
					},
					textOutsideSafeZone: {
						status:
							texts.length === 0 ? "skipped" : status(outsideSafeZone.length > 0),
						count: outsideSafeZone.length,
						items: outsideSafeZone.slice(0, MAX_LISTED),
					},
					soundSpacing: {
						status: status(crowded.length > 0),
						effects: effectStarts.length,
						minGapSeconds: MIN_SOUND_GAP_SECONDS,
						tooClose: crowded.slice(0, MAX_LISTED),
					},
					sceneOverlap: {
						status: status(overlapping.length > 0),
						scenes: sceneClips.length,
						pairs: overlapping
							.slice(0, MAX_LISTED)
							.map(([first, second]) => [first.name, second.name, second.startSeconds]),
					},
				},
				limits:
					"Measured heuristics, not a full review: pauses and cuts are judged by audio energy (a cut flagged in sound may be a clean cut inside a breath; a breath counts as sound), text checks use each text clip's middle frame and the largest face, and programmed scenes are not checked against the face. A pass does not replace watching the video.",
			};
		},
	});
}
