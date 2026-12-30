import { isValidIanaTimeZone } from "@/lib/channels/marketing/contracts";
import { tagDeIdioma } from "@/lib/i18n/datas";
import { IDIOMA_PADRAO } from "@/lib/i18n/idiomas";

export function formatMarketingDateTime(
  utcIso: string | null | undefined,
  localeTag = tagDeIdioma(IDIOMA_PADRAO),
  timeZone = "America/Sao_Paulo",
): string {
  if (!utcIso) return "—";
  const parsed = new Date(utcIso);
  if (Number.isNaN(parsed.getTime())) return "—";
  const safeTz = isValidIanaTimeZone(timeZone) ? timeZone : "America/Sao_Paulo";
  return new Intl.DateTimeFormat(localeTag, {
    timeZone: safeTz,
    day: "2-digit",
    month: "2-digit",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  }).format(parsed);
}

export function formatMarketingDateOnly(
  utcIsoOrDate: string | null | undefined,
  localeTag = tagDeIdioma(IDIOMA_PADRAO),
  timeZone = "America/Sao_Paulo",
): string {
  if (!utcIsoOrDate) return "—";
  const normalized =
    /^\d{4}-\d{2}-\d{2}$/.test(utcIsoOrDate) ? `${utcIsoOrDate}T12:00:00Z` : utcIsoOrDate;
  const parsed = new Date(normalized);
  if (Number.isNaN(parsed.getTime())) return "—";
  const safeTz = isValidIanaTimeZone(timeZone) ? timeZone : "America/Sao_Paulo";
  return new Intl.DateTimeFormat(localeTag, {
    timeZone: safeTz,
    day: "2-digit",
    month: "2-digit",
    year: "numeric",
  }).format(parsed);
}
