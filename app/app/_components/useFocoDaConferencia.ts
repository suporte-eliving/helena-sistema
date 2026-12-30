"use client";

import { useEffect, useRef } from "react";

/**
 * Uma escrita incerta desativa o botão e o navegador pode devolver o foco
 * ao documento. Foca o aviso, sem acionar a conferência por engano. Quando
 * o aviso sai, volta ao comando. Quem já mudou de campo mantém seu foco.
 */
export function useFocoDaConferencia(conferir: boolean) {
  const envio = useRef<HTMLButtonElement>(null);
  const aviso = useRef<HTMLDivElement>(null);
  const anterior = useRef(conferir);

  useEffect(() => {
    if (anterior.current === conferir) return;
    anterior.current = conferir;
    const ativo = document.activeElement;
    if (ativo !== document.body && ativo !== envio.current) return;

    const destino = conferir ? aviso.current : envio.current;
    if (!destino || destino.matches(":disabled")) return;
    destino.focus({ preventScroll: true });
    destino.scrollIntoView?.({ block: "center", inline: "nearest" });
  }, [conferir]);

  return { aviso, envio };
}
