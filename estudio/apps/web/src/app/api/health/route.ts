import { localDatabaseStatus } from "@/operations/store.mjs";
import { proxySharedSecret } from "@/operations/request-context.mjs";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET() {
	const integrado = process.env.ESTUDIO_REQUIRE_PROXY_SIG === "1";
	const headers = new Headers({ "Cache-Control": "no-store" });
	if (integrado) headers.set("X-Estudio-Mode", "erp");

	if (process.env.AI_EDITA_LOCAL_MODE !== "1") {
		return new Response(integrado ? "Modo local indisponível" : "OK", {
			status: integrado ? 503 : 200,
			headers,
		});
	}
	if (integrado && proxySharedSecret().length < 16) {
		return new Response("Proxy interno indisponível", { status: 503, headers });
	}

	try {
		const database = localDatabaseStatus();
		headers.set("X-AI-Edita-Storage", "sqlite");
		headers.set("X-AI-Edita-Database-Version", String(database.userVersion));
	} catch {
		return new Response("Armazenamento indisponível", { status: 503, headers });
	}
	if (!integrado) {
		// The Windows launcher uses these headers to recognize its own installation.
		headers.set("X-AI-Edita-Build", process.env.AI_EDITA_BUILD ?? "");
		headers.set("X-AI-Edita-Install", process.env.AI_EDITA_INSTALL ?? "");
	}
	return new Response("OK", { headers });
}
