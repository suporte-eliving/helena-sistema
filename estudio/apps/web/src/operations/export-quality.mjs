import fs from "node:fs";
import { createHash } from "node:crypto";
import { findExecutable, spawnSafe } from "./spawn-safe.mjs";

async function executable(name) {
	const installed = findExecutable(name);
	if (installed) return installed;
	try {
		const { RenderInternals } = await import("@remotion/renderer");
		const bundled = RenderInternals.getExecutablePath({ type: name, indent: false, logLevel: "error", binariesDirectory: null });
		await fs.promises.access(bundled);
		return bundled;
	} catch { throw new Error(`${name} indisponível: o arquivo ainda não foi aprovado pela verificação de exportação.`); }
}

function run(binary, args, { signal, timeoutMs = 120_000 } = {}) {
	return new Promise((resolve, reject) => {
		if (signal?.aborted) return reject(new Error("Verificação de exportação cancelada."));
		const child = spawnSafe(binary, args, { stdio: ["ignore", "pipe", "pipe"], windowsHide: true });
		let stdout = "", stderr = "", stopped = "";
		child.stdout.on("data", (data) => { stdout = (stdout + data).slice(-2_000_000); });
		child.stderr.on("data", (data) => { stderr = (stderr + data).slice(-12_000); });
		const abort = () => { stopped = "cancelada"; child.kill("SIGKILL"); };
		const timer = setTimeout(() => { stopped = "excedeu o prazo"; child.kill("SIGKILL"); }, timeoutMs);
		signal?.addEventListener("abort", abort, { once: true });
		const cleanup = () => { clearTimeout(timer); signal?.removeEventListener("abort", abort); };
		child.once("error", (error) => { cleanup(); reject(error); });
		child.once("close", (code) => {
			cleanup();
			if (stopped) reject(new Error(`Verificação de exportação ${stopped}.`));
			else if (code !== 0) reject(new Error(`O arquivo exportado falhou na leitura/decodificação: ${stderr.slice(-1800)}`));
			else resolve(stdout);
		});
	});
}

const finite = (value) => Number.isFinite(Number(value)) ? Number(value) : null;
const rate = (value) => {
	const [numerator, denominator = "1"] = String(value ?? "").split("/");
	return Number(denominator) ? finite(Number(numerator) / Number(denominator)) : null;
};

// Metadata checks are distinct from editorial approval: no claim of face
// clearance, spelling, brand correctness or lip sync is made by this gate.
export function assessExportMetadata(probe, expected = {}) {
	const video = probe.streams?.find((stream) => stream.codec_type === "video");
	const audio = probe.streams?.find((stream) => stream.codec_type === "audio");
	const facts = {
		width: video?.width, height: video?.height,
		duration: finite(video?.duration ?? probe.format?.duration),
		fps: rate(video?.avg_frame_rate), videoCodec: video?.codec_name,
		hasAudio: Boolean(audio), audioCodec: audio?.codec_name ?? null,
		audioSampleRate: audio ? finite(audio.sample_rate) : null,
		videoStart: finite(video?.start_time), audioStart: audio ? finite(audio.start_time) : null,
		audioDuration: audio ? finite(audio.duration) : null,
	};
	const issues = [];
	if (!video || !facts.width || !facts.height || !(facts.duration > 0)) issues.push("fluxo de vídeo inválido");
	for (const dimension of ["width", "height"]) {
		if (expected[dimension] && facts[dimension] !== expected[dimension]) issues.push(`${dimension} difere da composição`);
	}
	const tolerance = Math.max(0.06, 2 / (expected.fps || facts.fps || 24));
	if (expected.duration && Math.abs(facts.duration - expected.duration) > tolerance) issues.push("duração difere da timeline em mais de dois quadros");
	if (expected.fps && (!facts.fps || Math.abs(facts.fps - expected.fps) > 0.02)) issues.push("FPS difere da composição");
	if (expected.hasAudio === true && !audio) issues.push("a faixa de áudio esperada está ausente");
	const warnings = [];
	if (audio && facts.videoStart !== null && facts.audioStart !== null && Math.abs(facts.videoStart - facts.audioStart) > tolerance) warnings.push("Os inícios das faixas diferem em mais de dois quadros; revisar sincronismo.");
	return { facts, issues, warnings };
}

export async function inspectExportFile(file, { signal } = {}) {
	const binary = await executable("ffprobe");
	return JSON.parse(await run(binary, ["-v", "error", "-protocol_whitelist", "file,pipe", "-show_format", "-show_streams", "-of", "json", file], { signal }));
}

/** @param {string} file @param {{expected?: {width?: number, height?: number, fps?: number, duration?: number, hasAudio?: boolean}, signal?: AbortSignal}} options */
export async function validateExportFile(file, { expected = {}, signal } = {}) {
	const probe = await inspectExportFile(file, { signal });
	const assessment = assessExportMetadata(probe, expected);
	if (assessment.issues.length) throw new Error(`Exportação reprovada: ${assessment.issues.join("; ")}.`);
	// O FFmpeg do Remotion não inclui o encoder padrão wrapped_avframe da saída null.
	// Descartar os dados depois de decodificar vídeo e áudio mantém a checagem integral.
	await run(await executable("ffmpeg"), [
		"-nostdin", "-v", "error", "-xerror", "-err_detect", "explode",
		"-protocol_whitelist", "file,pipe", "-i", file,
		"-map", "0:v:0", "-map", "0:a:0?",
		"-c:v", "rawvideo", "-c:a", "pcm_s16le", "-f", "null", "-",
	], {
		signal, timeoutMs: Math.min(900_000, Math.max(120_000, assessment.facts.duration * 3000)),
	});
	const hash = createHash("sha256");
	for await (const chunk of fs.createReadStream(file)) hash.update(chunk);
	return {
		version: 1, status: "technical_pass", checkedAt: new Date().toISOString(),
		sha256: hash.digest("hex"), bytes: (await fs.promises.stat(file)).size,
		...assessment, decodedEntireFile: true, visualReview: "pending",
		unverified: ["editorial_quality", "subject_occlusion", "brand_identity", "speech_content", "lip_sync"],
	};
}
