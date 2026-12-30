import { roleAtLeast, type Role } from "@/lib/auth/types";
import type { AuthorizedDestination } from "@/lib/channels/marketing/contracts";

type Destino = Pick<AuthorizedDestination,
  "organizationId" | "brandId" | "grantEnabled" | "connectionEnabled" |
  "connectionState" | "remoteStatus" | "minRole" | "allowedUserIds"
>;
type Selecao = { organizationId: string; userId: string; role: Role; brandId: string };

// A lista também pode incluir contas descobertas para administração.
// O servidor continua verificando as permissões a cada ação.
export function impedimentoDoDestino(
  destino: Destino | undefined,
  selecao: Selecao,
  t: (texto: string) => string = (texto) => texto,
): string | null {
  if (!destino || destino.organizationId !== selecao.organizationId || !destino.grantEnabled) {
    return t("Esta conta precisa de autorização em Contas e integrações.");
  }
  if (!destino.connectionEnabled || destino.connectionState === "invalid" ||
      destino.connectionState === "disabled" || destino.remoteStatus !== "ACTIVE") {
    return t("Confira a conexão desta conta antes de selecioná-la.");
  }
  if (destino.brandId && destino.brandId !== selecao.brandId) {
    return t("Selecione a marca vinculada a esta conta.");
  }
  if (!selecao.userId || !["admin", "manager", "agent"].includes(selecao.role) ||
      !roleAtLeast(selecao.role, destino.minRole) ||
      (destino.allowedUserIds?.length && !destino.allowedUserIds.includes(selecao.userId))) {
    return t("Seu perfil não tem autorização para usar esta conta.");
  }
  return null;
}
