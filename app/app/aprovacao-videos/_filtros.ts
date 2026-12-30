export type TipoMidia = "all" | "videos" | "images";
export type StatusTab =
  | "pending_approval"
  | "scheduled_approved"
  | "draft"
  | "cancelled"
  | "other"
  | "published"
  | "rejected"
  | "failed"
  | "all";

interface Filtros {
  tipo: TipoMidia;
  aba: StatusTab;
  marca: string;
  foto: string | null;
}

const midias = { all: "tudo", videos: "videos", images: "imagens" } as const;
const abas: Record<StatusTab, string> = {
  pending_approval: "aguardando",
  scheduled_approved: "agendados",
  draft: "rascunhos",
  cancelled: "canceladas",
  other: "outros",
  published: "publicados",
  rejected: "ajustes",
  failed: "erros",
  all: "todos",
};
const uuid = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i;

function chave<T extends string>(nomes: Record<T, string>, valor: string | null) {
  return (Object.keys(nomes) as T[]).find((k) => nomes[k] === valor);
}

// Estes parâmetros escolhem uma vista dentro dos dados já autorizados. Nenhum
// deles participa da escolha da empresa ou da autorização das requisições.
export function lerFiltros(params: Pick<URLSearchParams, "get">, podeVerImagens: boolean, orgId: string): Filtros {
  const padrao: Filtros = {
    tipo: podeVerImagens ? "all" : "videos", aba: "pending_approval", marca: "all", foto: null,
  };
  const anterior = params.get("empresa_fila");
  if (anterior && anterior !== orgId) return padrao;
  const midia = chave(midias, params.get("midia"));
  const tipo = podeVerImagens && midia ? midia : padrao.tipo;
  const aba = chave(abas, params.get("fila")) ?? padrao.aba;
  if (tipo === "videos" && (aba === "draft" || aba === "cancelled")) return { ...padrao, tipo };
  const marca = params.get("marca_fila");
  const foto = params.get("foto_fila");
  return {
    tipo, aba,
    marca: tipo === "images" && anterior === orgId && marca && (marca === "none" || uuid.test(marca)) ? marca : "all",
    foto: tipo !== "videos" && anterior === orgId && foto && uuid.test(foto) ? foto : null,
  };
}

export function lembrarFiltros(orgId: string, { tipo, aba, marca, foto }: Filtros) {
  // Substituir a entrada atual permite voltar do editor sem percorrer cada
  // clique da fila. Busca, nomes, legendas e seleção em lote ficam fora da URL.
  const url = new URL(window.location.href);
  if (!/^\/app\/aprovacao-videos\/?$/.test(url.pathname)) return;
  const query = url.searchParams;
  for (const nome of ["midia", "fila", "marca_fila", "foto_fila", "empresa_fila"]) query.delete(nome);
  if (tipo !== "all") query.set("midia", midias[tipo]);
  if (aba !== "pending_approval") query.set("fila", abas[aba]);
  if (uuid.test(orgId)) {
    if (tipo === "images" && (marca === "none" || uuid.test(marca))) query.set("marca_fila", marca);
    if (tipo !== "videos" && foto && uuid.test(foto)) query.set("foto_fila", foto);
    if (query.has("marca_fila") || query.has("foto_fila")) query.set("empresa_fila", orgId);
  }
  if (url.href !== window.location.href) {
    window.history.replaceState(null, "", url.pathname + url.search + url.hash);
  }
}
