// Deterministic real-codec pilot. No account, model call or publication.
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { createRequire } from "node:module";
import { createHash } from "node:crypto";
import { findExecutable } from "../apps/web/src/operations/spawn-safe.mjs";
import { validateExportFile } from "../apps/web/src/operations/export-quality.mjs";
import { aacPrerollPackets, remuxExportAudioToReelsAac } from "../apps/web/src/operations/export-audio.mjs";
import { probeMedia } from "../apps/web/src/operations/probe.mjs";

process.env.AI_EDITA_REPO_ROOT ||= path.resolve(import.meta.dirname, "..");

const root = process.env.STUDIO_QUALITY_OUTPUT_DIR || await fs.mkdtemp(path.join(os.tmpdir(), "studio-quality-pilot-"));
await fs.mkdir(root, { recursive: true });
const require = createRequire(new URL("../apps/web/package.json", import.meta.url));
const binary = (type) => findExecutable(type) || require("@remotion/renderer").RenderInternals.getExecutablePath({ type, indent: false, logLevel: "error", binariesDirectory: null });
const ffmpeg = binary("ffmpeg"), ffprobe = binary("ffprobe");
const run = (args) => execFileSync(ffmpeg, ["-nostdin", "-hide_banner", "-loglevel", "error", "-y", ...args], { cwd: root, maxBuffer: 64 * 1024 * 1024, windowsHide: true });
const pcm = (file) => {
	const bytes = run(["-i", file, "-map", "0:a:0", "-ac", "1", "-ar", "48000", "-f", "f32le", "-"]);
	return new Float32Array(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength));
};
const videoFrames = (file) => run(["-i", file, "-map", "0:v:0", "-f", "framemd5", "-"]).toString().split("\n").filter((line) => line && !line.startsWith("#")).map((line) => line.split(",").at(-1).trim());
function lagAt(reference, samples, start) {
	let best = { samples: 0, correlation: -2 };
	for (let lag = -2500; lag <= 2500; lag++) {
		let ab = 0, aa = 0, bb = 0;
		for (let index = start; index < Math.min(start + 24000, reference.length - 2500); index += 79) {
			const other = index + lag;
			if (other < 0 || other >= samples.length) continue;
			const a = reference[index], b = samples[other]; ab += a*b; aa += a*a; bb += b*b;
		}
		const correlation = ab / Math.sqrt(aa * bb);
		if (correlation > best.correlation) best = { samples: lag, correlation };
	}
	return best;
}
function audioPacketHash(file, omitPackets = 0) {
	return createHash("sha256").update(run(["-i", file, "-map", "0:a:0", "-c:a", "copy", ...(omitPackets ? ["-bsf:a", `noise=amount=0:drop='lt(n,${omitPackets})'`] : []), "-f", "adts", "-"])).digest("hex");
}
try {
	// Three clips, actual bundled font and nonperiodic chirp/noise/pulses.
	await fs.copyFile(new URL("../apps/web/public/editing-templates/fonts/Montserrat.ttf", import.meta.url), path.join(root, "Montserrat.ttf"));
	const sound = Buffer.alloc(9 * 48000 * 4); let seed = 917;
	for (let index = 0; index < 9 * 48000; index++) {
		const time = index / 48000; seed = (1664525 * seed + 1013904223) >>> 0;
		const noise = seed / 4294967296 * 2 - 1, envelope = time % 1 < 0.18 ? 0.4 : 0.1;
		sound.writeFloatLE(envelope * (0.65 * Math.sin(2 * Math.PI * (80*time + 110*time*time)) + 0.35*noise), index * 4);
	}
	await fs.writeFile(path.join(root, "signal.f32"), sound);
	const results = [];
	for (const variant of [
		{ name: "aac-48k-bframes", rate: 48000, codec: "aac", bframes: 3 },
		{ name: "aac-44k-bframes", rate: 44100, codec: "aac", bframes: 3 },
		{ name: "opus-48k-bframes", rate: 48000, codec: "libopus", bframes: 3 },
		{ name: "aac-48k-no-bframes", rate: 48000, codec: "aac", bframes: 0 },
		{ name: "silent-bframes", rate: 0, codec: "", bframes: 3 },
	]) {
		const source = path.join(root, `${variant.name}.mp4`);
		const visual = [0, 1, 2].map((index) => `[${index}:v]drawtext=fontfile=Montserrat.ttf:text='ETAPA ${index+1}':fontsize=28:fontcolor=white:x=(w-tw)/2:y=35[v${index}]`).join(";") + ";[v0][v1][v2]concat=n=3:v=1:a=0[v]";
		run(["-f", "lavfi", "-i", "testsrc2=size=270x480:rate=24:duration=3", "-f", "lavfi", "-i", "color=c=navy:size=270x480:rate=24:duration=3", "-f", "lavfi", "-i", "color=c=darkgreen:size=270x480:rate=24:duration=3",
			...(variant.rate ? ["-f", "f32le", "-ar", "48000", "-ac", "1", "-i", "signal.f32"] : []), "-filter_complex", visual, "-map", "[v]",
			...(variant.rate ? ["-map", "3:a:0", "-c:a", variant.codec, "-ar", String(variant.rate), "-b:a", "96k"] : []), "-c:v", "libx264", "-bf", String(variant.bframes), "-pix_fmt", "yuv420p", "-movflags", "+faststart", "-t", "9", source]);
		const expected = { width: 270, height: 480, duration: 9, fps: 24, hasAudio: Boolean(variant.rate) };
		const before = await validateExportFile(source, { expected }), originalFrames = videoFrames(source);
		const reference = variant.rate ? pcm(source) : null;
		const packets = JSON.parse(execFileSync(ffprobe, ["-v", "error", "-select_streams", "a:0", "-read_intervals", "%+#32", "-show_packets", "-show_streams", "-of", "json", source], { windowsHide: true }));
		const priming = variant.codec === "aac" ? aacPrerollPackets(packets) : 0;
		const packetHash = variant.codec === "aac" && variant.rate === 48000 ? audioPacketHash(source, priming) : null;
		assert.equal(await remuxExportAudioToReelsAac(source), true, `${variant.name}: normalization failed`);
		const after = await validateExportFile(source, { expected });
		const profile = await probeMedia(source, "export");
		assert.equal(profile.reelProfile?.compatible, true, `${variant.name}: existing no-edit-list profile must pass`);
		assert.deepEqual(videoFrames(source), originalFrames, `${variant.name}: every video frame must survive unchanged`);
		assert.equal(after.facts.videoStart, 0);
		if (packetHash) assert.equal(audioPacketHash(source), packetHash, "Audible AAC packet bytes must not be re-encoded");
		const decoded = reference ? pcm(source) : null;
		const timing = reference ? [4800, 210000, 380000].map((start) => lagAt(reference, decoded, start)) : [];
		for (const point of timing) {
			assert.ok(Math.abs(point.samples) <= 2, `${variant.name}: decoded audio shifted by ${point.samples} samples`);
			assert.ok(point.correlation > 0.9, `${variant.name}: waveform mismatch ${point.correlation}`);
		}
		assert.equal(await remuxExportAudioToReelsAac(source), true);
		const second = await validateExportFile(source, { expected });
		assert.deepEqual(second.facts, after.facts, "A second normalization cannot accumulate timing shifts");
		if (reference) assert.equal(lagAt(reference, pcm(source), 210000).samples, 0);
		results.push({ name: variant.name, before: before.facts, after: after.facts, primingPackets: priming, retainedVideoFrames: originalFrames.length, retainedAacPacketsUnchanged: Boolean(packetHash), timing, repeatedNormalizationStable: true, sha256: second.sha256, profile: "passed-no-editlists" });
	}
	const example = path.join(root, "aac-48k-bframes.mp4");
	await assert.rejects(validateExportFile(example, { expected: { duration: 70 } }), /duração/);
	await assert.rejects(validateExportFile(example, { signal: AbortSignal.abort() }), /cancelada/);
	const bytes = await fs.readFile(example), broken = path.join(root, "truncated.mp4");
	await fs.writeFile(broken, bytes.subarray(0, Math.floor(bytes.length * 0.7)));
	await assert.rejects(validateExportFile(broken), /leitura\/decodificação|reprovada/);
	console.log(JSON.stringify({ pass: true, results, truncatedFileRejected: true, incorrectDurationRejected: true, cancellation: true, visualReview: "pending", limitation: "Dropping explicitly discarded AAC priming preserves timing and retained packets; initial decoder warm-up may differ slightly. This is technical QA, not a speech or editorial approval." }, null, 2));
} finally {
	if (!process.env.STUDIO_QUALITY_OUTPUT_DIR) await fs.rm(root, { recursive: true, force: true });
}
