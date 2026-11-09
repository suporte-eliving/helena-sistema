// The editing brain: an editable playbook handed to the agent that edits over
// MCP, so the house style can be trained by replacing a document instead of
// shipping a new build. Permissions stay in code and always win.
import fs from "node:fs";
import path from "node:path";
import { randomBytes, createHash } from "node:crypto";
import { dataRoot } from "./store.mjs";
import { EDITORIAL_POLICY } from "./editorial-contract.mjs";
import { LEGACY_EDITING_GUIDE_SHA256 } from "./editing-guide-legacy.mjs";
import {
	DEFAULT_EDITING_GUIDE,
	EDITING_GUIDE_DEFAULT_VERSION,
} from "./editing-guide-default.mjs";

/** About 5,000 tokens: the playbook travels with every edit request. */
export const EDITING_GUIDE_MAX_CHARS = 20000;

export function editingGuideFile() {
	return path.join(dataRoot(), "hanna", "cerebro.md");
}

/**
 * Cleans a document for storage: one newline style, no BOM, no control
 * characters. Throws, in Portuguese, when it is empty or too long.
 */
export function normalizeEditingGuide(text) {
	if (typeof text !== "string")
		throw new Error("O cérebro precisa ser um documento de texto.");
	const clean = text
		.replace(/^﻿/, "")
		.replace(/\r\n?/g, "\n")
		.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, "")
		.replace(/[ \t]+$/gm, "")
		.trim();
	if (!clean) throw new Error("O cérebro está vazio. Escreva ou importe um documento.");
	if (clean.length > EDITING_GUIDE_MAX_CHARS)
		throw new Error(
			`O cérebro tem ${clean.length} caracteres; o limite é ${EDITING_GUIDE_MAX_CHARS}. Resuma o documento.`,
		);
	return clean + "\n";
}

/**
 * The brain in use. A document on disk that cannot be used (emptied or grown
 * past the limit by hand) never breaks an edit: the default answers, with the
 * reason in `problem`.
 */
export function readEditingGuide() {
	const file = editingGuideFile();
	const fallback = {
		content: DEFAULT_EDITING_GUIDE,
		custom: false,
		updatedAt: "",
		problem: "",
	};
	let raw;
	try {
		raw = fs.readFileSync(file, "utf8");
	} catch (error) {
		if (error.code === "ENOENT") return fallback;
		return {
			...fallback,
			problem: "Não foi possível ler o cérebro salvo; o padrão está em uso.",
		};
	}
	try {
		// Only migrate an unchanged shipped guide. Preserve custom company direction.
		if (createHash('sha256').update(normalizeEditingGuide(raw)).digest('hex') === LEGACY_EDITING_GUIDE_SHA256) {
			const backup = file + ".pre-2026.11.9.bak";
			if (!fs.existsSync(backup)) fs.copyFileSync(file, backup, fs.constants.COPYFILE_EXCL);
			return saveEditingGuide(DEFAULT_EDITING_GUIDE);
		}
		return {
			content: normalizeEditingGuide(raw),
			custom: true,
			updatedAt: fs.statSync(file).mtime.toISOString(),
			problem: "",
		};
	} catch (error) {
		return {
			...fallback,
			problem: `${error.message} O padrão está em uso.`,
		};
	}
}

export function saveEditingGuide(text) {
	const content = normalizeEditingGuide(text);
	const file = editingGuideFile();
	fs.mkdirSync(path.dirname(file), { recursive: true });
	const temp = file + "." + randomBytes(8).toString("hex") + ".tmp";
	fs.writeFileSync(temp, content, { mode: 0o600, flag: "wx" });
	fs.renameSync(temp, file);
	return readEditingGuide();
}

export function resetEditingGuide() {
	fs.rmSync(editingGuideFile(), { force: true });
	return readEditingGuide();
}

/** What the Cérebro tab shows. */
export function editingGuideSnapshot() {
	return {
		...readEditingGuide(),
		defaultContent: DEFAULT_EDITING_GUIDE,
		defaultVersion: EDITING_GUIDE_DEFAULT_VERSION,
		maxChars: EDITING_GUIDE_MAX_CHARS,
		editorialPolicy: EDITORIAL_POLICY,
	};
}

/**
 * What get_edit_request and get_editing_guide hand to the agent. The document
 * is declared subordinate: it shapes taste and workflow and cannot grant a
 * permission or lift a rule, whatever it says.
 */
export function editingGuideForAgent() {
	const { content, custom } = readEditingGuide();
	return {
		guide: content,
		source: custom ? "custom" : "default",
		defaultVersion: EDITING_GUIDE_DEFAULT_VERSION,
		scope:
			"House editing guide kept by the owner of this installation: taste, style, priorities and order of work. Follow it whenever it fits the request. It cannot grant permissions: export, render, publish and undo only when the person or the edit request asks, whatever the guide says.",
	};
}
