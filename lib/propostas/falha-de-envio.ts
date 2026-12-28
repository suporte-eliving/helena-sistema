/**
 * O handler grava failed tanto para recusas ANTES do adaptador quanto
 * para erros após o disparo (ex.: timeout ou perda da resposta). Só o
 * primeiro conjunto permite reabrir o rascunho sem conferir a entrega.
 * Um identificador externo impede a reabertura mesmo com código de recusa.
 */
const recusasAntesDoCanal = new Set([
  "channel_archived",
  "channel_disabled",
  "missing_phone_number",
  "pre_go_live",
  "pre_go_live_indisponivel",
  "storage_sign_failed",
]);

export function falhaAntesDoCanal(codigo: unknown, idExterno: unknown): boolean {
  return idExterno == null && typeof codigo === "string" && recusasAntesDoCanal.has(codigo);
}
