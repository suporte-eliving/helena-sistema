import { createSignedMediaUploadAction, registerMediaAssetAction } from "@/app/app/marketing/actions";
import { isSafePublicHttpsMediaUrl, type MarketingMediaReference } from "@/lib/channels/marketing/contracts";
import type { lerCarrossel } from "./carrossel-local";

export type CarrosselLido = Awaited<ReturnType<typeof lerCarrossel>>;
type Contexto = { orgIdDaAba: string; usuarioIdDaAba: string; brandId: string | null };
type FotoRegistrada = { referencia: MarketingMediaReference; id: string; previa: string | null };

const bucketPrivado = "whatsapp-media";
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function exigir(condicao: unknown): asserts condicao {
  if (!condicao) throw new Error("CARROSSEL_ENVIO");
}

// O servidor assina e depois confere permissões, empresa, marca, arquivo e hash.
// Só o PUT recebe a URL temporária. Nenhuma URL entra no conteúdo do rascunho.
export async function enviarCarrossel(
  dados: CarrosselLido,
  contexto: Contexto,
  sinal: AbortSignal,
): Promise<FotoRegistrada[]> {
  const { titulo, legenda, fotos, dimensoes } = dados;
  const { orgIdDaAba, usuarioIdDaAba, brandId } = contexto;
  exigir(uuid.test(orgIdDaAba) && uuid.test(usuarioIdDaAba) && (brandId === null || uuid.test(brandId)));
  const escopo = { orgIdDaAba, brandId, carrosselLocal: { usuarioIdDaAba } };
  exigir(titulo.trim() && titulo.length <= 180 && legenda.trim() && legenda.length <= 2200);
  exigir(fotos.length === 4 && dimensoes.length === 4 && new Set(fotos).size === 4);
  const primeira = dimensoes[0];
  exigir(primeira);
  for (const [i, foto] of fotos.entries()) {
    const medidas = dimensoes[i];
    exigir(medidas);
    const { width, height } = medidas;
    exigir(foto.type === "image/jpeg" && foto.size > 0 && foto.size <= 8_000_000);
    exigir(foto.name.length <= 200 && foto.name.startsWith("0" + (i + 1) + "-") && /\.jpg$/i.test(foto.name));
    exigir(Number.isSafeInteger(width) && Number.isSafeInteger(height) && width > 0 && height > 0);
    exigir(width <= 32_768 && height <= 32_768 && width * height <= 24_000_000 &&
      width / height >= 9 / 16 && width / height <= 1.91 &&
      width * primeira.height === height * primeira.width);
  }

  const prontos: FotoRegistrada[] = [];
  const caminhos = new Set<string>();
  const prefixo = orgIdDaAba + "/marketing/";
  for (const [i, foto] of fotos.entries()) {
    sinal.throwIfAborted();
    const medidas = dimensoes[i];
    exigir(medidas);
    const { width, height } = medidas;
    const tipo = { mimeType: "image/jpeg", fileSizeBytes: foto.size };
    const assinado = await createSignedMediaUploadAction({
      ...escopo, ...tipo, fileName: foto.name,
    });
    sinal.throwIfAborted();
    exigir(assinado.ok);
    const { bucket, storagePath, signedUploadUrl, token } = assinado.data;
    exigir(bucket === bucketPrivado && storagePath.startsWith(prefixo) && !caminhos.has(storagePath));
    const objeto = storagePath.slice(prefixo.length);
    exigir(/^\d{4}-\d{2}-\d{2}\/[a-f0-9-]+\.jpg$/i.test(objeto) && uuid.test(objeto.slice(11, -4)));
    caminhos.add(storagePath);
    exigir(isSafePublicHttpsMediaUrl(signedUploadUrl));
    const destino = new URL(signedUploadUrl);
    const sufixo = bucket + "/" + storagePath;
    exigir(destino.pathname.endsWith("/object/upload/sign/" + sufixo) && !destino.hash &&
      token && destino.searchParams.getAll("token").length === 1 && destino.searchParams.get("token") === token);

    const resposta = await fetch(signedUploadUrl, {
      method: "PUT", headers: { "Content-Type": tipo.mimeType },
      body: foto, signal: sinal, credentials: "omit", redirect: "error", referrerPolicy: "no-referrer",
    });
    sinal.throwIfAborted();
    exigir(resposta.ok);
    const registro = await registerMediaAssetAction({
      ...escopo, ...tipo, sourceKind: "upload", mediaType: "image",
      title: titulo.slice(0, 170) + " · 0" + (i + 1), altText: "", tags: [],
      storageBucket: bucket, storagePath, width, height, durationSeconds: null,
    });
    sinal.throwIfAborted();
    exigir(registro.ok);
    const { assetId: id, previewUrl } = registro.data;
    exigir(uuid.test(id) && !prontos.some((item) => item.id === id));
    const url = previewUrl && isSafePublicHttpsMediaUrl(previewUrl) ? new URL(previewUrl) : null;
    const previa = url && url.origin === destino.origin &&
      url.pathname.endsWith("/object/sign/" + sufixo) && url.searchParams.get("token") ? url.href : null;
    prontos.push({ id, previa, referencia: {
      asset_id: id, type: "image", mime_type: tipo.mimeType, width, height, order: i,
    } });
  }
  return prontos;
}
