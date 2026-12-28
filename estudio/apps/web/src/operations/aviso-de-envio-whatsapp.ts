import type { PicsartSocialPublishRecord } from "./types";

/** Não deduza entrega pelo HTTP 200 nem pelo total de canais selecionados. */
export function avisoDeEnvioWhatsapp(
	publicacao: Pick<PicsartSocialPublishRecord, "targets"> | null | undefined,
	destinos: string[],
	agendado: boolean,
): string | null {
	if (!destinos.length) return null;
	const resultados = Array.isArray(publicacao?.targets) ? publicacao.targets : [];
	let naFila = 0;
	let incertas = 0;
	let recusadas = 0;
	for (const id of destinos) {
		const encontradas = resultados.filter(
			(t) => t.platform === "whatsapp" && t.accountId === id,
		);
		const alvo = encontradas.length === 1 ? encontradas[0] : undefined;
		if (alvo?.status === "scheduled" && agendado) continue;
		if (alvo?.status === "failed") recusadas++;
		else if (alvo?.status === "queued" && alvo.postId) naFila++;
		else if (alvo?.status !== "published" || !alvo.postId) incertas++;
	}
	if (!naFila && !incertas && !recusadas) return null;
	return [
		"WhatsApp.",
		naFila ? `Na fila: ${naFila}.` : "",
		incertas ? `Sem confirmação: ${incertas}.` : "",
		recusadas ? `Recusas: ${recusadas}.` : "",
		"Confira cada conversa e os demais destinos na Agenda antes de fazer outro envio.",
	].filter(Boolean).join(" ");
}
