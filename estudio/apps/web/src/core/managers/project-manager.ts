import type { EditorCore } from "@/core";
import type {
	TProject,
	TProjectMetadata,
	TProjectSortOption,
	TProjectSettings,
	TTimelineViewState,
} from "@/project/types";
import type { ExportOptions, ExportResult, ExportState } from "@/export";
import { storageService } from "@/services/storage/service";
import { toast } from "sonner";
import { generateUUID } from "@/utils/id";
import { UpdateProjectSettingsCommand } from "@/commands/project";
import { DEFAULT_BACKGROUND_COLOR } from "@/background/color";
import { DEFAULT_CANVAS_SIZE } from "@/canvas/sizes";
import { DEFAULT_FPS } from "@/fps/defaults";
import {
	buildDefaultScene,
	getProjectDurationFromScenes,
} from "@/timeline/scenes";
import { buildScene } from "@/services/renderer/scene-builder";
import { CanvasRenderer } from "@/services/renderer/canvas-renderer";
import {
	CURRENT_PROJECT_VERSION,
	migrations,
	runStorageMigrations,
	type MigrationProgress,
} from "@/services/storage/migrations";
import { loadFonts } from "@/fonts/google-fonts";
import { DEFAULTS } from "@/timeline/defaults";
import { getElementFontFamilies } from "@/timeline/element-utils";
import { getRaisedProjectFpsForImportedMedia } from "@/fps/utils";
import type { MediaAsset } from "@/media/types";

export interface MigrationState {
	isMigrating: boolean;
	fromVersion: number | null;
	toVersion: number | null;
	projectName: string | null;
}

export class ProjectManager {
	private active: TProject | null = null;
	private savedProjects: TProjectMetadata[] = [];
	private isLoading = true;
	private isInitialized = false;
	private invalidProjectIds = new Set<string>();
	private storageMigrationPromise: Promise<void> | null = null;
	private projectTransitionPromise: Promise<void> = Promise.resolve();
	private isSwitchingProject = false;
	private projectLoadRequest = 0;
	private projectsLoadError: string | null = null;
	private listeners = new Set<() => void>();
	private migrationState: MigrationState = {
		isMigrating: false,
		fromVersion: null,
		toVersion: null,
		projectName: null,
	};
	private exportState: ExportState = {
		isExporting: false,
		progress: 0,
		result: null,
	};
	private exportCancelRequested = false;
	// Resolves when the running export ends, so closing or switching projects can wait
	// for it instead of pulling media out from under the encoder.
	private exportFinished: Promise<void> | null = null;

	constructor(private editor: EditorCore) {}

	private async ensureStorageMigrations(): Promise<void> {
		if (this.storageMigrationPromise) {
			await this.storageMigrationPromise;
			return;
		}

		this.storageMigrationPromise = (async () => {
			await runStorageMigrations({
				migrations,
				onProgress: (progress: MigrationProgress) => {
					this.migrationState = progress;
					this.notify();
				},
			});
		})().catch((error) => {
			this.storageMigrationPromise = null;
			this.migrationState = {
				isMigrating: false,
				fromVersion: null,
				toVersion: null,
				projectName: null,
			};
			this.notify();
			throw error;
		});

		await this.storageMigrationPromise;
	}

	async createNewProject({ name }: { name: string }): Promise<string> {
		const request = ++this.projectLoadRequest;
		const creation = this.projectTransitionPromise.catch(() => {}).then(async () => {
			this.isSwitchingProject = true;
			try {
				return await this.createNewProjectNow({ name, request });
			} finally {
				this.isSwitchingProject = false;
			}
		});
		this.projectTransitionPromise = creation.then(() => {}, () => {});
		return creation;
	}

	private async createNewProjectNow({ name, request }: { name: string; request: number }): Promise<string> {
		if (this.exportState.isExporting) {
			toast.info("Terminando a exportação em andamento antes de criar o projeto…");
			await this.waitForExport();
		}
		if (this.active && this.editor.save.getIsDirty()) {
			await this.editor.save.flush();
		}
		const mainScene = buildDefaultScene({ name: "Main scene", isMain: true });
		const newProject: TProject = {
			metadata: {
				id: generateUUID(),
				name,
				duration: getProjectDurationFromScenes({ scenes: [mainScene] }),
				createdAt: new Date(),
				updatedAt: new Date(),
			},
			scenes: [mainScene],
			currentSceneId: mainScene.id,
			settings: {
				fps: DEFAULT_FPS,
				videoEngine: "canvas",
				canvasSize: DEFAULT_CANVAS_SIZE,
				canvasSizeMode: "preset",
				lastCustomCanvasSize: null,
				originalCanvasSize: null,
				background: {
					type: "color",
					color: DEFAULT_BACKGROUND_COLOR,
				},
			},
			version: CURRENT_PROJECT_VERSION,
		};

		try {
			await storageService.saveProject({ project: newProject });
		} catch (error) {
			toast.error("Failed to save new project");
			throw error;
		}
		if (request !== this.projectLoadRequest) {
			this.updateMetadata(newProject);
			return newProject.metadata.id;
		}

		this.editor.save.pause();
		try {
			this.active = newProject;
			this.editor.media.clearAllAssets();
			this.editor.scenes.initializeScenes({
				scenes: newProject.scenes,
				currentSceneId: newProject.currentSceneId,
			});
		} finally {
			this.editor.save.resume();
		}
		this.updateMetadata(newProject);
		return newProject.metadata.id;
	}

	async loadProject({ id }: { id: string }): Promise<void> {
		const request = ++this.projectLoadRequest;
		const load = this.projectTransitionPromise.catch(() => {}).then(async () => {
			if (request !== this.projectLoadRequest) return;
			this.isSwitchingProject = true;
			try {
				await this.loadProjectNow({ id, request });
			} finally {
				this.isSwitchingProject = false;
			}
		});
		this.projectTransitionPromise = load;
		await load;
	}

	private async loadProjectNow({ id, request }: { id: string; request: number }): Promise<void> {
		if (this.active && this.editor.save.getIsDirty()) {
			await this.editor.save.flush();
		}
		if (request !== this.projectLoadRequest) return;
		if (!this.isInitialized) {
			this.isLoading = true;
			this.notify();
		}

		this.editor.save.pause();
		try {
			await this.ensureStorageMigrations();
			// Opening another project while an export runs would release its media mid-encode.
			if (this.exportState.isExporting) {
				toast.info("Terminando a exportação em andamento antes de abrir o projeto…");
				await this.waitForExport();
			}
			const result = await storageService.loadProject({ id });
			if (request !== this.projectLoadRequest) return;
			if (!result) {
				throw new Error(`Project with id ${id} not found`);
			}

			const project = result.project;

			this.editor.media.clearAllAssets();
			this.editor.scenes.clearScenes();
			this.active = project;
			this.notify();

			if (project.scenes && project.scenes.length > 0) {
				this.editor.scenes.initializeScenes({
					scenes: project.scenes,
					currentSceneId: project.currentSceneId,
				});
			}

			await this.editor.media.loadProjectMedia({ projectId: id });
			if (request !== this.projectLoadRequest) return;

			await loadFonts({
				families: [
					...new Set(
						(project.scenes ?? []).flatMap((scene) =>
							getElementFontFamilies({ tracks: scene.tracks }),
						),
					),
				],
			});
			if (request !== this.projectLoadRequest) return;

			if (!project.metadata.thumbnail) {
				try {
					const didUpdateThumbnail = await this.updateThumbnailFromTimeline();
					if (didUpdateThumbnail) {
						await this.saveCurrentProject();
					}
				} catch (error) {
					console.error("Failed to generate project thumbnail:", error);
				}
			}
		} catch (error) {
			if (request !== this.projectLoadRequest) return;
			console.error("Failed to load project:", error);
			throw error;
		} finally {
			this.isLoading = false;
			this.notify();
			this.editor.save.resume();
		}
	}

	async saveCurrentProject(): Promise<void> {
		const project = this.active;
		if (!project) return;

		const scenes = this.editor.scenes.getScenes();
		const updatedProject = {
			...project,
			scenes,
			metadata: {
				...project.metadata,
				duration: getProjectDurationFromScenes({ scenes }),
				updatedAt: new Date(),
			},
		};

		await storageService.saveProject({ project: updatedProject });
		if (this.active === project) this.active = updatedProject;
		this.updateMetadata(updatedProject);
	}

	async export({ options }: { options: ExportOptions }): Promise<ExportResult> {
		if (this.exportState.isExporting) {
			return { success: false, error: "An export is already running." };
		}
		this.editor.playback.pause();
		this.exportCancelRequested = false;
		this.exportState = { isExporting: true, progress: 0, result: null };
		let finish = () => {};
		this.exportFinished = new Promise((resolve) => {
			finish = resolve;
		});
		// Closing the browser tab is the only thing that really stops an export now.
		const warnBeforeUnload = (event: BeforeUnloadEvent) => event.preventDefault();
		if (typeof window !== "undefined")
			window.addEventListener("beforeunload", warnBeforeUnload);
		this.notify();

		let result: ExportResult;
		try {
			result = await this.editor.renderer.exportProject({
				options,
				onProgress: ({ progress }) => {
					this.exportState = { ...this.exportState, progress };
					this.notify();
				},
				onCancel: () => this.exportCancelRequested,
			});
		} finally {
			if (typeof window !== "undefined")
				window.removeEventListener("beforeunload", warnBeforeUnload);
		}

		this.exportState = {
			isExporting: false,
			progress: this.exportState.progress,
			result,
		};
		this.exportFinished = null;
		finish();
		this.notify();

		return result;
	}

	cancelExport(): void {
		this.exportCancelRequested = true;
	}

	waitForExport(): Promise<void> {
		return this.exportFinished ?? Promise.resolve();
	}

	clearExportState(): void {
		// Closing the popover must not unlock the compositor while a cancelled
		// export is still winding down.
		if (this.exportState.isExporting) {
			this.cancelExport();
			return;
		}
		this.exportState = { isExporting: false, progress: 0, result: null };
		this.notify();
	}

	getExportState(): ExportState {
		return this.exportState;
	}

	async loadAllProjects(): Promise<void> {
		this.isLoading = true;
		this.projectsLoadError = null;
		this.notify();

		try {
			await this.ensureStorageMigrations();
			this.savedProjects = await storageService.loadAllProjectsMetadata();
			this.isInitialized = true;
			toast.dismiss("projects-load-error");
		} catch (error) {
			console.error("Failed to load projects:", error);
			this.projectsLoadError = error instanceof Error ? error.message : "Falha ao carregar os projetos.";
			toast.error("Não foi possível carregar os projetos.", {
				id: "projects-load-error",
				duration: Infinity,
				action: {
					label: "Tentar novamente",
					onClick: (event) => {
						event.preventDefault();
						void this.loadAllProjects();
					},
				},
			});
		} finally {
			this.isLoading = false;
			this.notify();
		}
	}

	async deleteProjects({ ids }: { ids: string[] }): Promise<void> {
		const uniqueIds = Array.from(new Set(ids));
		if (uniqueIds.length === 0) return;

		try {
			await Promise.all(
				uniqueIds.map((id) =>
					Promise.all([
						storageService.deleteProjectMedia({ projectId: id }),
						storageService.deleteProject({ id }),
					]),
				),
			);

			const idSet = new Set(uniqueIds);
			this.savedProjects = this.savedProjects.filter(
				(project) => !idSet.has(project.id),
			);

			const shouldClearActive =
				this.active && idSet.has(this.active.metadata.id);

			if (shouldClearActive) {
				this.active = null;
				this.editor.media.clearAllAssets();
				this.editor.scenes.clearScenes();
			}

			this.notify();
		} catch (error) {
			console.error("Failed to delete projects:", error);
		}
	}

	closeProject(): void {
		this.projectLoadRequest++;
		this.active = null;
		this.notify();

		const release = () => {
			// A project opened meanwhile owns the media again.
			if (this.active) return;
			this.editor.media.clearAllAssets();
			this.editor.scenes.clearScenes();
		};
		// Leaving the Editor keeps an export running in the background; its media is
		// released only after the file is finished.
		if (this.isSwitchingProject) {
			void this.projectTransitionPromise.catch(() => {}).then(() => this.waitForExport()).then(release);
		} else if (this.exportState.isExporting) void this.waitForExport().then(release);
		else release();
	}

	async renameProject({
		id,
		name,
	}: {
		id: string;
		name: string;
	}): Promise<void> {
		try {
			const result = await storageService.loadProject({ id });
			if (!result) {
				toast.error("Project not found", {
					description: "Please try again",
				});
				return;
			}

			const updatedProject: TProject = {
				...result.project,
				metadata: {
					...result.project.metadata,
					name,
					updatedAt: new Date(),
				},
			};

			await storageService.saveProject({ project: updatedProject });

			if (this.active?.metadata.id === id) {
				this.active = updatedProject;
				this.notify();
			}

			this.updateMetadata(updatedProject);
		} catch (error) {
			console.error("Failed to rename project:", error);
			toast.error("Failed to rename project", {
				description:
					error instanceof Error ? error.message : "Please try again",
			});
		}
	}

	async duplicateProjects({ ids }: { ids: string[] }): Promise<string[]> {
		const uniqueIds = Array.from(new Set(ids));
		if (uniqueIds.length === 0) return [];

		try {
			const getDuplicateBaseName = ({ name }: { name: string }) => {
				const match = name.match(/^\((\d+)\)\s+(.+)$/);
				const number = match ? Number.parseInt(match[1], 10) : null;
				const baseName = match ? match[2] : name;
				return { baseName, number };
			};

			const loadResults = await Promise.all(
				uniqueIds.map(async (projectId) => {
					const result = await storageService.loadProject({ id: projectId });
					return { projectId, project: result?.project ?? null };
				}),
			);

			const missingProjectIds = loadResults
				.filter((result) => !result.project)
				.map((result) => result.projectId);

			if (missingProjectIds.length > 0) {
				toast.error(
					missingProjectIds.length === 1
						? "Project not found"
						: "Projects not found",
					{
						description:
							missingProjectIds.length === 1
								? "Please try again"
								: "Some projects could not be found",
					},
				);
				throw new Error(`Projects not found: ${missingProjectIds.join(", ")}`);
			}

			const projectsToDuplicate = loadResults.flatMap((result) =>
				result.project ? [result.project] : [],
			);

			const maxNumberByBaseName = new Map<string, number>();

			for (const project of this.savedProjects) {
				const { baseName, number } = getDuplicateBaseName({
					name: project.name,
				});

				if (number === null) continue;

				const currentMax = maxNumberByBaseName.get(baseName);
				if (currentMax === undefined || number > currentMax) {
					maxNumberByBaseName.set(baseName, number);
				}
			}

			const nextNumberByBaseName = new Map<string, number>();
			for (const [baseName, maxNumber] of maxNumberByBaseName) {
				nextNumberByBaseName.set(baseName, maxNumber + 1);
			}

			const duplicationPlans = projectsToDuplicate.map((project) => {
				const { baseName } = getDuplicateBaseName({
					name: project.metadata.name,
				});
				const nextNumber = nextNumberByBaseName.get(baseName) ?? 1;
				nextNumberByBaseName.set(baseName, nextNumber + 1);

				const newProjectId = generateUUID();
				const newProject: TProject = {
					...project,
					metadata: {
						...project.metadata,
						id: newProjectId,
						name: `(${nextNumber}) ${baseName}`,
						createdAt: new Date(),
						updatedAt: new Date(),
					},
				};

				return {
					newProjectId,
					newProject,
					sourceProjectId: project.metadata.id,
				};
			});

			await Promise.all(
				duplicationPlans.map(({ newProject }) =>
					storageService.saveProject({ project: newProject }),
				),
			);

			await Promise.all(
				duplicationPlans.map(async ({ sourceProjectId, newProjectId }) => {
					const sourceMediaAssets = await storageService.loadAllMediaAssets({
						projectId: sourceProjectId,
					});

					await Promise.all(
						sourceMediaAssets.map((mediaAsset) =>
							storageService.saveMediaAsset({
								projectId: newProjectId,
								mediaAsset,
							}),
						),
					);
				}),
			);

			for (const { newProject } of duplicationPlans) {
				this.updateMetadata(newProject);
			}

			return duplicationPlans.map((plan) => plan.newProjectId);
		} catch (error) {
			console.error("Failed to duplicate projects:", error);
			toast.error("Failed to duplicate projects", {
				description:
					error instanceof Error ? error.message : "Please try again",
			});
			throw error;
		}
	}

	async updateSettings({
		settings,
		pushHistory = true,
	}: {
		settings: Partial<TProjectSettings>;
		pushHistory?: boolean;
	}): Promise<void> {
		if (!this.active) return;

		const command = new UpdateProjectSettingsCommand(settings);
		if (pushHistory) {
			this.editor.command.execute({ command });
			return;
		}

		command.execute();
	}

	ratchetFpsForImportedMedia({
		importedAssets,
	}: {
		importedAssets: Array<Pick<MediaAsset, "type" | "fps">>;
	}): import("opencut-wasm").FrameRate | null {
		if (!this.active) return null;

		const nextFps = getRaisedProjectFpsForImportedMedia({
			currentFps: this.active.settings.fps,
			importedAssets,
		});
		if (nextFps === null) return null;

		new UpdateProjectSettingsCommand({ fps: nextFps }).execute();
		return nextFps;
	}

	async updateThumbnail({ thumbnail }: { thumbnail: string }): Promise<void> {
		if (!this.active) return;

		const updatedProject: TProject = {
			...this.active,
			metadata: { ...this.active.metadata, thumbnail, updatedAt: new Date() },
		};
		this.active = updatedProject;
		this.notify();
		this.updateMetadata(updatedProject);
		this.editor.save.markDirty();
	}

	async prepareExit(): Promise<void> {
		if (!this.active) return;

		try {
			await this.updateThumbnailFromTimeline();
		} catch (error) {
			console.error("Failed to generate project thumbnail on exit:", error);
		}
		if (this.editor.save.getIsDirty()) await this.editor.save.flush();
	}

	getFilteredAndSortedProjects({
		searchQuery,
		sortOption,
	}: {
		searchQuery: string;
		sortOption: TProjectSortOption;
	}): TProjectMetadata[] {
		const filteredProjects = this.savedProjects.filter((project) =>
			project.name.toLowerCase().includes(searchQuery.toLowerCase()),
		);

		const [key, order] = sortOption.split("-");
		if (
			(key !== "createdAt" &&
				key !== "updatedAt" &&
				key !== "name" &&
				key !== "duration") ||
			(order !== "asc" && order !== "desc")
		)
			return filteredProjects;

		const sortedProjects = [...filteredProjects].sort((a, b) => {
			const aValue = a[key];
			const bValue = b[key];

			if (order === "asc") {
				if (aValue < bValue) return -1;
				if (aValue > bValue) return 1;
				return 0;
			}
			if (aValue > bValue) return -1;
			if (aValue < bValue) return 1;
			return 0;
		});

		return sortedProjects;
	}

	isInvalidProjectId({ id }: { id: string }): boolean {
		return this.invalidProjectIds.has(id);
	}

	markProjectIdAsInvalid({ id }: { id: string }): void {
		this.invalidProjectIds.add(id);
		this.notify();
	}

	clearInvalidProjectIds(): void {
		this.invalidProjectIds.clear();
		this.notify();
	}

	getActive(): TProject {
		if (!this.active) {
			throw new Error("No active project");
		}
		return this.active;
	}

	/**
	 * for agents:
	 * in most cases, the project is guaranteed to be active, in which getActive() should be used instead.
	 * for very rare cases, this function may be used.
	 */
	getActiveOrNull(): TProject | null {
		return this.active;
	}

	getTimelineViewState(): TTimelineViewState {
		return this.active?.timelineViewState ?? DEFAULTS.timeline.viewState;
	}

	setTimelineViewState({ viewState }: { viewState: TTimelineViewState }): void {
		if (!this.active) return;
		this.active = {
			...this.active,
			timelineViewState: viewState ?? undefined,
		};
		this.editor.save.markDirty();
		this.notify();
	}

	getSavedProjects(): TProjectMetadata[] {
		return this.savedProjects;
	}

	getIsLoading(): boolean {
		return this.isLoading;
	}

	getProjectsLoadError(): string | null {
		return this.projectsLoadError;
	}

	getIsInitialized(): boolean {
		return this.isInitialized;
	}

	getMigrationState(): MigrationState {
		return this.migrationState;
	}

	setActiveProject({ project }: { project: TProject }): void {
		this.active = project;
		this.notify();
	}

	subscribe(listener: () => void): () => void {
		this.listeners.add(listener);
		return () => this.listeners.delete(listener);
	}

	private async updateThumbnailFromTimeline(): Promise<boolean> {
		if (!this.active) return false;

		const tracks = this.editor.scenes.getActiveScene().tracks;
		const mediaAssets = this.editor.media.getAssets();
		const duration = this.editor.timeline.getTotalDuration();
		const { canvasSize, background } = this.active.settings;

		const scene = buildScene({
			tracks,
			mediaAssets,
			duration: duration || 1,
			canvasSize,
			background,
		});

		const renderer = new CanvasRenderer({
			width: canvasSize.width,
			height: canvasSize.height,
			fps: this.active.settings.fps,
		});

		const tempCanvas = document.createElement("canvas");
		tempCanvas.width = canvasSize.width;
		tempCanvas.height = canvasSize.height;

		// One Rust compositor serves preview, export and every detached render.
		// Without claiming it, this thumbnail pass paints its own frame straight
		// into the canvas mounted in the preview.
		const release = this.editor.renderer.beginDetachedCapture();
		try {
			await renderer.renderToCanvas({
				node: scene,
				time: 0,
				targetCanvas: tempCanvas,
			});
		} finally {
			release();
		}

		const thumbnailDataUrl = tempCanvas.toDataURL("image/png");

		await this.updateThumbnail({ thumbnail: thumbnailDataUrl });
		return true;
	}

	private updateMetadata(project: TProject): void {
		const index = this.savedProjects.findIndex(
			(p) => p.id === project.metadata.id,
		);

		if (index !== -1) {
			this.savedProjects = this.savedProjects.with(index, project.metadata);
		} else {
			this.savedProjects = [project.metadata, ...this.savedProjects];
		}

		this.notify();
	}

	private notify(): void {
		this.listeners.forEach((fn) => {
			fn();
		});
	}
}
