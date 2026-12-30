import { useInfiniteQuery, useQueryClient } from "@tanstack/react-query";
import { useMemo } from "react";
import type { FilaImagens, ImagemEditorial } from "./_imagens";

export class AcessoDaFilaAlterado extends Error {}

type LerFila = (orgId: string, url: string, init?: RequestInit) => Promise<FilaImagens>;

export function useFilaDeImagens(userId: string, orgId: string, habilitada: boolean, ler: LerFila) {
  const cache = useQueryClient();
  const queryKey = ["marketing-approval-images", userId, orgId];
  const consulta = useInfiniteQuery({
    queryKey,
    enabled: habilitada,
    retry: false,
    staleTime: 15_000,
    refetchInterval: 60_000,
    initialPageParam: 0,
    getNextPageParam: (pagina: FilaImagens) => pagina.pagination?.nextOffset ?? undefined,
    queryFn: async ({ signal, pageParam }) => {
      const caminho = "/api/v1/marketing/fila-imagens" + (pageParam ? "?offset=" + pageParam : "");
      const fila = await ler(orgId, caminho, { signal });
      if (fila?.orgId !== orgId) throw new AcessoDaFilaAlterado();
      const p = fila.pagination;
      if (!Array.isArray(fila.items) || fila.items.some((f) => !f?.id || !Array.isArray(f.images)) ||
          typeof fila.truncated !== "boolean" || (!p && (pageParam > 0 || fila.truncated))) {
        throw new Error("Fila indisponível");
      }
      if (p && (p.offset !== pageParam || !Number.isSafeInteger(p.total) ||
          p.total < pageParam + fila.items.length || (p.nextOffset !== null) !== fila.truncated ||
          (p.nextOffset !== null && (!Number.isSafeInteger(p.nextOffset) ||
            p.nextOffset < pageParam + fila.items.length || p.nextOffset <= pageParam || p.nextOffset >= p.total)))) {
        throw new Error("Posição de leitura das imagens inválida.");
      }
      return fila;
    },
  });
  // Uma falha transitória na continuação mantém a foto em revisão. Perda de
  // acesso, divergência da empresa ou falha na revalidação ocultam o acervo.
  const falhou = consulta.isError &&
    (!consulta.isFetchNextPageError || consulta.error instanceof AcessoDaFilaAlterado);
  const { acervo, mudou } = useMemo(() => {
    const vistos = new Map<string, ImagemEditorial>();
    const paginas = consulta.data?.pages;
    let mudou = false;
    if (habilitada && !falhou && paginas?.every((p) => p.orgId === orgId)) {
      for (const pagina of paginas) {
        if (pagina.pagination?.total !== paginas[0]?.pagination?.total) mudou = true;
        for (const item of pagina.items) {
          if (vistos.has(item.id)) mudou = true;
          else vistos.set(item.id, item);
        }
      }
    }
    return { acervo: [...vistos.values()], mudou };
  }, [consulta.data, falhou, habilitada, orgId]);

  function continuar() {
    if (!habilitada || consulta.isFetching) return;
    if (mudou || falhou) void cache.resetQueries({ queryKey, exact: true });
    else if (consulta.hasNextPage) void consulta.fetchNextPage({ cancelRefetch: false });
  }

  return {
    consulta, acervo, falhou, continuar, mudou,
    incompleta: !falhou && (mudou || consulta.hasNextPage),
  };
}
