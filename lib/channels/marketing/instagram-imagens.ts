import { isSafePublicHttpsMediaUrl } from "./contracts";
import type { PublishMediaInput } from "./publisher";
import type { EffectiveTargetPayload, WorkflowTarget } from "./workflow-model";

const limiteBytes = 8_000_000;

// Restrição de formato do canal. Quando a seleção não cabe no formato,
// é preciso rever os anexos ou o formato da postagem, não o horário.
const formatoDeFotosInstagram = {
  aceita(formato: string, quantidade: number) {
    return formato === "feed" || (formato === "story" && quantidade === 1);
  },
  impedimento: impedimentoDoFormatoInstagram,
  impedimentoDeLinks(destino: EffectiveTargetPayload, t: (texto: string) => string) {
    // Só links diretos já têm os dados declarados pelo usuário. A biblioteca
    // privada continua dependendo da medição no servidor antes da reserva.
    const links = destino.mediaItems.filter((ref) => ref.type === "image" && ref.url);
    if (!links.length) return null;
    return impedimentoDosArquivosInstagram(
      { ...destino, mediaItems: links },
      links.map((ref) => ({
        type: ref.type, url: ref.url!.trim(), mimeType: ref.mime_type, width: ref.width, height: ref.height,
      })),
      t,
    );
  },
} as const;

/** A prévia e o agendamento consultam a mesma regra, inclusive sem tipo de conta. */
export function formatoDeFotosDoDestino(destino: Pick<WorkflowTarget, "provider" | "platform">) {
  return destino.provider === "zernio" && destino.platform === "instagram"
    ? formatoDeFotosInstagram
    : null;
}

function mimeDaImagem(valor?: string | null) {
  return valor?.split(";")[0]?.trim().toLowerCase();
}

export function somenteVideosInstagram({ mediaItems }: EffectiveTargetPayload) {
  return mediaItems.length > 0 && mediaItems.every((item) => item.type === "video");
}

/** O feed aceita uma sequência de vídeos. Cada Story ou Reel é uma entrega individual. */
export function impedimentoDeVideosInstagram(
  destino: EffectiveTargetPayload,
  t: (texto: string) => string = (texto) => texto,
) {
  if (!somenteVideosInstagram(destino) || destino.mediaItems.length === 1) return null;
  if (destino.contentType === "reel") return t("Selecione um único vídeo para o Reel do Instagram.");
  if (destino.contentType === "story") return t("Selecione um único vídeo para o Story do Instagram.");
  return null;
}

/**
 * Fotos e carrosséis com foto. O resolvedor verifica empresa, bucket e endereços externos.
 * A fila antiga não repassa todas as medidas do arquivo. Não inferir pelo nome.
 * Contrato de escrita v1 em https://docs.zernio.com/posts/create-post
 */
export function impedimentoDoFormatoInstagram(
  destino: EffectiveTargetPayload,
  t: (texto: string) => string = (texto) => texto,
): string | null {
  const { mediaItems, contentType, firstComment, content } = destino;
  const story = contentType === "story";
  const misto = mediaItems.some((ref) => ref.type === "video") && mediaItems.some((ref) => ref.type === "image");
  if (misto && contentType && contentType !== "feed") {
    return t("Use o Feed para publicar fotos e vídeos juntos no Instagram.");
  }
  if (contentType && !story && contentType !== "feed") {
    return t("Para publicar uma foto no Instagram, escolha Feed ou Story. Um Reel exige vídeo.");
  }
  if (!mediaItems.length) {
    return t("As fotos disponíveis não correspondem à versão aprovada. Revise a seleção.");
  }
  if (story && (mediaItems.length !== 1 || content.trim() || firstComment || destino.altText)) {
    return t("Use uma única foto no Story, sem legenda, primeiro comentário ou descrição de destino.");
  }
  if (destino.capability && mediaItems.length > destino.capability.maxMediaItems) {
    return t("O carrossel excede o limite de mídias configurado para o Instagram.");
  }
  if (content.length > 2200 || (firstComment?.length ?? 0) > 2200) {
    return t("Use até 2.200 caracteres na legenda e no primeiro comentário do Instagram.");
  }

  for (const ref of mediaItems) {
    if (misto && ref.type === "video") continue;
    const origens = [ref.asset_id, ref.storage_path, ref.estudio_export_ref, ref.url].filter(Boolean);
    if (ref.type !== "image" || origens.length !== 1 || ref.drive_version) {
      return t("A origem da foto diverge da versão aprovada. Selecione novamente a imagem e revise o post.");
    }
  }
  return null;
}

// Antes da reserva, um ativo privado tem caminho verificado e ainda não tem URL
// assinada. Na entrega, a mesma conferência é feita sobre o endereço definitivo.
export type DadosDaFoto = Omit<PublishMediaInput, "url"> & ({ url: string } | { storagePath: string });

function descricao(destino: EffectiveTargetPayload, arquivo: DadosDaFoto, i: number) {
  const alt = destino.mediaItems.length === 1 ? destino.altText : null;
  return alt ?? destino.mediaItems[i]?.alt_text ?? arquivo.altText ?? destino.altText;
}

export function impedimentoDosArquivosInstagram(
  destino: EffectiveTargetPayload, arquivos: (DadosDaFoto | null)[],
  t: (texto: string) => string = (texto) => texto,
): string | null {
  const { mediaItems } = destino;
  const story = destino.contentType === "story";
  if (arquivos.length !== mediaItems.length) {
    return t("As fotos disponíveis não correspondem à versão aprovada. Revise a seleção.");
  }
  for (const [i, arquivo] of arquivos.entries()) {
    const ref = mediaItems[i]!;
    // Na reserva só há metadados das fotos. Na entrega, o resolvedor já
    // trouxe também os vídeos, na mesma ordem da versão aprovada.
    if (ref.type === "video" && arquivo === null) continue;
    if (!arquivo || arquivo.type !== ref.type ||
        (ref.url && (!("url" in arquivo) || ref.url.trim() !== arquivo.url)) ||
        (ref.asset_id && arquivo.assetId !== ref.asset_id)) {
      return t("A origem da foto diverge da versão aprovada. Selecione novamente a imagem e revise o post.");
    }
    if ("url" in arquivo && !urlDeMidiaParaEntrega(arquivo.url)) {
      return t("O Instagram precisa de um endereço HTTPS público e direto para cada foto.");
    }
    if (ref.type === "video") {
      if ((arquivo.coverUrl != null && !urlDeMidiaParaEntrega(arquivo.coverUrl)) ||
          (ref.cover_url && arquivo.coverUrl !== ref.cover_url.trim()) ||
          (ref.cover_storage_path && !arquivo.coverUrl)) {
        return t("A capa do vídeo não corresponde à versão aprovada para o Instagram.");
      }
      continue;
    }
    const mime = mimeDaImagem(arquivo.mimeType);
    const caminho = "url" in arquivo ? new URL(arquivo.url).pathname : arquivo.storagePath;
    if ((mime !== "image/jpeg" && mime !== "image/png") ||
        (ref.mime_type && mimeDaImagem(ref.mime_type) !== mime) ||
        /\.(gif|webp|avif|heic|mp4|mov|webm|pdf|html?)$/i.test(caminho) ||
        (/\.png$/i.test(caminho) && mime !== "image/png") ||
        (/\.jpe?g$/i.test(caminho) && mime !== "image/jpeg")) {
      return t("Confirme o formato da foto. Exporte em JPEG ou PNG e envie a nova versão para aprovação.");
    }
    if (arquivo.sizeBytes != null &&
        (!Number.isSafeInteger(arquivo.sizeBytes) || arquivo.sizeBytes <= 0 || arquivo.sizeBytes > limiteBytes)) {
      return t("Use uma foto de até 8 MB e revise o arquivo antes de publicar.");
    }
    if ((ref.width && arquivo.width != null && ref.width !== arquivo.width) ||
        (ref.height && arquivo.height != null && ref.height !== arquivo.height)) {
      return t("As dimensões da foto mudaram depois da revisão. Aprove a nova versão.");
    }
    const largura = arquivo.width ?? ref.width;
    const altura = arquivo.height ?? ref.height;
    if (story && (largura == null || altura == null)) return t("Use uma foto vertical de proporção 9:16 no Story.");
    if (largura != null || altura != null) {
      if (!largura || !altura || !Number.isSafeInteger(largura) || !Number.isSafeInteger(altura) ||
          largura < 1 || altura < 1) return t("Confira a largura e a altura da foto antes de publicar.");
      if (story && largura * 16 !== altura * 9) return t("Use uma foto vertical de proporção 9:16 no Story.");
      // Faixa do provedor para feed e carrossel. Não há recorte local após aprovação.
      if (!story && (largura / altura < 9 / 16 || largura / altura > 1.91)) {
        return t("O feed do Instagram pelo Zernio aceita fotos entre 9:16 e 1,91:1.");
      }
    }
    const altText = descricao(destino, arquivo, i);
    if (!story && altText && altText.length > 1000) return t("Use até 1.000 caracteres na descrição de cada foto.");
  }
  return null;
}

export function urlDeMidiaParaEntrega(url: unknown): url is string {
  return typeof url === "string" && /^https:\/\/[^/?#]/i.test(url) &&
    !/[\s\\]/.test(url) && isSafePublicHttpsMediaUrl(url);
}

// Na reserva, os arquivos de vídeo podem estar pendentes e a foto privada
// pode ter apenas o caminho. No envio, todas as posições precisam de URL.
export function impedimentoDaEntregaInstagram(
  destino: EffectiveTargetPayload, arquivos: PublishMediaInput[],
): string | null {
  if (!Array.isArray(arquivos) || !arquivos.length) {
    return "As mídias disponíveis não correspondem à versão aprovada para o Instagram.";
  }
  for (const arquivo of arquivos) {
    if (!arquivo?.url) return "O Instagram precisa de um endereço HTTPS público para cada mídia.";
  }
  return impedimentoDeVideosInstagram(destino) ?? impedimentoDosArquivosInstagram(destino, arquivos);
}

export function formatarImagensInstagram(
  destino: EffectiveTargetPayload,
  arquivos: PublishMediaInput[],
) {
  const impedimento = impedimentoDoFormatoInstagram(destino);
  if (impedimento) return impedimento;
  const problema = impedimentoDaEntregaInstagram(destino, arquivos);
  if (problema) return problema;
  const { content, firstComment } = destino;
  const story = destino.contentType === "story";
  const mediaItems = arquivos.map((arquivo, i) => {
    const altText = descricao(destino, arquivo, i);
    if (arquivo.type === "video") {
      return {
        type: "video" as const, url: arquivo.url,
        ...(altText ? { altText } : {}), ...(arquivo.coverUrl ? { coverUrl: arquivo.coverUrl } : {}),
      };
    }
    return { type: "image" as const, url: arquivo.url, ...(!story && altText ? { altText } : {}) };
  });

  // Sem contentType para feed ou carrossel. A v1 deduz o formato pela lista ordenada.
  return {
    content: story ? "" : content,
    mediaItems,
    platformSpecificData: story ? { contentType: "story" } : {
      ...(firstComment ? { firstComment } : {}),
      ...(destino.coverTimestampMs != null && mediaItems.some((item) => item.type === "video")
        ? { thumbOffset: destino.coverTimestampMs } : {}),
    },
  };
}
