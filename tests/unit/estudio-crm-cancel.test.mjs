// @vitest-environment node
// O executor importa a persistência do Estúdio, que depende de node:sqlite.
import { afterEach, describe, expect, it, vi } from "vitest";
import { resolveCrmInternalBaseUrl } from "../../estudio/apps/web/src/operations/crm-internal.mjs";
import { notifyCrmCancelEditorAgent } from "../../estudio/apps/web/src/operations/local-agent-runner.mjs";

afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });

describe("Estúdio: parada do agente no CRM", () => {
	it("usa origem interna entre containers e não loopback", () => {
		expect(resolveCrmInternalBaseUrl({ CRM_INTERNAL_URL: "http://painel-helena:3000/", NEXT_PUBLIC_APP_URL: "https://public.example" })).toBe("http://painel-helena:3000");
		expect(() => resolveCrmInternalBaseUrl({ ESTUDIO_REQUIRE_PROXY_SIG: "1" })).toThrow("CRM_INTERNAL_URL");
		expect(resolveCrmInternalBaseUrl({})).toBe("http://127.0.0.1:3000");
	});
	it.each(["file:///tmp/test", "https://user:secret@example.com", "https://example.com/?token=x"])("recusa destino inválido %s", (url) => {
		expect(() => resolveCrmInternalBaseUrl({ CRM_INTERNAL_URL: url })).toThrow();
	});
	it("envia cancelamento assinado para o CRM certo", async () => {
		vi.stubEnv("CRM_INTERNAL_URL", "http://painel-helena:3000");
		vi.stubEnv("ESTUDIO_PROXY_SECRET", "synthetic-test-secret-32-characters");
		const fetchMock = vi.fn(async () => Response.json({ data: { cancelled: true } }));
		vi.stubGlobal("fetch", fetchMock);
		expect(await notifyCrmCancelEditorAgent("685b4119-eb44-4f2c-b901-41845cd845cf", "task-test")).toEqual({ ok: true });
		const [url, init] = fetchMock.mock.calls[0];
		expect(url).toBe("http://painel-helena:3000/api/v1/estudio/ai");
		expect(init.headers["x-estudio-mcp-sig"]).toMatch(/^[a-f0-9]{64}$/);
		expect(JSON.parse(init.body)).toEqual({ action: "cancel_editor_agent", taskId: "task-test" });
	});
	it("não chama sucesso quando o CRM recusa a parada", async () => {
		vi.stubEnv("CRM_INTERNAL_URL", "http://painel-helena:3000");
		vi.stubGlobal("fetch", vi.fn(async () => new Response(null, { status: 503 })));
		vi.spyOn(process.stderr, "write").mockReturnValue(true);
		expect(await notifyCrmCancelEditorAgent("test-org", "task-failure")).toMatchObject({ ok: false });
	});
});
