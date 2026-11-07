import { fail } from "@/lib/api/wrappers";
import { moduloLigado } from "@/lib/instalacao/modulos";
import { createAdminClient } from "@/lib/supabase/admin";

/**
 * O Estúdio de Conteúdo (`estudio_conteudo`) é módulo opcional da instalação,
 * ligado por padrão em `lib/instalacao/modulos.ts`. Quando desligado em
 * `/admin/sistema`, as rotas sob `/api/v1/estudio` respondem 404.
 */
export async function seEstudioDesligado(requestId: string): Promise<Response | null> {
  if (await moduloLigado(createAdminClient(), "estudio_conteudo")) return null;
  return fail("not_found", "Not found.", 404, { requestId });
}

