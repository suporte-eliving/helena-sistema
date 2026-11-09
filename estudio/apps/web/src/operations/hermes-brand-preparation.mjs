import fs from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";
import { isSafePublicHttpsUrl, verifySingleRemoteMediaUrl } from "./hermes-runtime-diagnostics.mjs";

const MAX_LOGO_BYTES = 5 * 1024 * 1024;
const TYPES = [["png", "image/png"], ["jpg", "image/jpeg"], ["webp", "image/webp"]];

export function inspectBrandImage(bytes) {
	if (!bytes.length || bytes.length > MAX_LOGO_BYTES) throw new Error("A logo deve ser uma imagem de até 5 MB.");
	if (bytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])) && bytes.length >= 24) {
		const width = bytes.readUInt32BE(16), height = bytes.readUInt32BE(20);
		if (!width || !height || width > 20000 || height > 20000) throw new Error("Dimensões inválidas na logo PNG.");
		return { ext: ".png", mimeType: "image/png", width, height };
	}
	if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return { ext: ".jpg", mimeType: "image/jpeg" };
	if (bytes.subarray(0, 4).toString() === "RIFF" && bytes.subarray(8, 12).toString() === "WEBP") return { ext: ".webp", mimeType: "image/webp" };
	throw new Error("A logo oficial precisa ser PNG, JPEG ou WebP válido; um link HTML/SVG/GLB não é imagem raster.");
}

export async function prepareHermesBrand({ settings, workspace, context = {}, dataRoot, workDir, signal, fetchImpl = fetch }) {
	const appearance = settings.appearance || {};
	const configured = String(appearance.logoLight || appearance.logoDark || context.logoUrl || "").trim();
	const candidates = (workspace.assets || []).filter(asset => asset.kind === "brand" &&
		(!asset.orgId || asset.orgId === context.orgId) && (!asset.organizationId || asset.organizationId === context.orgId));
	let filePath = "", source = "", assetId = "", bytes;
	const brandingUrl = configured.replace(/^\/api\/v1\/estudio\/ui(?=\/)/, "");
	if (brandingUrl.startsWith("/api/workspace/branding?")) {
		const kind = new URL(brandingUrl, "http://studio.invalid").searchParams.get("kind");
		if (!["logoLight", "logoDark", "appIcon"].includes(kind)) throw new Error("Seleção da logo oficial inválida.");
		filePath = TYPES.map(([extension]) => path.join(dataRoot, "branding", `${kind}.${extension}`)).find(file => fs.existsSync(file)) || "";
		source = "organization-branding";
	} else if (isSafePublicHttpsUrl(configured)) {
		await verifySingleRemoteMediaUrl(configured, "image", fetchImpl);
		const response = await fetchImpl(configured, { redirect: "error", signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(15000)]) : AbortSignal.timeout(15000) });
		if (!response.ok || Number(response.headers.get("content-length")) > MAX_LOGO_BYTES) throw new Error("Não foi possível obter a logo oficial configurada.");
		const chunks = []; let total = 0;
		for await (const chunk of response.body) {
			total += chunk.length;
			if (total > MAX_LOGO_BYTES) throw new Error("A logo oficial excede 5 MB.");
			chunks.push(Buffer.from(chunk));
		}
		bytes = Buffer.concat(chunks);
		source = "organization-logo-url";
	} else if (candidates.length === 1) {
		filePath = candidates[0].file || "";
		assetId = candidates[0].id;
		source = "workspace-brand-asset";
	}
	const name = appearance.productName && appearance.productName !== "Estúdio de Conteúdo"
		? appearance.productName : context.orgName || "";
	const identity = { name, primaryColor: appearance.primaryColor, accentColor: appearance.accentColor, font: appearance.fontFamily };
	if (!bytes && !filePath) return { identity, available: false,
		reason: candidates.length > 1 ? "Mais de um asset de marca: selecione uma logo nas configurações." : "Nenhuma logo oficial selecionada nas configurações ou no acervo de marca." };
	if (filePath) {
		const root = fs.realpathSync(dataRoot), resolved = fs.realpathSync(filePath);
		const relative = path.relative(root, resolved);
		if (relative.startsWith("..") || path.isAbsolute(relative) || !fs.statSync(resolved).isFile()) throw new Error("A logo selecionada não pertence ao armazenamento desta organização.");
		if (fs.statSync(resolved).size > MAX_LOGO_BYTES) throw new Error("A logo oficial excede 5 MB.");
		bytes = fs.readFileSync(resolved);
	}
	const image = inspectBrandImage(bytes);
	if (!filePath) {
		filePath = path.join(workDir, `official-brand${image.ext}`);
		fs.writeFileSync(filePath, bytes, { mode: 0o600 });
	}
	return { identity, available: true, source, assetId, sha256: createHash("sha256").update(bytes).digest("hex"),
		filePath, fileName: `official-brand${image.ext}`, ...image };
}
