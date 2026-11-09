// One intake limit for both execution routes. Never silently shorten a brief.
export const MAX_EDIT_BRIEF_CHARS = 100_000;
export const MAX_EDIT_DIRECTION_CHARS = 60_000;

export function assertEditBrief(brief) {
	if (typeof brief !== "string" || brief.trim().length < 5) {
		throw new Error("Descreva a edição em pelo menos 5 caracteres.");
	}
	if (brief.length > MAX_EDIT_BRIEF_CHARS) {
		throw new Error(`O pedido excede ${MAX_EDIT_BRIEF_CHARS.toLocaleString("pt-BR")} caracteres. Reduza o texto antes de enviar; nada foi truncado.`);
	}
	return brief;
}

/** @param {string} brief @param {{characters: number, bytes: number, sha256: string} | undefined} receipt */
export async function verifyEditBriefReceipt(brief, receipt) {
	assertEditBrief(brief);
	if (!receipt) return; // Backward-compatible with saved requests predating receipts.
	const bytes = new TextEncoder().encode(brief);
	const digest = await globalThis.crypto.subtle.digest("SHA-256", bytes);
	const actual = Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
	if (brief.length !== receipt.characters || bytes.length !== receipt.bytes || actual !== receipt.sha256) {
		throw new Error("O pedido recebido difere do texto salvo. A edição foi interrompida antes de iniciar a IA; confira a integridade do pedido.");
	}
}

export function nativeSequenceGuidance(clips) {
	if (clips.length < 2) return "";
	return "\n\n[SEQUÊNCIA IMPORTADA — CONTEXTO DO ESTÚDIO]\n" +
		clips.map((clip) => `- ${clip.index}. ${JSON.stringify(clip.name)}: ${clip.startTime}s a ${clip.endTime}s; elementId=${clip.elementId}; trackId=${clip.trackId}; mediaId=${clip.mediaId}`).join("\n") +
		"\nPreserve todas as tomadas, sua ordem, fala e duração por padrão. Corte, reordene ou altere o formato somente quando o pedido da pessoa autorizar. Não imponha trechos de 3–7 segundos nem uma duração genérica. Efeitos e transições não autorizam perder quadros ou palavras. Inspecione as cenas, reutilize a transcrição disponível e verifique a timeline antes de concluir. A direção explícita da pessoa prevalece sobre sugestões de estilo.\n";
}
