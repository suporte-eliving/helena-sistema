"use client";

import { useIdioma } from "@/lib/i18n/IdiomaProvider";
import { tagDeIdioma } from "@/lib/i18n/datas";
import type { Idioma } from "@/lib/i18n/idiomas";

const formatos = new Map<Idioma, Intl.DateTimeFormat>();

function formatoDe(lingua: Idioma) {
  let formato = formatos.get(lingua);
  if (!formato) {
    formato = new Intl.DateTimeFormat(tagDeIdioma(lingua), {
      timeZone: "UTC",
      day: "2-digit",
      month: "2-digit",
      year: "numeric",
    });
    formatos.set(lingua, formato);
  }
  return formato;
}

/** Data de calendário do banco. Usa UTC na leitura e na apresentação para preservar o dia. */
export function DataCivil({ valor }: { valor: string | null | undefined }) {
  const idioma = useIdioma();
  if (!valor) return <>—</>;
  const data = new Date(`${valor}T00:00:00Z`);
  if (Number.isNaN(data.getTime()) || data.toISOString().slice(0, 10) !== valor) {
    return <>{valor}</>;
  }
  return <time dateTime={valor}>{formatoDe(idioma).format(data)}</time>;
}
