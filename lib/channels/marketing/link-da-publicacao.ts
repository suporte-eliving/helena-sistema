import { normalizeMarketingNetwork } from "./identity";

const INSTAGRAM = new Set(["instagram.com", "www.instagram.com"]);
const FACEBOOK = new Set(["facebook.com", "www.facebook.com", "m.facebook.com", "web.facebook.com"]);
const NUMERO = /^\d+$/;
const POST = /^(?:\d+(?:_\d+)?|pfbid[A-Za-z0-9]+)$/;

export function redeComPermalinkRestrito(plataforma: string): boolean {
  if (typeof plataforma !== "string") return false;
  const rede = normalizeMarketingNetwork(plataforma);
  return rede === "instagram" || rede === "facebook";
}

function instagram(url: URL): string | null {
  if (!INSTAGRAM.has(url.hostname)) return null;
  const caminho = url.pathname;
  const publicacao = /^\/(?:[A-Za-z0-9_.]+\/)?(?:p|reel|reels)\/[A-Za-z0-9_-]+\/?$/;
  const story = /^\/stories\/[A-Za-z0-9_.]+\/\d+\/?$/;
  return publicacao.test(caminho) || story.test(caminho) ? url.origin + caminho : null;
}

function campo(url: URL, nome: string, formato: RegExp): string | null {
  const valores = url.searchParams.getAll(nome);
  const valor = valores[0];
  return valores.length === 1 && valor && formato.test(valor) ? valor : null;
}

function facebook(url: URL): string | null {
  if (!FACEBOOK.has(url.hostname)) return null;
  const caminho = url.pathname;
  const base = url.origin + caminho;
  // Aqui a consulta identifica o objeto. Recriar só os campos essenciais, sem rastreadores.
  if (/^\/(?:permalink|story)\.php$/.test(caminho)) {
    const id = campo(url, "id", NUMERO);
    const post = campo(url, "story_fbid", POST);
    return id && post ? base + "?story_fbid=" + post + "&id=" + id : null;
  }
  if (/^\/(?:photo\.php|photo\/?)$/.test(caminho)) {
    const foto = campo(url, "fbid", NUMERO);
    return foto ? base + "?fbid=" + foto : null;
  }
  if (/^\/(?:video\.php|watch\/?)$/.test(caminho)) {
    const video = campo(url, "v", NUMERO);
    return video ? base + "?v=" + video : null;
  }
  const post = /^\/[A-Za-z0-9._-]+\/posts\/([^/]+)\/?$/.exec(caminho);
  if (post?.[1] && POST.test(post[1])) return base;
  if (/^\/\d+_\d+\/?$/.test(caminho)) return base;
  if (/^\/[A-Za-z0-9._-]+\/photos\/(?:a\.[\d.]+\/)?\d+\/?$/.test(caminho)) return base;
  if (/^\/[A-Za-z0-9._-]+\/videos\/(?:[A-Za-z0-9_-]+\/)?\d+\/?$/.test(caminho)) return base;
  if (/^\/reels?\/\d+\/?$/.test(caminho)) return base;
  if (/^\/stories\/[A-Za-z0-9._-]+\/[A-Za-z0-9_-]+={0,2}\/?$/.test(caminho)) return base;
  return null;
}

/** Link de exibição opcional. Sua presença não confirma e sua ausência não invalida a entrega. */
export function linkDaPublicacao(plataforma: string, valor: unknown): string | null {
  if (typeof plataforma !== "string" || typeof valor !== "string") return null;
  const texto = valor.trim();
  if (!/^https:\/\//i.test(texto)) return null;
  const rede = normalizeMarketingNetwork(plataforma);
  if (rede !== "instagram" && rede !== "facebook") return texto;
  // URL normaliza barras invertidas, pontos e caracteres de controle antes da inspeção.
  // Exigir uma autoridade literal e comparar o caminho original antes de guardar o resultado.
  if (/[\s\\]/u.test(texto)) return null;
  const partes = /^https:\/\/([A-Za-z0-9.-]+)(?::443)?(\/[^?#]*)/i.exec(texto);
  if (!partes) return null;
  try {
    const url = new URL(texto);
    if (url.hostname !== partes[1]?.toLowerCase() || url.pathname !== partes[2]) return null;
    return rede === "instagram" ? instagram(url) : facebook(url);
  } catch {
    return null;
  }
}
