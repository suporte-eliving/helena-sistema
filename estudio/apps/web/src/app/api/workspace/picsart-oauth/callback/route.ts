import { completePicsartOauthFlow } from "@/operations/hermes-picsart-runner.mjs";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: Request) {
	const url = new URL(request.url);
	const error = url.searchParams.get("error");
	if (error) {
		return new Response(
			"<!doctype html><html lang='pt-BR'><meta charset='utf-8'><body style='background:#0b0f14;color:#fff;font-family:sans-serif;padding:32px'><h2>Autorização cancelada</h2><p>Você pode fechar esta aba e tentar novamente no Estúdio.</p></body></html>",
			{ status: 200, headers: { "Content-Type": "text/html; charset=utf-8" } },
		);
	}
	const state = url.searchParams.get("state") || "";
	const code = url.searchParams.get("code") || "";
	const parts = state.split(".");
	const flowId = parts.length === 6 ? parts[1] : "";
	if (!flowId || !code) {
		return new Response(
			"<!doctype html><html lang='pt-BR'><meta charset='utf-8'><body style='background:#0b0f14;color:#fff;font-family:sans-serif;padding:32px'><h2>Retorno inválido</h2><p>Inicie novamente a conexão em Configurações → Integrações.</p></body></html>",
			{ status: 400, headers: { "Content-Type": "text/html; charset=utf-8" } },
		);
	}
	const result = await completePicsartOauthFlow({ flowId, code });
	const ok = result.status === "authorized";
	return new Response(
		`<!doctype html><html lang='pt-BR'><meta charset='utf-8'><body style='background:#0b0f14;color:#fff;font-family:sans-serif;padding:32px'><h2>${ok ? "Conta Picsart conectada com sucesso!" : "Falha na autenticação"}</h2><p>${ok ? "Pode fechar esta janela." : result.error || "Tente novamente."}</p><script>if(${ok}&&window.opener){setTimeout(()=>window.close(),900)}</script></body></html>`,
		{ status: 200, headers: { "Content-Type": "text/html; charset=utf-8" } },
	);
}
