import "server-only";

import type { Role } from "@/lib/auth/types";
import {
  readProviderInbox,
  supportedInboxSyncKinds,
  type InboxSyncKind,
} from "@/lib/channels/marketing/inbox-sync";
import {
  getDecryptedConnectionForAuthorizedTarget,
  listAuthorizedDestinationsForOrg,
} from "@/lib/channels/marketing/store";
import { createAdminClient } from "@/lib/supabase/admin";

interface InboxActor {
  organizationId: string;
  userId: string;
  userRole: Role;
}

async function authorizedAccounts(actor: InboxActor, db: ReturnType<typeof createAdminClient>) {
  const destinations = await listAuthorizedDestinationsForOrg(actor.organizationId, {
    userId: actor.userId,
    userRole: actor.userRole,
    db,
  });
  return destinations.filter(
    (destination) =>
      destination.connectionEnabled &&
      supportedInboxSyncKinds(destination.providerId, destination.network).length > 0,
  );
}

export async function listInboxSyncAccounts(actor: InboxActor) {
  const destinations = await authorizedAccounts(actor, createAdminClient());
  return destinations.map((destination) => ({
    grantId: destination.grantId,
    label: `${destination.displayName} · ${destination.networkLabel} · ${destination.connectionLabel}`,
    kinds: supportedInboxSyncKinds(destination.providerId, destination.network),
  }));
}

export class InboxSyncError extends Error {
  constructor(
    message: string,
    public readonly status: number,
  ) {
    super(message);
  }
}

export async function syncRecentInbox(actor: InboxActor, grantId: string, kind: InboxSyncKind) {
  const db = createAdminClient();
  const destinations = await authorizedAccounts(actor, db);
  const destination = destinations.find((account) => account.grantId === grantId);
  if (!destination)
    throw new InboxSyncError("Conta sem permissão para sincronização nesta empresa.", 403);
  if (!supportedInboxSyncKinds(destination.providerId, destination.network).includes(kind)) {
    throw new InboxSyncError("A conta selecionada não oferece este tipo de sincronização.", 422);
  }

  const revalidate = () =>
    getDecryptedConnectionForAuthorizedTarget(
      actor.organizationId,
      destination.connectionId,
      destination.remoteDestinationId,
      { db, userId: actor.userId, userRole: actor.userRole },
    );
  const connection = await revalidate().catch(() => null);
  if (
    !connection ||
    connection.grantId !== grantId ||
    connection.provider !== destination.providerId ||
    connection.destination.network !== destination.network
  ) {
    throw new InboxSyncError("A conexão da conta não está disponível para sincronização.", 403);
  }
  const remote = await readProviderInbox({
    provider: connection.provider,
    apiKey: connection.apiKey,
    accountId: destination.remoteDestinationId,
    network: destination.network,
    kind,
  }).catch((error: unknown) => {
    throw new InboxSyncError(
      error instanceof Error ? error.message : "Não foi possível consultar a caixa social.",
      502,
    );
  });
  if (!remote.items.length) return { received: 0, added: 0, partial: remote.partial };

  // A rede pode demorar. Confira novamente o grant antes de persistir os dados.
  const current = await revalidate().catch(() => null);
  if (
    !current ||
    current.grantId !== grantId ||
    current.provider !== connection.provider ||
    current.destination.network !== destination.network
  ) {
    throw new InboxSyncError("A conta perdeu a permissão durante a sincronização.", 403);
  }

  const rows = remote.items.map((item) => ({
    organization_id: actor.organizationId,
    destination_grant_id: grantId,
    provider: connection.provider,
    network: destination.network,
    interaction_kind: kind,
    external_interaction_id: item.externalId,
    author_name: item.authorName ?? item.authorHandle ?? "—",
    author_external_id: item.authorId,
    author_handle: item.authorHandle,
    body: item.body,
    rating: item.rating,
    occurred_at: item.occurredAt,
    reply_context: item.replyContext,
  }));
  // Conflitos são ignorados atomicamente. Webhooks, revisão, atribuição e recibos
  // existentes continuam sendo a fonte de verdade para linhas já cadastradas.
  const { data, error } = await db
    .from("marketing_social_interactions" as never)
    .upsert(rows as never, {
      onConflict: "organization_id,provider,network,external_interaction_id",
      ignoreDuplicates: true,
    })
    .select("id");
  if (error) throw new InboxSyncError("Não foi possível salvar as interações da conta.", 500);
  return { received: rows.length, added: data?.length ?? 0, partial: remote.partial };
}
