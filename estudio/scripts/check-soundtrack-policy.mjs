// Real codec regression for silence preservation. No model or external service.
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { findExecutable } from "../apps/web/src/operations/spawn-safe.mjs";

const root = await fs.mkdtemp(path.join(os.tmpdir(), "studio-soundtrack-policy-"));
const previousDataRoot = process.env.AI_EDITA_DATA_DIR;
const previousRepoRoot = process.env.AI_EDITA_REPO_ROOT;
process.env.AI_EDITA_DATA_DIR = path.join(root, "data");
process.env.AI_EDITA_REPO_ROOT ||= fileURLToPath(new URL("../", import.meta.url));
const originalFetch = globalThis.fetch;
let networkCalls = 0;
globalThis.fetch = async () => {
	networkCalls += 1;
	throw new Error("External network is forbidden in the soundtrack policy test.");
};
const ffmpeg = findExecutable("ffmpeg");
const ffprobe = findExecutable("ffprobe");
assert.ok(ffmpeg && ffprobe, "Place the full FFmpeg/ffprobe distribution on PATH.");
const ff = (args) => execFileSync(ffmpeg, ["-nostdin", "-v", "error", "-y", ...args], {
	cwd: root, windowsHide: true, maxBuffer: 16 * 1024 * 1024, timeout: 120_000,
});
const hash = async (file) => createHash("sha256").update(await fs.readFile(file)).digest("hex");
function pcmFacts(file) {
	const bytes = ff(["-i", file, "-map", "0:a:0", "-ac", "1", "-ar", "48000", "-f", "f32le", "pipe:1"]);
	let squares = 0, peak = 0;
	for (let offset = 0; offset < bytes.length; offset += 4) {
		const sample = bytes.readFloatLE(offset);
		assert.ok(Number.isFinite(sample));
		squares += sample * sample;
		peak = Math.max(peak, Math.abs(sample));
	}
	return { samples: bytes.length / 4, rms: Math.sqrt(squares / (bytes.length / 4)), peak };
}
try {
	const { ensureReelsAndSoundtrackWithFfmpeg } = await import("../apps/web/src/operations/hermes-picsart-runner.mjs");
	const { validateExportFile } = await import("../apps/web/src/operations/export-quality.mjs");
	const noAudio = path.join(root, "source-no-audio.mp4");
	const silentAudio = path.join(root, "source-silent-audio.mp4");
	const sourceArgs = ["-f", "lavfi", "-i", "testsrc2=size=270x480:rate=30:duration=4"];
	const videoArgs = ["-c:v", "libx264", "-preset", "ultrafast", "-pix_fmt", "yuv420p", "-movflags", "+faststart", "-t", "4"];
	ff([...sourceArgs, ...videoArgs, noAudio]);
	ff([...sourceArgs, "-f", "lavfi", "-i", "anullsrc=r=48000:cl=stereo", "-map", "0:v:0", "-map", "1:a:0", "-c:a", "aac", "-b:a", "96k", ...videoArgs, silentAudio]);
	const results = [];
	for (const fixture of [
		{ name: "no-audio-auto", file: noAudio, hasAudio: false, mode: "auto", addMusic: false },
		{ name: "silent-audio-auto", file: silentAudio, hasAudio: true, mode: "auto", addMusic: false },
		{ name: "no-audio-music-sync", file: noAudio, hasAudio: false, mode: "music_sync", addMusic: true },
	]) {
		const working = path.join(root, `${fixture.name}.mp4`);
		await fs.copyFile(fixture.file, working);
		const before = await hash(working);
		const clip = { name: fixture.name, media: { width: 270, height: 480, duration: 4, hasAudio: fixture.hasAudio } };
		const outcome = await ensureReelsAndSoundtrackWithFfmpeg({
			inputMp4: working, tempDir: root, sourceAsset: clip,
			// Multi-source metadata also exercises the removed allClipsLackAudio inference.
			clipAssets: [{ ...clip, media: { ...clip.media, duration: 2 } }, { ...clip, media: { ...clip.media, duration: 2 } }],
			task: { noVoiceMode: fixture.mode, soundtrackMood: "energia", prompt: fixture.addMusic ? "Adicionar a trilha solicitada." : "Preservar o silêncio e o vídeo completo." },
		});
		assert.deepEqual(outcome, { applied: fixture.addMusic, addedSoundtrack: fixture.addMusic }, fixture.name);
		const after = await hash(working);
		if (fixture.addMusic) assert.notEqual(after, before, "Requested soundtrack must change the output.");
		else assert.equal(after, before, "Auto mode must preserve the entire original file byte-for-byte.");
		const report = await validateExportFile(working, { expected: {
			width: 270, height: 480, fps: 30, duration: 4, hasAudio: fixture.hasAudio || fixture.addMusic,
		} });
		assert.equal(report.decodedEntireFile, true);
		assert.equal(report.facts.hasAudio, fixture.hasAudio || fixture.addMusic);
		assert.equal(report.visualReview, "pending");
		const frames = JSON.parse(execFileSync(ffprobe, ["-v", "error", "-select_streams", "v:0", "-count_frames", "-show_entries", "stream=nb_read_frames", "-of", "json", working], { windowsHide: true, timeout: 120_000 }));
		assert.equal(Number(frames.streams[0].nb_read_frames), 120, "All four seconds must remain.");
		const pcm = report.facts.hasAudio ? pcmFacts(working) : null;
		if (fixture.addMusic) assert.ok(pcm.rms > 0.0001 && pcm.peak > 0.001, "Added audio must be a non-silent real stream.");
		else if (pcm) assert.ok(pcm.rms <= 1e-7, "Silent source audio must remain silent.");
		results.push({ name: fixture.name, ...outcome, originalHashPreserved: before === after, sha256: after,
			decodedEntireFile: true, duration: report.facts.duration, hasAudio: report.facts.hasAudio, videoFrames: 120, pcm });
	}
	assert.equal(networkCalls, 0);
	const evidence = { pass: true, checkedAt: new Date().toISOString(),
		ffmpegVersion: execFileSync(ffmpeg, ["-version"], { windowsHide: true }).toString().split(/\r?\n/)[0],
		results, networkCalls, paidModelCalls: 0, scope: "Codec/policy regression; not creative approval or production deployment" };
	if (process.env.STUDIO_SOUNDTRACK_EVIDENCE_FILE) {
		const evidenceFile = path.resolve(process.env.STUDIO_SOUNDTRACK_EVIDENCE_FILE);
		assert.ok(!evidenceFile.startsWith(root + path.sep), "Evidence must be outside the temporary directory.");
		await fs.mkdir(path.dirname(evidenceFile), { recursive: true });
		await fs.writeFile(evidenceFile, JSON.stringify(evidence, null, 2));
	}
	console.log(JSON.stringify(evidence, null, 2));
} finally {
	globalThis.fetch = originalFetch;
	if (previousDataRoot === undefined) delete process.env.AI_EDITA_DATA_DIR;
	else process.env.AI_EDITA_DATA_DIR = previousDataRoot;
	if (previousRepoRoot === undefined) delete process.env.AI_EDITA_REPO_ROOT;
	else process.env.AI_EDITA_REPO_ROOT = previousRepoRoot;
	const resolvedRoot = path.resolve(root);
	assert.equal(path.dirname(resolvedRoot), path.resolve(os.tmpdir()));
	assert.ok(path.basename(resolvedRoot).startsWith("studio-soundtrack-policy-"));
	await fs.rm(resolvedRoot, { recursive: true, force: true });
}
