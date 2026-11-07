// The editor is a separate container. Its loopback is never the CRM in ERP mode.
export function resolveCrmInternalBaseUrl(env = process.env) {
	const configured = (env.CRM_INTERNAL_URL || env.NEXT_PUBLIC_APP_URL || "").trim();
	if (!configured && env.ESTUDIO_REQUIRE_PROXY_SIG === "1") {
		throw new Error("Configure CRM_INTERNAL_URL para conectar o Estúdio ao CRM.");
	}
	const url = new URL(configured || "http://127.0.0.1:3000");
	if (!["http:", "https:"].includes(url.protocol) || url.username || url.password || url.search || url.hash) {
		throw new Error("CRM_INTERNAL_URL deve ser um endereço HTTP ou HTTPS sem credenciais.");
	}
	if (url.hostname === "localhost") url.hostname = "127.0.0.1";
	return url.href.replace(/\/+$/, "");
}
