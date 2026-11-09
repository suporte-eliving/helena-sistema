// Scenes written for one video. The agent sends a complete HTML document that
// draws itself at any time through window.renderAt(seconds); the bundled
// headless browser seeks it frame by frame and saves PNG frames. The editor tab
// turns those frames into a clip itself: no native video encoder runs here,
// because unsigned ones are blocked by Windows Smart App Control.
import fs from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { z } from "zod";
import {
	makeCancelSignal,
	renderFrames,
	selectComposition,
} from "@remotion/renderer";
import { dataRoot } from "./store.mjs";
import { availableRenderPort, serveUrl } from "./remotion-jobs.mjs";
import { BUNDLED_FONTS } from "../fonts/bundled-fonts.mjs";

export const CUSTOM_SCENE_MAX_HTML = 400_000;
export const CUSTOM_SCENE_MAX_SECONDS = 60;
/** Rendered frames are working files: they go once the editor has built the clip. */
const KEEP_FRAMES_MS = 6 * 60 * 60 * 1000;

function scenesRoot() {
	return path.join(dataRoot(), "scenes");
}
export function customSceneDirectory(id) {
	if (!/^[a-f0-9-]{36}$/.test(id)) throw new Error("Cena inválida.");
	return path.join(scenesRoot(), id);
}
function frameName(frame) {
	return String(frame).padStart(5, "0") + ".png";
}
/** Path of one rendered frame, or null when it does not exist. */
export function customSceneFrame({ id, frame }) {
	if (!Number.isInteger(frame) || frame < 0) return null;
	const file = path.join(customSceneDirectory(id), frameName(frame));
	return fs.existsSync(file) ? file : null;
}
function sweep() {
	let entries = [];
	try {
		entries = fs.readdirSync(scenesRoot(), { withFileTypes: true });
	} catch {
		return;
	}
	for (const entry of entries) {
		const directory = path.join(scenesRoot(), entry.name);
		try {
			if (
				entry.isDirectory() &&
				Date.now() - fs.statSync(directory).mtimeMs > KEEP_FRAMES_MS
			)
				fs.rmSync(directory, { recursive: true, force: true });
		} catch {
			/* In use: the next sweep removes it. */
		}
	}
}

export const customSceneInput = z.strictObject({
	name: z.string().trim().min(1).max(80),
	html: z.string().min(40).max(CUSTOM_SCENE_MAX_HTML),
	durationSeconds: z.number().finite().min(0.2).max(CUSTOM_SCENE_MAX_SECONDS),
	width: z.number().int().min(64).max(2160).default(1080),
	height: z.number().int().min(64).max(3840).default(1920),
	fps: z.union([z.literal(24), z.literal(25), z.literal(30), z.literal(60)]).default(30),
	transparent: z.boolean().default(true),
	// The document is laid out on a stage this wide and scaled to the output.
	designWidth: z.number().int().min(64).max(3840).optional(),
	libraries: z.array(z.enum(["gsap", "three"])).max(4).default([]),
});

// 3D scenes draw with WebGL. The software renderer is slower than a graphics
// card but behaves the same on every computer, which a render must.
const CHROMIUM = { gl: "swangle" };

const globalKey = Symbol.for("ai-edita.custom-scenes.v1");
function runtime() {
	globalThis[globalKey] ??= { jobs: new Map(), queue: Promise.resolve() };
	return globalThis[globalKey];
}

// The document may only reach what a self-contained scene needs: inline code,
// data/blob images and Google Fonts. No other network access.
const POLICY =
	"default-src 'none'; script-src 'unsafe-inline' 'unsafe-eval' blob:; style-src 'unsafe-inline' https://fonts.googleapis.com; font-src data: https://fonts.gstatic.com; img-src data: blob:; media-src data: blob:; connect-src 'none'; frame-src 'none'; form-action 'none'; base-uri 'none'";

// Shipped under public/vendor so the portable package carries them.
const libraryCache = new Map();
function vendorFile(name) {
	if (!libraryCache.has(name)) {
		const file = [
			path.join(process.cwd(), "public", "vendor", name),
			path.join(process.cwd(), "apps", "web", "public", "vendor", name),
		].find((candidate) => fs.existsSync(candidate));
		if (!file)
			throw new Error(`Biblioteca ${name} ausente do pacote. Recompile o AI Edita.`);
		libraryCache.set(name, fs.readFileSync(file, "utf8"));
	}
	return libraryCache.get(name);
}
// A closing script tag inside inlined code would end the element early.
const inline = (code) => code.replaceAll("</script", "<\\/script");
const libraryTags = {
	// A global, for classic scripts.
	gsap: () => `<script>${inline(vendorFile("gsap.min.js"))}</script>`,
	// An ES module: the scene writes <script type="module"> and imports "three".
	// The two files become blob modules behind an import map, so nothing is
	// fetched from the network.
	three: () =>
		`<script>(function(){var u=function(c){return URL.createObjectURL(new Blob([c],{type:"text/javascript"}))};` +
		`var core=u(${inline(JSON.stringify(vendorFile("three.core.min.js")))});` +
		`var mod=u(${inline(JSON.stringify(vendorFile("three.module.min.js")))}.split("./three.core.min.js").join(core));` +
		`var m=document.createElement("script");m.type="importmap";m.textContent=JSON.stringify({imports:{three:mod}});` +
		`document.currentScript.after(m)})();</script>`,
};

const fontDataCache = new Map();
/** Only shipped paths from the application manifest are read; user HTML cannot choose a filesystem path. */
export function bundledSceneFontCss(html) {
	return BUNDLED_FONTS.filter((font) => html.includes(font.family)).map((font) => {
		if (!fontDataCache.has(font.file)) {
			const candidate = [
				path.join(process.cwd(), "public", font.file),
				path.join(process.cwd(), "apps", "web", "public", font.file),
				path.join(process.cwd(), "estudio", "apps", "web", "public", font.file),
			].find((file) => fs.existsSync(file));
			if (!candidate) throw new Error(`Fonte empacotada ausente: ${font.family}. Recompile o Estúdio antes de renderizar.`);
			const ext = path.extname(font.file).toLowerCase();
			const mime = ext === ".otf" ? "font/otf" : "font/ttf";
			fontDataCache.set(font.file, `data:${mime};base64,${fs.readFileSync(candidate).toString("base64")}`);
		}
		return `@font-face{font-family:"${font.family}";src:url("${fontDataCache.get(font.file)}");font-weight:${font.weight};font-style:${font.style};font-display:block;}`;
	}).join("\n");
}

/** The document the render engine loads: the policy and libraries go first. */
export function prepareSceneDocument({ html, libraries, transparent }) {
	const head =
		`<meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="${POLICY}">` +
		`<style>${bundledSceneFontCss(html)}html,body{margin:0;padding:0;overflow:hidden;${transparent ? "background:transparent" : ""}}</style>` +
		libraries.map((name) => libraryTags[name]()).join("");
	const source = html.replace(/^﻿/, "");
	if (/<head[^>]*>/i.test(source))
		return source.replace(/<head[^>]*>/i, (tag) => tag + head);
	if (/<html[^>]*>/i.test(source))
		return source.replace(/<html[^>]*>/i, (tag) => `${tag}<head>${head}</head>`);
	return `<!doctype html><html><head>${head}</head><body>${source}</body></html>`;
}

function publicJob(job) {
	const { cancel: _cancel, ...visible } = job;
	return visible;
}

function fail(job, error) {
	const cancelled = job.cancelRequested || /cancel/i.test(String(error?.message || error));
	Object.assign(job, {
		status: cancelled ? "cancelled" : "failed",
		step: cancelled ? "Renderização cancelada" : "A cena falhou ao renderizar",
		// The message is what the agent fixes its scene from.
		error: cancelled ? null : String(error?.message || error).slice(0, 3000),
		finishedAt: new Date().toISOString(),
	});
}

async function render(job, input) {
	const directory = customSceneDirectory(job.id);
	const { cancelSignal, cancel } = makeCancelSignal();
	job.cancel = cancel;
	try {
		if (job.cancelRequested) throw new Error("cancelled");
		sweep();
		fs.mkdirSync(directory, { recursive: true });
		Object.assign(job, { status: "running", step: "Preparando o motor de render", progress: 0.02 });
		const bundled = await serveUrl();
		const inputProps = {
			html: prepareSceneDocument(input),
			transparent: input.transparent,
			designWidth: input.designWidth ?? input.width,
			width: input.width,
			height: input.height,
			fps: input.fps,
			durationInFrames: job.frameCount,
		};
		const composition = await selectComposition({
			serveUrl: bundled,
			id: "AiEditaCustomScene",
			inputProps,
			chromiumOptions: CHROMIUM,
			port: await availableRenderPort(),
			logLevel: "warn",
		});
		job.step = "Desenhando os quadros";
		await renderFrames({
			serveUrl: bundled,
			composition,
			inputProps,
			imageFormat: "png",
			chromiumOptions: CHROMIUM,
			outputDir: null,
			muted: true,
			concurrency: 1,
			cancelSignal,
			port: await availableRenderPort(),
			logLevel: "warn",
			timeoutInMilliseconds: 45_000,
			onStart: () => {},
			onFrameBuffer: (buffer, frame) => {
				fs.writeFileSync(path.join(directory, frameName(frame)), buffer);
			},
			onFrameUpdate: (rendered) => {
				job.progress = Math.max(0.05, Math.min(0.99, rendered / job.frameCount));
				job.step = `Desenhando os quadros (${rendered}/${job.frameCount})`;
			},
		});
		for (let frame = 0; frame < job.frameCount; frame++)
			if (!customSceneFrame({ id: job.id, frame }))
				throw new Error(`Frame ${frame} was not rendered.`);
		Object.assign(job, {
			status: "succeeded",
			progress: 1,
			step: "Quadros prontos",
			finishedAt: new Date().toISOString(),
		});
	} catch (error) {
		fs.rmSync(directory, { recursive: true, force: true });
		fail(job, error);
	} finally {
		job.cancel = undefined;
	}
}

/** Queues one scene; renders run one at a time. */
export function startCustomScene(raw) {
	const input = customSceneInput.parse(raw);
	if (!/renderAt/.test(input.html))
		throw new Error(
			"The scene must define window.renderAt(seconds) and draw the frame for that time.",
		);
	const state = runtime();
	const job = {
		id: randomUUID(),
		name: input.name,
		status: "queued",
		progress: 0,
		step: "Na fila de render",
		transparent: input.transparent,
		width: input.width,
		height: input.height,
		fps: input.fps,
		durationSeconds: input.durationSeconds,
		frameCount: Math.max(1, Math.round(input.durationSeconds * input.fps)),
		createdAt: new Date().toISOString(),
	};
	state.jobs.set(job.id, job);
	if (state.jobs.size > 60) state.jobs.delete(state.jobs.keys().next().value);
	state.queue = state.queue.then(() => render(job, input)).catch(() => {});
	return publicJob(job);
}

export function getCustomScene(id) {
	const job = runtime().jobs.get(id);
	return job ? publicJob(job) : null;
}

export function cancelCustomScene(id) {
	const job = runtime().jobs.get(id);
	if (!job) return null;
	if (["queued", "running"].includes(job.status)) {
		job.cancelRequested = true;
		job.cancel?.();
	}
	return publicJob(job);
}

/** Frees the frames once the editor has built its clip. */
export function discardCustomScene(id) {
	const job = runtime().jobs.get(id);
	if (job && ["queued", "running"].includes(job.status)) return false;
	fs.rmSync(customSceneDirectory(id), { recursive: true, force: true });
	runtime().jobs.delete(id);
	return true;
}
