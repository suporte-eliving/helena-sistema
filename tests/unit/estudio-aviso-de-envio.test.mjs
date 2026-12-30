// @vitest-environment node
import { describe, expect, it } from "vitest";
import { avisoDeEnvioWhatsapp } from "../../estudio/apps/web/src/operations/aviso-de-envio-whatsapp.ts";

const alvo = { platform: "whatsapp", accountId: "destino", status: "published", postId: "msg" };

describe("aviso de conferência do compositor compacto e completo", () => {
	it("preserva as confirmações válidas e os canais sem WhatsApp", () => {
		expect(avisoDeEnvioWhatsapp({ targets: [alvo] }, ["destino"], false)).toBeNull();
		expect(avisoDeEnvioWhatsapp(null, [], false)).toBeNull();
		expect(avisoDeEnvioWhatsapp({ targets: [{ ...alvo, status: "scheduled", postId: null }] }, ["destino"], true)).toBeNull();
	});
	it.each([[], [alvo, alvo], [{ ...alvo, accountId: "outra" }], [{ ...alvo, postId: null }]].map(targets => [targets]))(
		"exige confirmação se o comprovante não identifica o destino de forma única (%j)", targets => {
			expect(avisoDeEnvioWhatsapp({ targets }, ["destino"], false)).toContain("Sem confirmação: 1");
		},
	);
	it("mostra as três pendências sem declarar sucesso do lote", () => {
		const aviso = avisoDeEnvioWhatsapp({ targets: [
			alvo,
			{ ...alvo, accountId: "b", status: "queued", postId: "msg-b" },
			{ ...alvo, accountId: "c", status: "failed" },
		] }, ["destino", "b", "c", "d"], false);
		expect(aviso).toContain("Na fila: 1");
		expect(aviso).toContain("Sem confirmação: 1");
		expect(aviso).toContain("Recusas: 1");
		expect(aviso).not.toMatch(/sucesso|receberam/);
	});
});
