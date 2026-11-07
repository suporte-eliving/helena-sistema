import fs from "node:fs";
import path from "node:path";
import { spawn } from "node:child_process";

/**
 * Localiza um executável no PATH do sistema operacional (Windows e POSIX).
 */
export function findExecutable(name) {
	if (!name || typeof name !== "string") return "";
	const trimmed = name.trim();
	if (!trimmed) return "";

	// Se já vier caminho absoluto ou relativo explícito:
	if (trimmed.includes("/") || trimmed.includes("\\")) {
		try {
			if (fs.existsSync(trimmed) && fs.statSync(trimmed).isFile()) {
				return trimmed;
			}
		} catch {
			return "";
		}
		return "";
	}

	const exts =
		process.platform === "win32" ? [".exe", ".cmd", ".bat", ""] : [""];
	const dirs = (process.env.PATH || "").split(path.delimiter).filter(Boolean);
	for (const dir of dirs) {
		for (const ext of exts) {
			const candidate = path.join(dir, `${trimmed}${ext}`);
			try {
				if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) {
					return candidate;
				}
			} catch {
				// Ignora diretórios sem permissão no PATH.
			}
		}
	}
	return "";
}

/**
 * Quando o executável no Windows é um wrapper `.cmd` gerado pelo npm/pnpm
 * (ex.: `C:\Program Files\nodejs\npx.cmd`, `%APPDATA%\npm\claude.cmd`, `codex.cmd`),
 * extrai o script `.js` alvo para rodar direto via `node.exe` (`shell: false`),
 * eliminando 100% o `cmd.exe`, problemas de espaços em `C:\Program Files` e
 * truncamento de argumentos multi-linha.
 */
export function resolveWindowsCmdNodeTarget(cmdPath) {
	if (typeof cmdPath !== "string" || !/\.cmd$/i.test(cmdPath)) return "";
	try {
		const content = fs.readFileSync(cmdPath, "utf8");
		const baseDir = path.dirname(cmdPath);
		const patterns = [
			/"%(?:~)?dp0\\?([^"\r\n]+\.(?:c|m)?js)"/gi,
			/"\$basedir\/([^"\r\n]+\.(?:c|m)?js)"/gi,
		];
		for (const regex of patterns) {
			let match;
			while ((match = regex.exec(content)) !== null) {
				const rel = match[1].replace(/[\\/]+/g, path.sep);
				// Ignora o próprio `node_modules\npm\bin\node-gyp-bin` se houver; queremos o script final (último match válido)
				const resolved = path.resolve(baseDir, rel);
				if (fs.existsSync(resolved) && fs.statSync(resolved).isFile()) {
					return resolved;
				}
			}
		}
	} catch {
		// Fallback para invocação via cmd.exe abaixo.
	}
	return "";
}

/**
 * Escapa um argumento individual para `cmd.exe /d /s /c "..."` no Windows,
 * preservando espaços (como `C:\Program Files\...`) e impedindo expansão de `%VAR%`.
 */
export function quoteWinCmdArg(value) {
	const raw = String(value ?? "")
		.replace(/\r?\n/g, " ")
		.replace(/%/g, "%%");
	if (raw.length === 0) return '""';
	// Escapa barras invertidas imediatamente antes de aspas ou no final da string, depois escapa aspas
	const escaped = raw
		.replace(/(\\*)"/g, '$1$1\\"')
		.replace(/(\\+)$/g, "$1$1");
	return `"${escaped}"`;
}

/**
 * Monta o comando + argumentos prontos para `child_process.spawn` sem nunca usar
 * `shell: true` cru em caminhos com espaços no Windows.
 */
export function buildSafeSpawnSpec(
	binPath,
	args = [],
	platform = process.platform,
) {
	const cleanArgs = Array.isArray(args) ? args.map((a) => String(a ?? "")) : [];

	if (platform !== "win32" || !/\.(cmd|bat)$/i.test(binPath)) {
		return {
			command: binPath,
			args: cleanArgs,
			shell: false,
			windowsVerbatimArguments: false,
		};
	}

	const nodeScript = resolveWindowsCmdNodeTarget(binPath);
	if (nodeScript) {
		return {
			command: process.execPath,
			args: [nodeScript, ...cleanArgs],
			shell: false,
			windowsVerbatimArguments: false,
		};
	}

	const comSpec = process.env.ComSpec || "cmd.exe";
	const innerCommand = [
		quoteWinCmdArg(binPath),
		...cleanArgs.map(quoteWinCmdArg),
	].join(" ");

	return {
		command: comSpec,
		// O par externo de aspas é consumido por `cmd.exe /d /s /c`, preservando intactas as aspas de "C:\Program Files\..."
		args: ["/d", "/s", "/c", `"${innerCommand}"`],
		shell: false,
		windowsVerbatimArguments: true,
	};
}

/**
 * Executa `spawn` de forma segura em Windows e Linux, inclusive quando o binário
 * mora em `C:\Program Files\...` ou diretórios de usuário com espaços.
 */
export function spawnSafe(binPath, args = [], options = {}) {
	const spec = buildSafeSpawnSpec(binPath, args);
	return spawn(spec.command, spec.args, {
		...options,
		windowsHide: options.windowsHide ?? true,
		shell: spec.shell,
		windowsVerbatimArguments: spec.windowsVerbatimArguments,
	});
}
