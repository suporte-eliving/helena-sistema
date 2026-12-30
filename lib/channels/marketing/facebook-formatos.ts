import type { MarketingMediaReference } from "./contracts";
import type { EffectiveTargetPayload, WorkflowTarget } from "./workflow-model";

type Destino = Pick<WorkflowTarget, "provider" | "platform">;
type Anexo = Pick<MarketingMediaReference, "type">;

// A tela mantém o Feed disponível para a pessoa poder corrigir os anexos.
// O validador também confere as mídias e o texto efetivos de cada destino.
export function aceitaFormatoDePagina(destino: Destino, formato: string, itens: readonly Anexo[]) {
  if (destino.platform !== "facebook") return true;
  if (formato === "feed") return true;
  if (destino.provider !== "zernio" || itens.length !== 1) return false;
  if (formato === "reel") return itens[0]?.type === "video";
  return formato === "story" && (itens[0]?.type === "image" || itens[0]?.type === "video");
}

export function impedimentoDaPagina(
  destino: Destino,
  dados: EffectiveTargetPayload,
  t: (valor: string) => string = (valor) => valor,
): string | null {
  if (destino.platform !== "facebook") return null;
  const { mediaItems: itens, contentType, content, firstComment, altText, linkUrl } = dados;
  const formato = contentType ?? "feed";

  if (destino.provider === "maton") {
    if (formato !== "feed" || itens.length > 1 ||
      itens.some((item) => item.type !== "image" && item.type !== "video")) {
      return t("Esta conexão da Página do Facebook aceita apenas o Feed com texto, link, uma foto ou um vídeo. Para várias fotos ou Stories, escolha outra conexão compatível.");
    }
    return null;
  }
  if (formato === "story") {
    if (!aceitaFormatoDePagina(destino, formato, itens) || content.trim() || firstComment || altText || linkUrl) {
      return t("Use uma foto ou um vídeo no Story do Facebook, sem legenda, link, primeiro comentário ou descrição de destino.");
    }
  } else if (formato === "reel") {
    if (!aceitaFormatoDePagina(destino, formato, itens)) {
      return t("Um Reel do Facebook exige um único vídeo. Para publicar fotos, escolha Feed ou Story.");
    }
  } else if (formato === "feed") {
    // A API só utiliza o primeiro vídeo se receber mais de um.
    if (!itens.every((item) => item.type === "image") &&
      !(itens.length === 1 && itens[0]?.type === "video")) {
      return t("No Feed do Facebook, use fotos em conjunto ou um único vídeo. Não misture fotos e vídeos.");
    }
    if (itens.length > (dados.capability?.maxMediaItems ?? 10)) {
      return t("A seleção de fotos excede o limite da Página do Facebook.");
    }
  } else {
    return t("Escolha Feed, Story ou Reel para a Página do Facebook.");
  }
  return null;
}
