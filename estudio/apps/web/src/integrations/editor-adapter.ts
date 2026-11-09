import { describeAgentTemplates } from "@/templates/agent-templates";
import { estudioPath } from "@/lib/estudio-path";
import { finishEditRequest, useEditRequestStore } from "./edit-request";
import type { EditorCore } from "@/core";
import { AddTrackCommand } from "@/commands/timeline/track/add-track";
import { InsertElementCommand } from "@/commands/timeline/element/insert-element";
import { BatchCommand } from "@/commands/batch-command";
import {
	buildElementFromMedia,
	buildTextElement,
} from "@/timeline/element-utils";
import { buildLibraryAudioFromUrl } from "@/timeline/library-audio";
import { filterLibrary, loadSoundLibrary } from "@/sounds/library";
import {
	MUSIC_TRACKS,
	SOUND_BED_PROFILES,
	computeBeatGrid,
	findSoundBedProfileById,
	resolveMusicTrack,
	resolveSoundBedProfile,
	synthesizeProceduralSoundBed,
} from "@/sounds/music-library";
import type { CreateTimelineElement, TimelineElement } from "@/timeline";
import { mediaTimeFromSeconds, mediaTimeToSeconds } from "@/wasm";
import { schemas, type ToolName } from "./catalog";
import {
	analyzeTimeline,
	applyCleanup,
	transcribeTimeline,
	generateCaptions,
	generateStyledCaptions,
	duckMusic,
	reorderMainClips,
	getOperation,
	cancelOperation,
	exportVideo,
	importWorkspaceAsset,
	addCustomScene,
	addTemplateScene,
	generateElevenLabsVoiceover,
	useOperationStore,
} from "./operations";
import { effectsRegistry } from "@/effects";
import {
	applyMotion,
	applyColorGrade,
	animateElement,
	setClipSpeed,
	setClipsSpeed,
	editGuard,
} from "./editorial-commands";
import { coerceParamValue } from "@/params";
import {
	applyModel,
	applyModelStyle,
	applyModelToCaptions,
} from "@/templates/commands";
import { getModels, getModel } from "@/templates/store";
import { modelWarningLabels } from "@/templates/contract";
import { captureTimelineFrames } from "./vision";
import { applyEditingTemplate, getEditingTemplateContext, listEditingTemplates } from "@/templates/editing-commands";
import { buildRemotionSnapshot } from "@/remotion/snapshot";
import { enqueueRemotionRender } from "@/remotion/client";
import { HttpFileStorageAdapter } from "@/services/storage/http-adapter";
import { buildSceneElement, listScenes } from "@/scenes/commands";
import { addSceneWithSpeakerFrame } from "@/scenes/speaker-frame-flow";
import {
	MIN_LETTERING_BAND,
	captionTopDuring,
	placeSceneAwayFromFace,
} from "@/scenes/face-placement-flow";
import { InsertSceneCommand } from "@/scenes/insert-scene";
import { addEmphasisZoom } from "@/scenes/emphasis-zoom-flow";
import { placeBehindSpeaker } from "@/scenes/behind-speaker-flow";
import { findAttackSeconds, startForPeak } from "@/sounds/attack";
import { verifyTimeline } from "./verify";
import { getGraphicDefinition } from "@/graphics";

export function editorSnapshot({
	editor,
	options = {},
}: {
	editor: EditorCore;
	options?: {
		offset?: number;
		limit?: number;
		trackId?: string;
		includeAnimations?: boolean;
	};
}) {
	const project = editor.project.getActive();
	const scene = editor.scenes.getActiveScene();
	const tracks = [
		scene.tracks.main,
		...scene.tracks.overlay,
		...scene.tracks.audio,
	];
	const candidates = tracks
		.filter((t) => !options.trackId || options.trackId === t.id)
		.flatMap<TimelineElement>((t) => t.elements);
	const offset = options.offset ?? 0,
		limit = options.limit ?? 30;
	const visible = new Set(
		candidates.slice(offset, offset + limit).map((e) => e.id),
	);
	return {
		totalElementCount: tracks.reduce((n, t) => n + t.elements.length, 0),
		matchingElementCount: candidates.length,
		nextOffset: offset + limit < candidates.length ? offset + limit : null,
		project: {
			id: project.metadata.id,
			name: project.metadata.name,
			canvas: project.settings.canvasSize,
		},
		scene: { id: scene.id, name: scene.name },
		durationSeconds: mediaTimeToSeconds({
			time: editor.timeline.getTotalDuration(),
		}),
		canUndo: editor.command.canUndo(),
		canRedo: editor.command.canRedo(),
		operations: useOperationStore
			.getState()
			.operations.map(({ id, status, kind, progress }) => ({
				operationId: id,
				status,
				kind,
				progress,
			})),
		cleanupPlans: useOperationStore
			.getState()
			.plans.map(({ id, applied, candidates }) => ({
				cleanupPlanId: id,
				applied,
				candidateCount: candidates.length,
			})),
		rippleEditing: editor.command.isRippleEnabled,
		tracks: tracks
			.filter((t) => !options.trackId || options.trackId === t.id)
			.map((track) => ({
				id: track.id,
				name: track.name,
				type: track.type,
				muted: "muted" in track ? track.muted : false,
				hidden: "hidden" in track ? track.hidden : false,
				elementCount: track.elements.length,
				elements: track.elements
					.filter((element) => visible.has(element.id))
					.map((element) => ({
						id: element.id,
						type: element.type,
						name: element.name,
						startSeconds: mediaTimeToSeconds({ time: element.startTime }),
						durationSeconds: mediaTimeToSeconds({ time: element.duration }),
						trimStartSeconds: mediaTimeToSeconds({ time: element.trimStart }),
						trimEndSeconds: mediaTimeToSeconds({ time: element.trimEnd }),
						mediaId: "mediaId" in element ? element.mediaId : undefined,
						hidden: "hidden" in element ? element.hidden === true : false,
						isSourceAudioEnabled: "isSourceAudioEnabled" in element ? element.isSourceAudioEnabled !== false : undefined,
						cutout: "cutout" in element ? element.cutout : undefined,
						masks: "masks" in element ? element.masks : undefined,
						params: element.params,
						animations: options.includeAnimations
							? element.animations
							: undefined,
						animatedProperties: Object.keys(element.animations ?? {}),
						effects: "effects" in element ? element.effects : undefined,
						retime: "retime" in element ? element.retime : undefined,
					})),
			})),
	};
}

// This adapter delegates all edits/time conversion to existing EditorCore commands.
export async function executeEditorTool({
	editor,
	name,
	input,
	source = "local",
}: {
	editor: EditorCore;
	name: ToolName;
	input: unknown;
	source?: "MCP" | "local";
}) {
	if (name === "inspect_frames")
		return captureTimelineFrames({ editor, input });
	function find(ref: { trackId: string; elementId: string }) {
		const match = editor.timeline.getElementsWithTracks({ elements: [ref] })[0];
		if (!match)
			throw new Error(
				"Clip not found in the active scene. Read the editor state again.",
			);
		return match;
	}
	function insert(element: CreateTimelineElement) {
		const command = new InsertElementCommand({
			element,
			placement: { mode: "auto" },
		});
		editor.command.execute({ command });
		const trackId = command.getTrackId();
		if (!trackId) throw new Error("The editor rejected this insertion.");
		return {
			trackId,
			elementId: command.getElementId(),
			state: editorSnapshot({ editor }),
		};
	}
	function insertScene(scene: CreateTimelineElement) {
		const command = new InsertSceneCommand({ scene });
		editor.command.execute({ command });
		const trackId = command.getTrackId();
		if (!trackId) throw new Error("The editor rejected this insertion.");
		return {
			trackId,
			elementId: command.getElementId(),
			state: editorSnapshot({ editor }),
		};
	}
	switch (name) {
		case "get_edit_request": {
			schemas[name].parse(input);
			const guide: unknown = await fetch(
				estudioPath("/api/workspace/editing-guide?for=agent"),
				{
					headers: { "x-opencut-client": "integrations" },
					cache: "no-store",
				},
			)
				.then((response) => (response.ok ? response.json() : null))
				.catch(() => null);
			const request = useEditRequestStore.getState().request;
			const projectId = editor.project.getActiveOrNull()?.metadata.id;
			if (
				!request ||
				request.projectId !== projectId ||
				request.status === "finished"
			)
				return {
					pending: false,
					note: "No edit request is open in this editor. Follow what the person asks in the conversation; read state before editing and only export when asked.",
					editingGuide: guide,
				};
			return {
				pending: true,
				requestId: request.taskId,
				request: request.brief,
				delivery: request.autoRender
					? "The app renders the MP4 after finish_edit_request. Do not call export_video or render_remotion."
					: "The person reviews the timeline and exports. Do not call export_video or render_remotion.",
				prepared:
					"The source video is already imported, placed and framed in this project. Do not import it again.",
				editingGuide: guide,
				next: "Edit with the editor tools following the request and the guide, verify (verify_timeline, inspect_frames when allowed, get_editor_state), then call finish_edit_request exactly once.",
			};
		}
		case "finish_edit_request": {
			const args = schemas[name].parse(input);
			const request = useEditRequestStore.getState().request;
			if (
				!request ||
				request.projectId !== editor.project.getActiveOrNull()?.metadata.id
			)
				throw new Error(
					"No edit request is open in this editor. Nothing to finish: report the result to the person in the conversation.",
				);
			if (request.status === "finished")
				throw new Error("This edit request was already finished.");
			finishEditRequest(args);
			return {
				finished: true,
				result: args.result,
				next:
					args.result === "blocked"
						? "The request was marked as not completed and the project was kept. Tell the person what blocked it."
						: request.autoRender
							? "The app is now confirming the save and rendering the MP4; the video goes to review in the app. Tell the person it is ready for review there."
							: "The app is now confirming the save; the timeline goes to review. Tell the person to review and export in the editor.",
			};
		}
		case "get_editing_guide":
			throw new Error("This tool is handled by the local server.");
		case "list_editing_templates":
			return listEditingTemplates();
		case "get_editing_template_context":
			return getEditingTemplateContext({ editor, ...schemas.get_editing_template_context.parse(input) });
		case "apply_editing_template":
			return { ...(await applyEditingTemplate({ editor, input, source })), state: editorSnapshot({ editor }) };
		case "apply_template_to_captions":
			return {
				...(await applyModelToCaptions({ editor, input, source })),
				state: editorSnapshot({ editor }),
			};
		case "list_templates": {
			const args = schemas.list_templates.parse(input);
			const query = (args.query ?? "").toLocaleLowerCase();
			const all = (await getModels()).filter((t) =>
				(t.name + " " + t.category + " " + t.source)
					.toLocaleLowerCase()
					.includes(query),
			);
			const offset = args.offset ?? 0,
				limit = args.limit ?? 20;
			return {
				total: all.length,
				nextOffset: offset + limit < all.length ? offset + limit : null,
				templates: all.slice(offset, offset + limit).map((t) => ({
					id: t.id,
					name: t.name,
					category: t.category,
					source: t.source,
					duration: t.duration,
					layers: t.layers.length,
					adaptations: t.warnings.length,
				})),
			};
		}
		case "get_template": {
			const args = schemas.get_template.parse(input);
			const t = await getModel(args.templateId);
			const slots = t.layers.filter((l) => l.type === "text");
			const offset = args.offset ?? 0,
				limit = args.limit ?? 20;
			return {
				id: t.id,
				name: t.name,
				duration: t.duration,
				canvas: t.canvas,
				warnings: t.warnings,
				adaptations: t.warnings.map((w) => modelWarningLabels[w]?.[1] ?? w),
				totalTextSlots: slots.length,
				nextOffset: offset + limit < slots.length ? offset + limit : null,
				textSlots: slots.slice(offset, offset + limit).map((l, index) => ({
					index: offset + index,
					text: l.params.content,
					start: l.start,
					duration: l.duration,
					font: l.params.fontFamily,
					color: l.params.color,
				})),
				layerCount: t.layers.length,
				source: t.source,
			};
		}
		case "apply_template":
			return {
				...(await applyModel({ editor, input, source })),
				state: editorSnapshot({ editor }),
			};
		case "apply_template_style":
			return {
				...(await applyModelStyle({ editor, input, source })),
				state: editorSnapshot({ editor }),
			};
		case "generate_styled_captions":
			return {
				...(await generateStyledCaptions({ editor, input, source })),
				state: editorSnapshot({ editor }),
			};
		case "duck_music":
			return {
				...(await duckMusic({ editor, input, source })),
				state: editorSnapshot({ editor }),
			};
		case "apply_motion":
			return {
				...(await applyMotion({ editor, input, source })),
				state: editorSnapshot({ editor }),
			};
		case "animate_element":
			return {
				...animateElement({ editor, input, source }),
				state: editorSnapshot({ editor }),
			};
		case "set_clip_speed":
			return {
				...setClipSpeed({ editor, input, source }),
				state: editorSnapshot({ editor }),
			};
		case "set_clips_speed":
			return {
				...setClipsSpeed({ editor, input, source }),
				state: editorSnapshot({ editor }),
			};
		case "apply_color_grade":
			return {
				...applyColorGrade({ editor, input, source }),
				state: editorSnapshot({ editor }),
			};
		case "configure_effect": {
			const args = schemas[name].parse(input);
			editGuard({ editor, source })();
			const { element } = find(args);
			if (!("effects" in element))
				throw new Error("This clip does not support effects.");
			const effect = element.effects?.find((item) => item.id === args.effectId);
			if (!effect) throw new Error("Read current effect IDs first.");
			const definition = effectsRegistry.get(effect.type);
			const params = { ...effect.params };
			if (
				!Object.keys(args.params).length ||
				Object.keys(args.params).length > 40
			)
				throw new Error("Supply 1–40 effect parameters.");
			for (const [key, value] of Object.entries(args.params)) {
				const param = definition.params.find((p) => p.key === key);
				if (!param) throw new Error("Unknown effect parameter: " + key);
				const normalized = coerceParamValue({ param, value });
				if (
					normalized === null ||
					(param.type === "color" &&
						!/^#[\da-f]{6}([\da-f]{2})?$/i.test(String(value)))
				)
					throw new Error("Invalid effect parameter: " + key);
				params[key] = normalized;
			}
			editor.timeline.updateElements({
				updates: [
					{
						trackId: args.trackId,
						elementId: args.elementId,
						patch: {
							effects: element.effects?.map((e) =>
								e.id === effect.id ? { ...e, params } : e,
							),
						},
					},
				],
			});
			return { effectId: effect.id, params, state: editorSnapshot({ editor }) };
		}
		case "analyze_audio":
			return analyzeTimeline({ editor, input, source });
		case "transcribe_timeline":
			return transcribeTimeline({ editor, input, source });
		case "get_operation":
			return getOperation(schemas[name].parse(input));
		case "cancel_operation":
			return cancelOperation(schemas[name].parse(input).operationId);
		case "apply_audio_cleanup":
			return {
				...(await applyCleanup({ editor, input, source })),
				state: editorSnapshot({ editor }),
			};
		case "generate_captions":
			return {
				...generateCaptions({ editor, input }),
				state: editorSnapshot({ editor }),
			};
		case "export_video":
			return exportVideo({ editor, input, source });
		case "render_remotion": {
			const args = schemas[name].parse(input);
			editGuard({ editor, source })();
			const snapshot = buildRemotionSnapshot({
				project: editor.project.getActive(),
				tracks: editor.scenes.getActiveScene().tracks,
				mediaAssets: editor.media.getAssets(),
				duration: editor.timeline.getTotalDuration(),
				includeAudio: args.includeAudio ?? true,
			});
			// The renderer reads media from the local data folder. Projects kept only in
			// this browser (IndexedDB/OPFS) would fail there, so copy what is missing.
			const serverFiles = new HttpFileStorageAdapter(snapshot.projectId);
			const stored = new Set(await serverFiles.list());
			const assets = new Map(editor.media.getAssets().map((asset) => [asset.id, asset]));
			let uploadedMedia = 0;
			for (const { id } of snapshot.media) {
				const file = assets.get(id)?.file;
				if (stored.has(id) || !file) continue;
				await serverFiles.set({ key: id, value: file });
				uploadedMedia++;
			}
			const job = await enqueueRemotionRender({ snapshot });
			return {
				jobId: job.id,
				status: job.status,
				step: job.step,
				durationSeconds: snapshot.durationInFrames / snapshot.fps,
				canvas: { width: snapshot.width, height: snapshot.height, fps: snapshot.fps },
				warnings: job.warnings,
				uploadedMedia,
				next: "Poll get_remotion_render with this jobId until status is succeeded.",
			};
		}
		case "import_workspace_asset":
			return importWorkspaceAsset({ editor, input, source });
		case "add_custom_scene":
			return addCustomScene({ editor, input, source });
		case "add_template_scene":
			return addTemplateScene({ editor, input, source });
		case "generate_elevenlabs_voiceover":
			return generateElevenLabsVoiceover(editor, input, source);
		case "list_scene_templates":
			return { templates: describeAgentTemplates(schemas[name].parse(input)) };
		case "get_remotion_render":
		case "cancel_remotion_render":
		case "list_workspace_assets":
			throw new Error("This tool is handled by the local server.");
		case "list_effects":
			schemas[name].parse(input);
			return effectsRegistry.getAll().map(({ type, name, params }) => ({
				type,
				name,
				params: params.map(({ channels: _channels, ...param }) => param),
			}));
		case "add_effect": {
			const args = schemas[name].parse(input);
			const { element } = find(args);
			if (
				element.type === "audio" ||
				!effectsRegistry
					.getAll()
					.some((effect) => effect.type === args.effectType)
			)
				throw new Error(
					"Choose a visual clip and a valid built-in effect from list_effects.",
				);
			const effectId = editor.timeline.addClipEffect(args);
			if (!effectId) throw new Error("Effect could not be applied.");
			return { effectId, state: editorSnapshot({ editor }) };
		}
		case "get_editor_state":
			return editorSnapshot({ editor, options: schemas[name].parse(input) });
		case "list_media":
			schemas[name].parse(input);
			return editor.media
				.getAssets()
				.map(({ id, name, type, duration, width, height, hasAudio }) => ({
					id,
					name,
					type,
					durationSeconds: duration,
					width,
					height,
					hasAudio,
				}));
		case "list_sound_effects": {
			const args = schemas[name].parse(input);
			const library = await loadSoundLibrary();
			const sounds = filterLibrary({
				sounds: library.sounds,
				category: args.category ?? "",
				query: args.query ?? "",
			});
			return {
				categories: library.categories,
				sounds: sounds.map(({ libraryId, name: label, category, tags, duration }) => ({
					soundId: libraryId,
					name: label,
					category,
					tags,
					durationSeconds: duration,
				})),
			};
		}
		case "add_sound_effect": {
			const args = schemas[name].parse(input);
			const { sounds } = await loadSoundLibrary();
			const sound = sounds.find(({ libraryId }) => libraryId === args.soundId);
			if (!sound)
				throw new Error(
					"Unknown soundId. Read list_sound_effects and use one of its ids.",
				);
			if ((args.startSeconds === undefined) === (args.peakSeconds === undefined))
				throw new Error("Supply startSeconds or peakSeconds, one of them.");
			const element = await buildLibraryAudioFromUrl({
				sourceUrl: sound.previewUrl,
				name: sound.name,
				duration: sound.duration,
				startTime: mediaTimeFromSeconds({
					seconds: args.startSeconds ?? args.peakSeconds ?? 0,
				}),
			});
			if (args.volumeDb !== undefined)
				element.params = { ...element.params, volume: args.volumeDb };
			if (args.peakSeconds === undefined) return insert(element);
			// Placed by its hit: the sound starts early by its own build-up, so
			// the beat lands on the frame the motion lands.
			const buffer = element.buffer;
			const attackSeconds = buffer
				? findAttackSeconds({
						channels: Array.from(
							{ length: buffer.numberOfChannels },
							(_, channel) => buffer.getChannelData(channel),
						),
						sampleRate: buffer.sampleRate,
					})
				: 0;
			const startSeconds = startForPeak({
				peakSeconds: args.peakSeconds,
				attackSeconds,
			});
			element.startTime = mediaTimeFromSeconds({ seconds: startSeconds });
			return {
				...insert(element),
				startSeconds,
				attackSeconds: Math.round(attackSeconds * 1000) / 1000,
				// When the sound cannot start early enough its hit lands late.
				peakSeconds: Math.round((startSeconds + attackSeconds) * 1000) / 1000,
			};
		}
		case "list_music_tracks": {
			schemas[name].parse(input);
			return {
				tracks: MUSIC_TRACKS.map(
					({ id, name: label, mood, bpm, durationSeconds, url }) => ({
						id,
						name: label,
						mood,
						bpm,
						durationSeconds,
						url,
					}),
				),
				soundBedProfiles: SOUND_BED_PROFILES.map(
					({ id, name: label, bpm, description }) => ({
						id,
						name: label,
						bpm,
						description,
					}),
				),
			};
		}
		case "add_background_audio": {
			const args = schemas[name].parse(input);
			editGuard({ editor, source })();
			const startSeconds = args.startSeconds ?? 0;
			const timelineDuration = mediaTimeToSeconds({
				time: editor.timeline.getTotalDuration(),
			});
			const rawDuration =
				args.durationSeconds ?? Math.max(0, timelineDuration - startSeconds);
			if (rawDuration <= 0) {
				throw new Error(
					"A timeline está vazia ou startSeconds está após o final. Adicione mídia primeiro ou informe durationSeconds.",
				);
			}
			const durationSeconds = Math.min(900, Math.max(0.5, rawDuration));
			const volumeDb = args.volumeDb ?? -14;
			const matchedBedProfile = findSoundBedProfileById({
				query: args.trackIdOrMood,
			});
			const effectiveMode =
				args.mode ?? (matchedBedProfile ? "sound_bed" : "music");

			if (effectiveMode === "sound_bed") {
				const profile =
					matchedBedProfile ??
					resolveSoundBedProfile({ query: args.trackIdOrMood });
				const synthesized = await synthesizeProceduralSoundBed({
					profileId: profile.id,
					durationSeconds,
					bpmOverride: args.bpm,
				});
				editGuard({ editor, source })();
				const projectId = editor.project.getActive().metadata.id;
				const mediaAsset = await editor.media.addMediaAsset({
					projectId,
					asset: {
						name: `${profile.name} (${synthesized.bpm} BPM)`,
						type: "audio",
						file: synthesized.file,
						url: URL.createObjectURL(synthesized.file),
						duration: synthesized.durationSeconds,
						hasAudio: true,
					},
				});
				if (!mediaAsset) {
					throw new Error(
						"Não foi possível salvar o fundo sonoro no projeto.",
					);
				}
				const element = buildElementFromMedia({
					mediaId: mediaAsset.id,
					mediaType: "audio",
					name: profile.name,
					duration: mediaTimeFromSeconds({
						seconds: synthesized.durationSeconds,
					}),
					startTime: mediaTimeFromSeconds({ seconds: startSeconds }),
					buffer: synthesized.audioBuffer,
				});
				element.params = {
					...element.params,
					volume: volumeDb,
					muted: false,
				};
				const addTrack = new AddTrackCommand({ type: "audio" });
				const trackId = addTrack.getTrackId();
				const insertCmd = new InsertElementCommand({
					element,
					placement: { mode: "explicit", trackId },
				});
				editor.command.execute({
					command: new BatchCommand([addTrack, insertCmd]),
				});
				return {
					trackId,
					elementId: insertCmd.getElementId(),
					mediaId: mediaAsset.id,
					mode: "sound_bed" as const,
					profileId: profile.id,
					name: profile.name,
					bpm: synthesized.bpm,
					durationSeconds: synthesized.durationSeconds,
					...computeBeatGrid({
						bpm: synthesized.bpm,
						durationSeconds: synthesized.durationSeconds,
					}),
					state: editorSnapshot({ editor }),
				};
			}

			const musicTrack = resolveMusicTrack({
				trackIdOrMood: args.trackIdOrMood,
			});
			const firstClipDuration = Math.min(
				durationSeconds,
				musicTrack.durationSeconds,
			);
			const baseElement = await buildLibraryAudioFromUrl({
				sourceUrl: musicTrack.url,
				name: musicTrack.name,
				duration: firstClipDuration,
				startTime: mediaTimeFromSeconds({ seconds: startSeconds }),
			});
			editGuard({ editor, source })();
			const addTrack = new AddTrackCommand({ type: "audio" });
			const trackId = addTrack.getTrackId();
			const insertCommands: InsertElementCommand[] = [];
			let offset = 0;
			let segmentIndex = 0;
			while (offset < durationSeconds - 0.02) {
				const segDuration = Math.min(
					musicTrack.durationSeconds,
					durationSeconds - offset,
				);
				const isFirst = segmentIndex === 0;
				const isLast = offset + segDuration >= durationSeconds - 0.02;
				const segElement: CreateTimelineElement = {
					...baseElement,
					name:
						durationSeconds > musicTrack.durationSeconds
							? `${musicTrack.name} · ${segmentIndex + 1}`
							: musicTrack.name,
					startTime: mediaTimeFromSeconds({
						seconds: startSeconds + offset,
					}),
					duration: mediaTimeFromSeconds({ seconds: segDuration }),
					params: {
						...baseElement.params,
						volume: volumeDb,
						muted: false,
						fadeIn: isFirst
							? Math.min(0.6, segDuration * 0.25)
							: Math.min(0.25, segDuration * 0.2),
						fadeOut: isLast
							? Math.min(1.0, segDuration * 0.35)
							: Math.min(0.25, segDuration * 0.2),
					},
				};
				insertCommands.push(
					new InsertElementCommand({
						element: segElement,
						placement: { mode: "explicit", trackId },
					}),
				);
				offset += segDuration;
				segmentIndex += 1;
			}
			editor.command.execute({
				command: new BatchCommand([addTrack, ...insertCommands]),
			});
			const elementIds = insertCommands.map((cmd) => cmd.getElementId());
			return {
				trackId,
				elementId: elementIds[0],
				...(elementIds.length > 1 ? { elementIds } : {}),
				mode: "music" as const,
				musicId: musicTrack.id,
				name: musicTrack.name,
				bpm: musicTrack.bpm,
				durationSeconds,
				...computeBeatGrid({
					bpm: musicTrack.bpm,
					durationSeconds,
				}),
				state: editorSnapshot({ editor }),
			};
		}
		case "verify_timeline":
			return verifyTimeline({ editor, input, source });
		case "list_scenes":
			schemas[name].parse(input);
			return listScenes();
		case "add_scene": {
			const args = schemas[name].parse(input);
			if (args.frameSpeaker && args.behindSpeaker) {
				throw new Error("Choose frameSpeaker or behindSpeaker, not both.");
			}
			const scene = buildSceneElement({ input: args });
			if (args.behindSpeaker) {
				// Behind the head the text belongs high in the frame, where the
				// head covers only the bottom of the letters.
				const definition = getGraphicDefinition({
					definitionId: scene.definitionId,
				});
				if (definition.avoidsFace && args.params?.posicao === undefined) {
					const placed = await placeSceneAwayFromFace({ editor, scene });
					scene.params = {
						...scene.params,
						posicao: "topo",
						atras: true,
						...(placed && { limite: placed.headTop }),
					};
				}
				return {
					...placeBehindSpeaker({ editor, insert: scene }),
					state: editorSnapshot({ editor }),
				};
			}
			if (!args.frameSpeaker) {
				const definition = getGraphicDefinition({
					definitionId: scene.definitionId,
				});
				if (!definition.avoidsFace || args.params?.posicao !== undefined)
					return insertScene(scene);
				// Text scenes go above or below the speaker's face unless told where.
				const placed = await placeSceneAwayFromFace({ editor, scene });
				// Under the chin is where the captions are: the block stops above them.
				const captionTop =
					placed?.posicao === "base"
						? captionTopDuring({ editor, scene, below: placed.limite })
						: null;
				if (placed)
					scene.params = {
						...scene.params,
						posicao: placed.posicao,
						limite: placed.limite,
						...(captionTop !== null && { piso: captionTop }),
					};
				return {
					...insertScene(scene),
					placement: placed
						? {
								posicao: placed.posicao,
								source: "face",
								...(captionTop !== null && {
									aboveCaptions: true,
									...(captionTop - placed.limite < MIN_LETTERING_BAND && {
										warning:
											"Little room between the chin and the captions: the lettering is small. Hide or move the captions under it for this stretch, or inspect a frame.",
									}),
								}),
								detection: {
									samples: placed.samples,
									detected: placed.detected,
								},
							}
						: { posicao: scene.params.posicao, source: "default" },
				};
			}
			return {
				...(await addSceneWithSpeakerFrame({ editor, scene, face: args.face })),
				state: editorSnapshot({ editor }),
			};
		}
		case "add_emphasis_zoom":
			return {
				...(await addEmphasisZoom({ editor, ...schemas[name].parse(input) })),
				state: editorSnapshot({ editor }),
			};
		case "place_behind_speaker":
			return {
				...placeBehindSpeaker({
					editor,
					target: schemas[name].parse(input),
				}),
				state: editorSnapshot({ editor }),
			};
		case "add_text": {
			const args = schemas[name].parse(input);
			return insert(
				buildTextElement({
					startTime: mediaTimeFromSeconds({ seconds: args.startSeconds }),
					raw: {
						name: args.text.slice(0, 80),
						duration: mediaTimeFromSeconds({ seconds: args.durationSeconds }),
						params: {
							content: args.text,
							fontFamily: "Montserrat",
							fontWeight: "bold",
							fontSize: 3.4,
							outlineWidth: 0.16,
							outlineColor: "#000000",
							shadowOpacity: 0.55,
							shadowBlur: 0.6,
							shadowOffsetY: 0.12,
							"transform.positionY": -560,
						},
					},
				}),
			);
		}
		case "insert_media": {
			const args = schemas[name].parse(input);
			const asset = editor.media
				.getAssets()
				.find(({ id }) => id === args.mediaId);
			if (!asset) throw new Error("Import this media into the editor first.");
			const duration =
				asset.type === "image"
					? (args.imageDurationSeconds ?? 5)
					: asset.duration;
			if (!duration || duration <= 0)
				throw new Error("Media duration is unavailable.");
			return insert(
				buildElementFromMedia({
					mediaId: asset.id,
					mediaType: asset.type,
					name: asset.name,
					duration: mediaTimeFromSeconds({ seconds: duration }),
					startTime: mediaTimeFromSeconds({ seconds: args.startSeconds }),
				}),
			);
		}
		case "insert_media_batch": {
			const args = schemas[name].parse(input);
			editGuard({ editor, source })();
			const assets = editor.media.getAssets();
			const commands = args.items.map((item) => {
				const asset = assets.find(({ id }) => id === item.mediaId);
				if (!asset) throw new Error("Import every media item first.");
				const duration =
					asset.type === "image"
						? (item.imageDurationSeconds ?? 5)
						: asset.duration;
				if (!duration || duration <= 0)
					throw new Error("Media duration is unavailable.");
				return new InsertElementCommand({
					element: buildElementFromMedia({
						mediaId: asset.id,
						mediaType: asset.type,
						name: asset.name,
						duration: mediaTimeFromSeconds({ seconds: duration }),
						startTime: mediaTimeFromSeconds({
							seconds: item.startSeconds,
						}),
					}),
					placement: { mode: "auto" },
				});
			});
			editor.command.execute({ command: new BatchCommand(commands) });
			const placements = commands.map((command) => {
				const trackId = command.getTrackId();
				if (!trackId) throw new Error("The editor rejected a batch insertion.");
				return { trackId, elementId: command.getElementId() };
			});
			return {
				insertedCount: placements.length,
				placements,
				undoSteps: 1,
				state: editorSnapshot({ editor }),
			};
		}
		case "split_element": {
			const args = schemas[name].parse(input);
			const { element } = find(args);
			const splitTime = mediaTimeFromSeconds({ seconds: args.atSeconds });
			if (
				splitTime <= element.startTime ||
				splitTime >= element.startTime + element.duration
			)
				throw new Error("Split time must be strictly inside the clip.");
			editor.timeline.splitElements({ elements: [args], splitTime });
			break;
		}
		case "delete_element": {
			const args = schemas[name].parse(input);
			find(args);
			editor.timeline.deleteElements({ elements: [args] });
			break;
		}
		case "move_element": {
			const args = schemas[name].parse(input);
			const { track, element } = find(args);
			const startTime = mediaTimeFromSeconds({ seconds: args.startSeconds });
			if (
				track.elements.some(
					(other) =>
						other.id !== element.id &&
						startTime < other.startTime + other.duration &&
						startTime + element.duration > other.startTime,
				)
			)
				throw new Error("The destination overlaps another clip on this track.");
			editor.timeline.updateElements({
				updates: [
					{
						trackId: args.trackId,
						elementId: args.elementId,
						patch: { startTime },
					},
				],
			});
			break;
		}
		case "reorder_main_clips":
			return {
				...reorderMainClips({ editor, input, source }),
				state: editorSnapshot({ editor }),
			};
		case "update_element": {
			const args = schemas[name].parse(input);
			const { element } = find(args);
			const params = { ...element.params };
			const textFields = [
				args.text,
				args.fontSize,
				args.fontFamily,
				args.fontWeight,
				args.textAlign,
				args.color,
				args.outlineWidth,
				args.outlineColor,
				args.shadowOpacity,
				args.backgroundEnabled,
				args.backgroundColor,
				args.backgroundCornerRadius,
			];
			if (
				textFields.some((value) => value !== undefined) &&
				element.type !== "text"
			)
				throw new Error("Text properties require a text clip.");
			if (
				[args.volumeDb, args.muted].some((value) => value !== undefined) &&
				element.type !== "audio" &&
				element.type !== "video"
			)
				throw new Error("Audio properties require an audio/video clip.");
			if (
				[args.positionX, args.positionY, args.scale, args.opacity].some(
					(value) => value !== undefined,
				) &&
				element.type === "audio"
			)
				throw new Error("Audio clips have no visual transform.");
			const entries = {
				content: args.text,
				fontSize: args.fontSize,
				fontFamily: args.fontFamily,
				fontWeight: args.fontWeight,
				textAlign: args.textAlign,
				color: args.color,
				outlineWidth: args.outlineWidth,
				outlineColor: args.outlineColor,
				shadowOpacity: args.shadowOpacity,
				"background.enabled": args.backgroundEnabled,
				"background.color": args.backgroundColor,
				"background.cornerRadius": args.backgroundCornerRadius,
				"transform.positionX": args.positionX,
				"transform.positionY": args.positionY,
				"transform.scaleX": args.scale,
				"transform.scaleY": args.scale,
				opacity: args.opacity,
				volume: args.volumeDb,
				muted: args.muted,
			};
			if (!Object.values(entries).some((value) => value !== undefined))
				throw new Error("Supply at least one property to change.");
			for (const [key, value] of Object.entries(entries))
				if (value !== undefined) params[key] = value;
			editor.timeline.updateElements({
				updates: [
					{
						trackId: args.trackId,
						elementId: args.elementId,
						patch: { params },
					},
				],
			});
			break;
		}
		case "set_canvas": {
			const args = schemas[name].parse(input);
			await editor.project.updateSettings({
				settings: { canvasSize: args, canvasSizeMode: "custom" },
			});
			break;
		}
		case "seek": {
			const args = schemas[name].parse(input);
			editor.playback.seek({
				time: mediaTimeFromSeconds({ seconds: args.seconds }),
			});
			return {
				currentSeconds: mediaTimeToSeconds({
					time: editor.playback.getCurrentTime(),
				}),
			};
		}
		case "undo":
			schemas[name].parse(input);
			if (!editor.command.canUndo()) throw new Error("Nothing to undo.");
			editor.command.undo();
			break;
		case "redo":
			schemas[name].parse(input);
			if (!editor.command.canRedo()) throw new Error("Nothing to redo.");
			editor.command.redo();
			break;
	}
	return editorSnapshot({ editor });
}
