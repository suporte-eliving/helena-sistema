import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";

// Turbopack creates hashed external-package aliases under .next/node_modules.
// Standalone tracing copies their original pnpm targets incompletely, while the
// deployed production tree contains runtime/native dependencies. Resolve both
// entry points to that same complete tree, without hard-coding Turbopack hashes.
export function linkRemotionRuntime(webRoot) {
	const requireWeb = createRequire(path.join(webRoot, "package.json"));
	const scope = path.join(webRoot, ".next", "node_modules", "@remotion");
	const entries = fs.readdirSync(scope);
	const linked = [];
	for (const name of ["bundler", "renderer"]) {
		const target = path.dirname(requireWeb.resolve(`@remotion/${name}/package.json`));
		const canonicalVersion = JSON.parse(fs.readFileSync(path.join(target, "package.json"), "utf8")).version;
		const aliases = entries.filter((entry) => entry === name || entry.startsWith(`${name}-`));
		if (!aliases.length) throw new Error(`Alias Next de @remotion/${name} ausente.`);
		for (const alias of aliases) {
			const link = path.join(scope, alias);
			if (!fs.lstatSync(link).isSymbolicLink()) {
				throw new Error(`O alias Next deve ser um link: ${alias}`);
			}
			const tracedVersion = JSON.parse(fs.readFileSync(path.join(link, "package.json"), "utf8")).version;
			if (tracedVersion !== canonicalVersion) {
				throw new Error(`Versões divergentes de @remotion/${name}: ${tracedVersion} / ${canonicalVersion}`);
			}
			fs.unlinkSync(link);
			fs.symlinkSync(
				process.platform === "win32" ? target : path.relative(scope, target),
				link,
				process.platform === "win32" ? "junction" : "dir",
			);
			// Exercise the compiled route's exact alias, including native bindings.
			createRequire(path.join(webRoot, ".next", "package.json"))(`@remotion/${alias}`);
			linked.push({ alias, target });
		}
	}
	return linked;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
	console.log(JSON.stringify(linkRemotionRuntime(path.resolve(process.argv[2] || "apps/web"))));
}
