import { Command, type CommandResult } from "@/commands/base-command";
import { InsertElementCommand } from "@/commands/timeline/element/insert-element";
import { EditorCore } from "@/core";
import type { CreateTimelineElement, SceneTracks } from "@/timeline";
import { keepTextAboveScene } from "./track-order";

/** Applies `keepTextAboveScene` to the active scene. Not a command: callers own the undo. */
export function moveSceneTrackBelowText({ trackId }: { trackId: string }): void {
	const editor = EditorCore.getInstance();
	const reordered = keepTextAboveScene({
		tracks: editor.scenes.getActiveScene().tracks,
		trackId,
	});
	if (reordered) editor.timeline.updateTracks(reordered);
}

/** Inserts a scene and keeps the captions above it, as one undo. */
export class InsertSceneCommand extends Command {
	public readonly handlesRipple = true;
	private savedState: SceneTracks | null = null;
	private readonly insert: InsertElementCommand;

	constructor({ scene }: { scene: CreateTimelineElement }) {
		super();
		this.insert = new InsertElementCommand({
			element: scene,
			placement: { mode: "auto" },
		});
	}

	getElementId(): string {
		return this.insert.getElementId();
	}

	getTrackId(): string | null {
		return this.insert.getTrackId();
	}

	execute(): CommandResult | undefined {
		this.savedState = EditorCore.getInstance().scenes.getActiveScene().tracks;
		const result = this.insert.execute();
		const trackId = this.insert.getTrackId();
		if (trackId) moveSceneTrackBelowText({ trackId });
		return result;
	}

	undo(): void {
		if (this.savedState) {
			EditorCore.getInstance().timeline.updateTracks(this.savedState);
		}
	}
}
