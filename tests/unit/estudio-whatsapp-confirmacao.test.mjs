// @vitest-environment node
import { fileURLToPath } from "node:url";
import { describe, expect, it, vi } from "vitest";
import { pollPendingSocialPublications, refreshPicsartSocialPostStatus } from "../../estudio/apps/web/src/operations/picsart-social.mjs";

const enviado = { conversation_id: "a", message_id: "msg-a", ok: true };
const falha = { ...enviado, ok: false, status: "failed" };
const naFila = { ...enviado, ok: false, status: "queued" };

async function processar(data, destinos = ["a"]) {
	const publicacao = {
		id: "agendamento", assetId: "arte", scheduledFor: "2026-11-01T12:00:00Z",
		status: "scheduled", caption: "Comunicado", timezone: "America/Sao_Paulo",
		targets: destinos.map(accountId => ({
			platform: "whatsapp", provider: "whatsapp", accountId, status: "scheduled",
		})),
	};
	const state = {
		// Só a existência do caminho é conferida. Nenhum byte é enviado.
		assets: [{ id: "arte", mimeType: "image/png", file: fileURLToPath(import.meta.url) }],
		socialPublications: [publicacao],
	};
	const fetchImpl = vi.fn(async () => {
		if (data === null) throw new Error("Tempo esgotado");
		return Response.json({ data });
	});
	const deps = {
		orgId: "11111111-2222-4333-8444-555555555555",
		readWorkspaceImpl: () => state,
		changeWorkspaceImpl: fn => { fn(state); return state; },
		now: () => Date.parse("2026-11-02T12:00:00Z"),
		env: {
			CRM_INTERNAL_URL: "http://127.0.0.1:3999",
			ESTUDIO_PROXY_SECRET: "somente-para-este-teste-sem-acesso-externo",
		},
		fetchImpl,
	};
	await pollPendingSocialPublications(deps);
	await pollPendingSocialPublications(deps);
	expect(fetchImpl).toHaveBeenCalledTimes(1);
	return publicacao;
}

describe("destinos WhatsApp na agenda do Estúdio", () => {
	it.each([
		["legado", { results: [enviado] }, "published", "published"],
		["lida", { results: [{ ...enviado, status: "read" }] }, "published", "published"],
		["na fila", { results: [naFila] }, "queued", "publishing"],
		["fila no contrato anterior", { results: [{ ...naFila, ok: true }] }, "queued", "publishing"],
		["recusa antes do canal", { results: [{ ...falha, confirmation_required: false }] }, "failed", "failed"],
		["retorno inconclusivo", { results: [{ ...falha, confirmation_required: true }] }, "pending", "publishing"],
		["falha ambígua legada", { results: [{ ...falha, ok: true }] }, "pending", "publishing"],
		["perda da resposta", null, "pending", "publishing"],
		["somente agregado", { sent_count: 1 }, "pending", "publishing"],
		["sem identificador", { results: [{ ...enviado, message_id: null }] }, "pending", "publishing"],
		["destino incorreto", { results: [{ ...enviado, conversation_id: "b" }] }, "pending", "publishing"],
		["ambíguo", { results: [enviado, falha] }, "pending", "publishing"],
		["estado desconhecido", { results: [{ ...enviado, status: "iniciado" }] }, "pending", "publishing"],
	])("%s não dispara de novo no segundo ciclo", async (_, data, status, geral) => {
		const registro = await processar(data);
		expect(registro.targets[0].status).toBe(status);
		expect(registro.status).toBe(geral);
		if (status === "pending") expect(registro.targets[0].error).toMatch(/confira/i);
	});
	it("não declara todo o lote publicado se uma conversa ficou pendente", async () => {
		const registro = await processar({ results: [enviado] }, ["a", "b"]);
		expect(registro.targets.map(t => t.status)).toEqual(["published", "pending"]);
		expect(registro.status).toBe("publishing");
	});

	it.each([
		[{ ...enviado, status: "sent" }, "published"],
		[naFila, "queued"],
		[{ ...falha, confirmation_required: true }, "pending"],
		[{ ...falha, confirmation_required: false }, "failed"],
	])("uma consulta antiga da rede social não reagenda o WhatsApp %s", async (recibo, esperado) => {
		const id = "lote-" + esperado;
		let state = {
			assets: [{ id: "arte", file: fileURLToPath(import.meta.url), mimeType: "image/png" }],
			socialPublications: [{
				id, assetId: "arte", scheduledFor: "2026-11-01T12:00:00Z",
				status: "scheduled", caption: "Comunicado", timezone: "America/Sao_Paulo",
				targets: [
					{ provider: "crm_social", platform: "instagram", accountId: "ig", postId: "antigo", status: "published" },
					{ provider: "whatsapp", platform: "whatsapp", accountId: "a", status: "scheduled" },
				],
			}],
		};
		const retorno = Promise.withResolvers();
		const disparar = vi.fn(() => Response.json({ data: { results: [recibo] } }));
		const deps = {
			orgId: "11111111-2222-4333-8444-555555555555",
			readWorkspaceImpl: () => structuredClone(state),
			changeWorkspaceImpl: fn => { const atual = structuredClone(state); fn(atual); state = atual; },
			now: () => Date.parse("2026-11-02T12:00:00Z"),
			env: {
				CRM_INTERNAL_URL: "http://127.0.0.1:3999",
				ESTUDIO_PROXY_SECRET: "somente-para-este-teste-sem-acesso-externo",
			},
			fetchImpl: async url => new URL(url).pathname.endsWith("/social") ? retorno.promise : disparar(),
		};
		const consulta = refreshPicsartSocialPostStatus({ publicationId: id }, deps);
		await pollPendingSocialPublications(deps);
		expect(disparar).toHaveBeenCalledTimes(1);
		expect(state.socialPublications[0].targets[1].status).toBe(esperado);
		retorno.resolve(Response.json({ data: { status: "published", postId: "novo" } }));
		const { publication } = await consulta;
		await pollPendingSocialPublications(deps);
		expect(disparar).toHaveBeenCalledTimes(1);
		expect(publication.targets[0].postId).toBe("novo");
		expect(publication.targets[1]).toMatchObject({ status: esperado, postId: "msg-a" });
		expect(state.socialPublications[0].targets).toEqual(publication.targets);
	});
});
