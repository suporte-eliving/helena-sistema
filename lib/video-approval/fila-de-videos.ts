import { env } from "@/lib/env";

/** Esta aprovação já autoriza o transporte. Revisar o conteúdo não exige fila ativa. */
export function motivoDaPausaDeVideos(): string | null {
  if (env.MARKETING_PUBLICATION_FLOW === "videos") return null;
  return env.MARKETING_PUBLICATION_FLOW === "editorial"
    ? "A publicação usa a fila editorial. Revise o conteúdo em Marketing antes de programar o envio."
    : "A publicação de vídeos está pausada. Você pode revisar o conteúdo sem aprovar o envio.";
}
