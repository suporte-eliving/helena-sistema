import type { NextRequest } from "next/server";
import { z } from "zod";
import { fail } from "@/lib/api/wrappers";
import { CODIGO_ORG_DIVERGENTE, HEADER_ORG_DA_ABA } from "@/lib/auth/org-da-aba";

// O download .ics é um link. Ele declara a empresa na URL, enquanto as
// alterações feitas pelo cliente usam o cabeçalho da aba. Nenhum escolhe o escopo.
export function validarEmpresaCalendario(req: NextRequest, orgId: string, requestId: string) {
  const declaradas = [
    req.headers.get(HEADER_ORG_DA_ABA),
    ...req.nextUrl.searchParams.getAll("organization_id"),
  ];
  for (const id of declaradas) {
    if (id === null) continue;
    if (!z.string().uuid().safeParse(id).success) {
      return fail("validation_failed", "Identificador da empresa inválido.", 422, { requestId });
    }
    if (id.toLowerCase() !== orgId.toLowerCase()) {
      return fail(CODIGO_ORG_DIVERGENTE, "A empresa ativa mudou. Recarregue a página.", 409, { requestId });
    }
  }
  return null;
}
