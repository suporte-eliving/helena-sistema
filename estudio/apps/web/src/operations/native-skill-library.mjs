import fs from "node:fs";
import path from "node:path";

export const MAX_NATIVE_SKILL_CHARACTERS = 12_000;
const MAX_FILE_BYTES = 2 * 1024 * 1024;
const skillId = /^[a-z0-9][a-z0-9-]{0,95}$/;

function confined(base, candidate) {
	const relative = path.relative(base, candidate);
	if (!relative || (!relative.startsWith(`..${path.sep}`) && relative !== ".." && !path.isAbsolute(relative))) return;
	throw new Error("Referência de skill fora da biblioteca autorizada.");
}

function markdownPath(value) {
	if (typeof value !== "string" || value.length > 240 || value.includes("\\") || value.includes("\0") || value.includes("%") || path.posix.isAbsolute(value) || value.split("/").some((part) => !part || part === "." || part === "..") || !value.endsWith(".md")) {
		throw new Error("Referência Markdown inválida.");
	}
	return value;
}

export function defaultNativeSkillRoot() {
	if (process.env.ESTUDIO_NATIVE_SKILLS_DIR) return path.resolve(process.env.ESTUDIO_NATIVE_SKILLS_DIR);
	const cwd = process.cwd();
	const repo = process.env.AI_EDITA_REPO_ROOT || (cwd.replaceAll("\\", "/").endsWith("/apps/web") ? path.resolve(cwd, "../..") : cwd);
	return path.join(repo, "agent-skills");
}

/** Read-only, public guidance. No scripts, arbitrary filesystem reads or runtime tools. */
export function createNativeSkillLibrary({ root = defaultNativeSkillRoot() } = {}) {
	const realRoot = fs.realpathSync(root);
	const manifestFile = fs.realpathSync(path.join(realRoot, "manifest.json"));
	confined(realRoot, manifestFile);
	const manifest = JSON.parse(fs.readFileSync(manifestFile, "utf8"));
	if (manifest.schema !== "eliving.studio.native-skills/v1" || manifest.guidanceOnly !== true || !Array.isArray(manifest.skills) || manifest.skills.length > 100) throw new Error("Manifesto de skills incompatível.");
	const entries = new Map();
	for (const item of manifest.skills) {
		if (!skillId.test(item.id) || entries.has(item.id) || !Array.isArray(item.files) || item.files.length > 1000 || !item.files.includes("SKILL.md")) throw new Error("Entrada de skill inválida.");
		for (const file of item.files) markdownPath(file);
		entries.set(item.id, item);
	}
	return {
		list() {
			return { guidanceOnly: true, runtimeTools: false, count: entries.size, skills: [...entries.values()].map((item) => ({ id: item.id, group: item.group, description: String(item.description || "").slice(0, 400), source: item.repo, revision: item.commit })) };
		},
		read({ id, file = "SKILL.md", offset = 0, maxCharacters = MAX_NATIVE_SKILL_CHARACTERS }) {
			if (typeof id !== "string" || !skillId.test(id) || !entries.has(id)) throw new Error("Skill não autorizada.");
			const entry = entries.get(id);
			markdownPath(file);
			if (!entry.files.includes(file)) throw new Error("Referência não autorizada pelo manifesto.");
			if (!Number.isSafeInteger(offset) || offset < 0 || !Number.isSafeInteger(maxCharacters) || maxCharacters < 1 || maxCharacters > MAX_NATIVE_SKILL_CHARACTERS) throw new Error("Limite de leitura inválido.");
			const directory = fs.realpathSync(path.join(realRoot, id));
			confined(realRoot, directory);
			const target = fs.realpathSync(path.join(directory, file));
			confined(directory, target);
			if (!fs.statSync(target).isFile() || fs.statSync(target).size > MAX_FILE_BYTES) throw new Error("Documento de skill excede o limite.");
			const text = fs.readFileSync(target, "utf8");
			if (offset > text.length) throw new Error("Cursor de leitura inválido.");
			const content = text.slice(offset, offset + maxCharacters);
			const nextOffset = offset + content.length;
			return { guidanceOnly: true, runtimeTools: false, id, file, content, totalCharacters: text.length, nextOffset: nextOffset < text.length ? nextOffset : null, references: entry.files.filter((name) => name !== file) };
		},
	};
}
