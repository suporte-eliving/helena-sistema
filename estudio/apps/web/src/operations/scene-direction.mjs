import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { repoRoot } from "./store.mjs";

export function sceneDirectionForHermes() {
	const candidates = [
		path.join(repoRoot(), "packs", "scene-direction.json"),
		fileURLToPath(new URL("../../../../packs/scene-direction.json", import.meta.url)),
	];
	const file = candidates.find((candidate) => fs.existsSync(candidate));
	if (!file) throw new Error("Direção de cenas do Estúdio ausente na instalação.");
	const policy = JSON.parse(fs.readFileSync(file, "utf8"));
	return `${policy.instruction}\nMatriz por função: ${JSON.stringify(policy.roles)}`;
}
