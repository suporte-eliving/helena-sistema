import {
  isValidIanaTimeZone,
  localDateTimeToUtcIso,
  utcIsoToLocalDateTime,
} from "@/lib/channels/marketing/contracts";

// Só para agendamento e reagendamento. Um horário vazio nunca significa
// publicar agora, nem autorização para recuperar a data de um rascunho.
export function horarioEditorial(
  local: string | undefined,
  fuso: string,
): { ok: true; utc: string; local: string } | { ok: false; error: string } {
  if (!isValidIanaTimeZone(fuso)) {
    return { ok: false, error: "Informe um fuso horário IANA válido (ex.: America/Sao_Paulo)." };
  }
  const valor = local?.trim();
  if (!valor) return { ok: false, error: "Informe o novo horário." };
  const invalido = { ok: false, error: "Escolha um horário no futuro." } as const;
  try {
    const utc = localDateTimeToUtcIso(valor, fuso);
    // A conversão com Date.UTC pode normalizar dias ou horários inexistentes.
    // Os segundos permanecem os mesmos nos fusos IANA para datas futuras.
    const volta = utcIsoToLocalDateTime(utc, fuso) + (valor.length === 19 ? utc.slice(16, 19) : "");
    if (volta !== valor || Date.parse(utc) <= Date.now()) return invalido;
    return { ok: true, utc, local: valor };
  } catch {
    return invalido;
  }
}
