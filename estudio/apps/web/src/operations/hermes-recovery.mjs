import fs from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { dataRoot } from "./store.mjs";
import { isTrustedPicsartCdnUrl } from "./hermes-runtime-diagnostics.mjs";

function recoveryDirectory(taskId) {
	if (!/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(taskId)) return null;
	return path.join(dataRoot(), "hermes-recovery", taskId);
}

export function readHermesResult(taskId) {
	const directory = recoveryDirectory(taskId);
	if (!directory) return null;
	const video = path.join(directory, "result.mp4");
	const voiceover = path.join(directory, "voiceover.mp3");
	const info = fs.statSync(video, { throwIfNoEntry: false });
	const audio = fs.existsSync(voiceover) ? voiceover : null;
	if (info?.isFile() && info.size > 64) return { video, voiceover: audio };
	let remoteCheckpoint = null;
	try {
		const checkpoint = JSON.parse(fs.readFileSync(path.join(directory, "checkpoint.json"), "utf8"));
		if (checkpoint.version === 1 && checkpoint.taskId === taskId && checkpoint.remote === true &&
			["submitted", "scene", "job", "export"].includes(checkpoint.phase)) remoteCheckpoint = checkpoint;
	} catch { /* Missing/partial receipts never authorize another inference. */ }
	const receipt = path.join(directory, "export-url");
	if (fs.existsSync(receipt)) {
		const exportUrl = fs.readFileSync(receipt, "utf8");
		if (isTrustedPicsartCdnUrl(exportUrl)) return { exportUrl, voiceover: audio, ...(remoteCheckpoint ? { remoteCheckpoint } : {}) };
	}
	return remoteCheckpoint ? { checkpoint: remoteCheckpoint, voiceover: audio } : null;
}

// Only a remote task identity crosses the process boundary. Opaque Picsart job
// handles and signed asset URLs stay in the private, organization-bound bridge.
export function saveHermesCheckpoint(taskId, phase = "submitted", voiceover) {
	if (!["submitted", "scene", "job", "export"].includes(phase)) return false;
	const directory = prepareRecoveryDirectory(taskId, voiceover);
	if (!directory) return false;
	writeRecoveryFile(directory, "checkpoint.json", (file) => fs.writeFileSync(file,
		JSON.stringify({ version: 1, taskId, remote: true, phase, updatedAt: new Date().toISOString() }),
		{ mode: 0o600 }));
	return true;
}

function prepareRecoveryDirectory(taskId, voiceover) {
	const directory = recoveryDirectory(taskId);
	if (!directory) return null;
	fs.mkdirSync(directory, { recursive: true, mode: 0o700 });
	if (voiceover && voiceover !== path.join(directory, "voiceover.mp3")) {
		fs.copyFileSync(voiceover, path.join(directory, "voiceover.mp3"));
	}
	return directory;
}

function writeRecoveryFile(directory, name, write) {
	const partial = path.join(directory, randomUUID() + ".part");
	try {
		write(partial);
		fs.renameSync(partial, path.join(directory, name));
	} finally {
		fs.rmSync(partial, { force: true });
	}
}

export function saveHermesExportUrl(taskId, exportUrl, voiceover) {
	if (!isTrustedPicsartCdnUrl(exportUrl)) return false;
	const directory = prepareRecoveryDirectory(taskId, voiceover);
	if (!directory) return false;
	writeRecoveryFile(directory, "export-url", (file) => fs.writeFileSync(file, exportUrl, { mode: 0o600 }));
	return true;
}

export function saveHermesResult(taskId, video, voiceover) {
	const directory = prepareRecoveryDirectory(taskId, voiceover);
	// Publish the completed MP4 last. A crash during the copy cannot expose a partial result.
	if (directory) writeRecoveryFile(directory, "result.mp4", (file) => fs.copyFileSync(video, file));
}

export function clearHermesResult(taskId) {
	const directory = recoveryDirectory(taskId);
	if (directory) fs.rmSync(directory, { recursive: true, force: true });
}
