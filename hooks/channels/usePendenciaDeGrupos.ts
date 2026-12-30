"use client";

import { useCallback, useSyncExternalStore } from "react";

// Só o sinal de conferência. Uma escrita recusada pode deixar a leitura antiga
// funcionando, inclusive quando o operador acabou de remover a pendência.
const semPersistencia = new Map<string, boolean>();
const pendentesNaAba = new Set<string>();
const semPendenciaNoServidor = () => false;

function ler(chave: string): boolean {
  const local = semPersistencia.get(chave);
  if (local !== undefined) return local;
  try {
    return window.sessionStorage.getItem(chave) === "1";
  } catch {
    return pendentesNaAba.has(chave);
  }
}

function gravar(chave: string, pendente: boolean) {
  if (pendente) pendentesNaAba.add(chave);
  else pendentesNaAba.delete(chave);
  try {
    if (pendente) window.sessionStorage.setItem(chave, "1");
    else window.sessionStorage.removeItem(chave);
    semPersistencia.delete(chave);
  } catch {
    semPersistencia.set(chave, pendente);
  }
  // O evento storage não chega ao documento que fez a escrita.
  window.dispatchEvent(new window.Event(chave));
}

export function usePendenciaDeGrupos(orgId: string | undefined, channelId: string) {
  const chave = `grupos:conferir:${orgId ?? ""}:${channelId}`;
  const assinar = useCallback((avisar: () => void) => {
    function mudou(evento: StorageEvent) {
      if (evento.key !== null && evento.key !== chave) return;
      try {
        if (evento.storageArea && evento.storageArea !== window.sessionStorage) return;
      } catch {
        return;
      }
      // Uma pendência nova no mesmo canal prevalece sobre a remoção que falhou.
      if (evento.newValue === "1") {
        pendentesNaAba.add(chave);
        semPersistencia.delete(chave);
      } else {
        pendentesNaAba.delete(chave);
      }
      avisar();
    }
    window.addEventListener("storage", mudou);
    window.addEventListener(chave, avisar);
    return () => {
      window.removeEventListener("storage", mudou);
      window.removeEventListener(chave, avisar);
    };
  }, [chave]);
  const pendenteRevisao = useSyncExternalStore(assinar, () => ler(chave), semPendenciaNoServidor);

  function iniciarImportacao() {
    // A confirmação pode ter sido aberta antes de outra instância iniciar.
    if (ler(chave)) return false;
    gravar(chave, true);
    return true;
  }

  return { pendenteRevisao, iniciarImportacao, liberarRevisao: () => gravar(chave, false) };
}
