import type { SceneTracks } from "@/timeline";

/** Matches the track created by the behind-the-speaker flow. */
export const PERSON_TRACK_NAME = "Pessoa na frente";

/**
 * Captions are foreground: a scene with a backdrop placed above them hides
 * them everywhere except through its speaker window. Returns the tracks with
 * the scene's track moved to just below the lowest text track, together with
 * any person-only tracks sitting directly above it (they belong to text placed
 * behind the speaker on that track). `null` when nothing needs to move.
 *
 * `overlay[0]` is the top layer.
 */
export function keepTextAboveScene({
	tracks,
	trackId,
}: {
	tracks: SceneTracks;
	trackId: string;
}): SceneTracks | null {
	const sceneIndex = tracks.overlay.findIndex((track) => track.id === trackId);
	if (sceneIndex < 0) return null;
	let lowestText = -1;
	tracks.overlay.forEach((track, index) => {
		if (track.type === "text") lowestText = index;
	});
	if (lowestText < sceneIndex) return null;

	let blockStart = sceneIndex;
	while (
		blockStart > 0 &&
		tracks.overlay[blockStart - 1].type === "video" &&
		tracks.overlay[blockStart - 1].name === PERSON_TRACK_NAME
	) {
		blockStart--;
	}
	const block = tracks.overlay.slice(blockStart, sceneIndex + 1);
	const between = tracks.overlay.slice(sceneIndex + 1, lowestText + 1);
	return {
		...tracks,
		overlay: [
			...tracks.overlay.slice(0, blockStart),
			...between,
			...block,
			...tracks.overlay.slice(lowestText + 1),
		],
	};
}
