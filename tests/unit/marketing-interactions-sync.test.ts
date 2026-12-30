import { createHmac } from "node:crypto";
import { afterEach, describe, expect, it, vi } from "vitest";
import { readProviderInbox, supportedInboxSyncKinds } from "@/lib/channels/marketing/inbox-sync";

const { list, connection, upsert, db } = vi.hoisted(() => {
  const upsert = vi.fn();
  return {
    list: vi.fn(),
    connection: vi.fn(),
    upsert,
    db: { from: vi.fn(() => ({ upsert })) },
  };
});
vi.mock("@/lib/channels/marketing/store", () => ({
  listAuthorizedDestinationsForOrg: list,
  getDecryptedConnectionForAuthorizedTarget: connection,
}));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: () => db }));
vi.mock("@/lib/channels/zernio/credentials", () => ({
  zernioBaseUrl: () => "https://provider.invalid/api",
}));

import { syncRecentInbox } from "@/lib/marketing/interactions-sync";
import { processMarketingProviderWebhook } from "@/lib/channels/marketing/webhooks";

vi.mock("@/lib/audit", () => ({ audit: vi.fn() }));
vi.mock("@/lib/channels/marketing/publisher", () => ({ markDestinationPublishVerified: vi.fn() }));

const providerInput = {
  provider: "zernio",
  apiKey: "test-secret",
  accountId: "approved-account",
  network: "instagram",
};
const timestamp = "2026-11-10T10:00:00.000Z";
const actor = { organizationId: "current-org", userId: "admin-user", userRole: "admin" as const };
const fetchJson = (value: unknown) => Response.json(value);
const row = (id: string, accountId = "approved-account", platform = "instagram") => ({
  id,
  accountId,
  platform,
});

afterEach(() => {
  vi.resetAllMocks();
  db.from.mockImplementation(() => ({ upsert }));
  vi.unstubAllGlobals();
});

describe("recuperação manual da caixa Zernio", () => {
  it("busca comentários pelas publicações autorizadas e repassa os dois formatos de cursor", async () => {
    const provider = vi
      .fn()
      .mockResolvedValueOnce(
        fetchJson({
          data: [row("wrong", "different-account")],
          pagination: { hasMore: true, nextCursor: "post +/=" },
        }),
      )
      .mockResolvedValueOnce(fetchJson({ data: [row("post/id"), row("post/id")] }))
      .mockResolvedValueOnce(
        fetchJson({
          comments: [{ id: "c1", message: "Olá", createdTime: timestamp }],
          pagination: { hasMore: true, cursor: "comment +/=" },
        }),
      )
      .mockResolvedValueOnce(
        fetchJson({
          comments: [
            { id: "c1", message: "Repetido", createdTime: timestamp },
            { id: "owner", from: { isOwner: true }, createdTime: timestamp },
          ],
        }),
      );
    vi.stubGlobal("fetch", provider);
    const result = await readProviderInbox({ ...providerInput, kind: "comment" });
    expect(result).toMatchObject({
      partial: true,
      items: [{ externalId: "c1", body: "Olá", replyContext: { postId: "post/id" } }],
    });
    const urls = provider.mock.calls.map(([url]) => new URL(url));
    expect(urls.map((url) => url.searchParams.get("accountId"))).toEqual(
      Array(4).fill("approved-account"),
    );
    expect(urls[1]?.searchParams.get("cursor")).toBe("post +/=");
    expect(urls[2]?.pathname).toBe("/api/v1/inbox/comments/post%2Fid");
    expect(urls[3]?.searchParams.get("cursor")).toBe("comment +/=");
    expect(provider.mock.calls[0]?.[1]).toMatchObject({ redirect: "error" });
  });

  it("importa apenas mensagens recebidas com identificador nativo e ignora conteúdo sem retenção", async () => {
    const provider = vi
      .fn()
      .mockResolvedValueOnce(fetchJson({ data: [row("thread:id")] }))
      .mockResolvedValueOnce(
        fetchJson({
          messages: [
            { ...row("mid"), direction: "incoming", message: "Mensagem", createdAt: timestamp },
            {
              ...row("sent"),
              direction: "outgoing",
              message: "Nossa resposta",
              createdAt: timestamp,
            },
            {
              ...row("private"),
              direction: "incoming",
              contentNotRetained: true,
              createdAt: timestamp,
            },
            { ...row("wrong", "different-account"), direction: "incoming", createdAt: timestamp },
          ],
        }),
      );
    vi.stubGlobal("fetch", provider);
    const result = await readProviderInbox({ ...providerInput, kind: "dm" });
    expect(result).toMatchObject({
      partial: true,
      items: [
        { externalId: "mid", body: "Mensagem", replyContext: { conversationId: "thread:id" } },
      ],
    });
    expect(provider.mock.calls[1]?.[0]).toContain("/v1/inbox/conversations/thread%3Aid/messages?");
  });

  it("mostra erro do provedor mesmo se o endpoint agregado responder 200", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(
        fetchJson({
          data: [],
          meta: { accountsSkipped: [{ accountId: providerInput.accountId }] },
        }),
      ),
    );
    await expect(readProviderInbox({ ...providerInput, kind: "dm" })).rejects.toThrow(
      /não habilitou/,
    );
    expect(supportedInboxSyncKinds("maton", "instagram")).toEqual([]);
  });

  it("bloqueia grant de outra empresa antes de resolver segredo ou consultar provedor", async () => {
    list.mockResolvedValue([]);
    const provider = vi.fn();
    vi.stubGlobal("fetch", provider);
    await expect(syncRecentInbox(actor, "external-grant", "review")).rejects.toMatchObject({
      status: 403,
    });
    expect(connection).not.toHaveBeenCalled();
    expect(provider).not.toHaveBeenCalled();
    expect(upsert).not.toHaveBeenCalled();
  });

  it("revalida o grant e insere com chave da empresa sem alterar registros existentes", async () => {
    const target = {
      grantId: "current-grant",
      providerId: "zernio",
      connectionEnabled: true,
      connectionId: "company-connection",
      remoteDestinationId: "approved-account",
      network: "googlebusiness",
    };
    list.mockResolvedValue([target]);
    connection.mockResolvedValue({
      grantId: target.grantId,
      provider: "zernio",
      apiKey: "test-secret",
      destination: target,
    });
    upsert.mockReturnValue({ select: async () => ({ data: [{ id: "new" }], error: null }) });
    vi.stubGlobal(
      "fetch",
      vi.fn().mockImplementation(async () =>
        fetchJson({
          data: [
            {
              ...row("review-1", "approved-account", "googlebusiness"),
              reviewer: { name: "Pessoa" },
              rating: 5,
              text: "Ótimo",
              created: timestamp,
            },
          ],
        }),
      ),
    );
    await expect(syncRecentInbox(actor, target.grantId, "review")).resolves.toEqual({
      received: 1,
      added: 1,
      partial: false,
    });
    expect(connection).toHaveBeenCalledTimes(2);
    expect(connection).toHaveBeenCalledWith(
      actor.organizationId,
      target.connectionId,
      target.remoteDestinationId,
      { db, userId: actor.userId, userRole: actor.userRole },
    );
    expect(upsert).toHaveBeenCalledWith(
      [
        expect.objectContaining({
          organization_id: actor.organizationId,
          destination_grant_id: target.grantId,
          provider: "zernio",
          network: "googlebusiness",
          external_interaction_id: "review-1",
          rating: 5,
        }),
      ],
      {
        onConflict: "organization_id,provider,network,external_interaction_id",
        ignoreDuplicates: true,
      },
    );
    const inserted = upsert.mock.calls[0]?.[0]?.[0];
    expect(inserted).not.toHaveProperty("resolution_status");
    expect(inserted).not.toHaveProperty("reply_receipt");
    connection
      .mockResolvedValueOnce({
        grantId: target.grantId,
        provider: "zernio",
        apiKey: "test-secret",
        destination: target,
      })
      .mockRejectedValueOnce(new Error("Grant revogado"));
    await expect(syncRecentInbox(actor, target.grantId, "review")).rejects.toMatchObject({
      status: 403,
    });
    expect(upsert).toHaveBeenCalledTimes(1);
  });
});

describe("webhook de mensagem e recuperação usam a mesma identidade", () => {
  it("salva uma única DM recebida pelo ID nativo e ignora eventos de envio", async () => {
    const webhookIds = new Set<string>();
    const received = new Map<string, Record<string, unknown>>();
    const fakeDb = {
      from: vi.fn((table: string) => {
        const query = {
          select: vi.fn(() => query),
          eq: vi.fn(() => query),
          is: vi.fn(() => query),
          not: vi.fn(() => query),
          in: vi.fn(() => query),
          limit: vi.fn(async () => ({
            data:
              table === "marketing_destination_grants"
                ? [{ id: "grant-1", organization_id: actor.organizationId }]
                : [],
            error: null,
          })),
          insert: vi.fn(async (event: { event_id: string }) => {
            if (webhookIds.has(event.event_id)) return { error: { code: "23505" } };
            webhookIds.add(event.event_id);
            return { error: null };
          }),
          update: vi.fn(() => query),
          upsert: vi.fn(
            async (
              interaction: Record<string, unknown>,
              options: { ignoreDuplicates: boolean },
            ) => {
              const key = `${interaction.organization_id}:${interaction.provider}:${interaction.network}:${interaction.external_interaction_id}`;
              if (!received.has(key) || !options.ignoreDuplicates) received.set(key, interaction);
              return { error: null };
            },
          ),
        };
        return query;
      }),
    };
    async function handle(event: string, id: string, message: Record<string, unknown>) {
      const rawBody = JSON.stringify({
        event,
        id,
        account: { accountId: "approved-account", platform: "instagram" },
        conversation: { id: "thread-1", platform: "instagram" },
        message: {
          id: "zernio-internal",
          platformMessageId: "mid-native",
          createdAt: timestamp,
          ...message,
        },
      });
      const signature = createHmac("sha256", "test-webhook-secret").update(rawBody).digest("hex");
      return processMarketingProviderWebhook({
        provider: "zernio",
        rawBody,
        headers: new Headers({ "x-zernio-signature": signature }),
        db: fakeDb as never,
        secretOverride: "test-webhook-secret",
      });
    }
    const message = {
      direction: "incoming",
      text: "Entrada",
      sender: { id: "person", name: "Ana" },
    };
    await expect(handle("message.received", "event-1", message)).resolves.toMatchObject({
      ok: true,
      resolvedOrgId: actor.organizationId,
    });
    await expect(handle("message.received", "event-1", message)).resolves.toMatchObject({
      duplicate: true,
    });
    await handle("message.received", "event-2", {
      ...message,
      text: "Outra entrega do mesmo conteúdo",
    });
    await handle("message.sent", "event-3", {
      platformMessageId: "mid-sent",
      direction: "outgoing",
    });
    expect([...received.values()]).toEqual([
      expect.objectContaining({
        external_interaction_id: "mid-native",
        interaction_kind: "dm",
        destination_grant_id: "grant-1",
        author_name: "Ana",
        body: "Entrada",
        reply_context: { postId: null, conversationId: "thread-1" },
      }),
    ]);
  });
});
