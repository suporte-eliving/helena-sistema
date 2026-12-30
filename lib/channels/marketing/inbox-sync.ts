import { zernioBaseUrl } from "../zernio/credentials";
import { normalizeMarketingNetwork } from "./identity";

export type InboxSyncKind = "comment" | "dm" | "review";
const NETWORKS: Record<InboxSyncKind, readonly string[]> = {
  comment: [
    "facebook",
    "instagram",
    "linkedin",
    "threads",
    "youtube",
    "twitter",
    "bluesky",
    "tiktok",
  ],
  dm: ["facebook", "instagram", "telegram", "twitter", "bluesky"],
  review: ["facebook", "googlebusiness"],
};

export function supportedInboxSyncKinds(provider: string, network: string): InboxSyncKind[] {
  if (provider !== "zernio") return [];
  return (Object.keys(NETWORKS) as InboxSyncKind[]).filter((kind) =>
    NETWORKS[kind].includes(network),
  );
}

interface RemoteInteraction {
  externalId: string;
  authorName: string | null;
  authorId: string | null;
  authorHandle: string | null;
  body: string;
  occurredAt: string;
  rating: number | null;
  replyContext: { postId?: string; conversationId?: string };
}

type InboxObject = Record<string, unknown>;
const object = (value: unknown): InboxObject =>
  value && typeof value === "object" && !Array.isArray(value) ? (value as InboxObject) : {};
const str = (value: unknown, max: number) =>
  typeof value === "string" && value.trim() && value.length <= max ? value : null;
const text = (value: unknown, max: number) =>
  typeof value === "string" ? value.slice(0, max) : "";
const PAGE_SIZE = 20;
const MAX_PAGES = 3;
const MAX_THREADS = 6;
const MAX_REQUESTS = 14;

function matchesAccount(row: InboxObject, accountId: string, network: string) {
  return (
    row.accountId === accountId &&
    typeof row.platform === "string" &&
    normalizeMarketingNetwork(row.platform) === network
  );
}

function pathId(value: unknown): string | null {
  const id = str(value, 1024);
  return id && id !== "." && id !== ".." ? encodeURIComponent(id) : null;
}

/** Bounded recovery sweep. Zernio webhooks remain the live ingestion path. */
export async function readProviderInbox(input: {
  provider: string;
  apiKey: string;
  accountId: string;
  network: string;
  kind: InboxSyncKind;
}): Promise<{ items: RemoteInteraction[]; partial: boolean }> {
  if (!supportedInboxSyncKinds(input.provider, input.network).includes(input.kind)) {
    throw new Error("Esta rede não oferece este tipo de sincronização pela Zernio.");
  }
  const { apiKey, accountId, network, kind } = input;
  if (!accountId || accountId.length > 512 || /[,\s]/.test(accountId)) {
    throw new Error("O identificador da conta social é inválido para sincronização.");
  }
  const items = new Map<string, RemoteInteraction>();
  const signal = AbortSignal.timeout(25_000);
  let partial = false;
  let requests = 0;

  async function pages(
    path: string,
    key: "data" | "messages" | "comments",
    query: Record<string, string> = {},
  ): Promise<InboxObject[]> {
    const rows: InboxObject[] = [];
    let cursor: string | null = null;
    const seen = new Set<string>();
    for (let index = 0; index < MAX_PAGES; index++) {
      if (requests >= MAX_REQUESTS) {
        partial = true;
        return rows;
      }
      requests++;
      const params = new URLSearchParams({ ...query, accountId, limit: String(PAGE_SIZE) });
      if (cursor) params.set("cursor", cursor);
      let response: Response;
      try {
        response = await fetch(`${zernioBaseUrl().replace(/\/$/, "")}${path}?${params}`, {
          headers: { Authorization: `Bearer ${apiKey}`, Accept: "application/json" },
          redirect: "error",
          cache: "no-store",
          signal,
        });
      } catch {
        throw new Error("A Zernio não respondeu à consulta da caixa social.");
      }
      if (!response.ok) {
        throw new Error(`A Zernio recusou a consulta da caixa social (HTTP ${response.status}).`);
      }
      const envelope = object(await response.json().catch(() => null));
      const data = envelope[key];
      if (!Array.isArray(data))
        throw new Error("A Zernio retornou um formato de caixa social inválido.");
      const meta = object(envelope.meta);
      if (
        Number(meta.accountsFailed) > 0 ||
        (Array.isArray(meta.failedAccounts) && meta.failedAccounts.length > 0)
      ) {
        throw new Error(
          "A Zernio não conseguiu consultar a conta. Confira permissões e conexão no provedor.",
        );
      }
      if (Array.isArray(meta.accountsSkipped) && meta.accountsSkipped.length > 0) {
        throw new Error("A Zernio não habilitou esta caixa para a conta selecionada.");
      }
      if (
        (meta.accountId && meta.accountId !== accountId) ||
        (typeof meta.platform === "string" && normalizeMarketingNetwork(meta.platform) !== network)
      ) {
        throw new Error("A Zernio retornou uma caixa fora da conta selecionada.");
      }
      rows.push(...data.slice(0, PAGE_SIZE).map(object));
      if (data.length > PAGE_SIZE || meta.truncated === true) partial = true;
      const pagination = object(envelope.pagination);
      if (pagination.hasMore !== true) return rows;
      cursor = str(key === "comments" ? pagination.cursor : pagination.nextCursor, 8_192);
      if (!cursor || seen.has(cursor)) {
        partial = true;
        return rows;
      }
      seen.add(cursor);
    }
    partial = true;
    return rows;
  }

  function add(row: Omit<RemoteInteraction, "occurredAt">, when: unknown) {
    if (typeof when !== "string" || !Number.isFinite(Date.parse(when))) {
      partial = true;
      return;
    }
    if (!items.has(row.externalId))
      items.set(row.externalId, { ...row, occurredAt: new Date(when).toISOString() });
  }

  if (kind === "review") {
    for (const row of await pages("/v1/inbox/reviews", "data", { platform: network })) {
      if (!matchesAccount(row, accountId, network)) {
        partial = true;
        continue;
      }
      const externalId = str(row.id, 1024);
      if (!externalId) {
        partial = true;
        continue;
      }
      const reviewer = object(row.reviewer);
      const rating =
        typeof row.rating === "number" &&
        Number.isInteger(row.rating) &&
        row.rating >= 1 &&
        row.rating <= 5
          ? row.rating
          : null;
      add(
        {
          externalId,
          authorId: str(reviewer.id, 1024),
          authorName: str(reviewer.name, 250),
          authorHandle: null,
          body: text(row.text, 12_000),
          rating,
          replyContext: {},
        },
        row.created,
      );
    }
    return { items: [...items.values()], partial };
  }

  const listing = kind === "dm" ? "/v1/inbox/conversations" : "/v1/inbox/comments";
  const parentRows = await pages(listing, "data", { platform: network, sortOrder: "desc" });
  const authorized = parentRows.filter(
    (row) => matchesAccount(row, accountId, network) && row.isAd !== true,
  );
  if (authorized.length !== parentRows.length) partial = true;
  const parents = new Map(authorized.map((row) => [row.id, row]));
  if (parents.size > MAX_THREADS) partial = true;
  for (const parent of [...parents.values()].slice(0, MAX_THREADS)) {
    const remoteId = str(parent.id, 1024);
    const encodedId = pathId(parent.id);
    if (!remoteId || !encodedId) {
      partial = true;
      continue;
    }
    if (kind === "dm") {
      const messages = await pages(`${listing}/${encodedId}/messages`, "messages", {
        sortOrder: "desc",
      });
      for (const row of messages) {
        if (!matchesAccount(row, accountId, network)) {
          partial = true;
          continue;
        }
        if (
          row.direction !== "incoming" ||
          row.contentNotRetained === true ||
          row.isDeleted === true
        )
          continue;
        const externalId = str(row.id, 1024);
        if (!externalId) {
          partial = true;
          continue;
        }
        add(
          {
            externalId,
            authorId: str(row.senderId, 1024),
            authorName: str(row.senderName, 250) ?? str(parent.participantName, 250),
            authorHandle: null,
            body: text(row.message, 12_000),
            rating: null,
            replyContext: { conversationId: remoteId },
          },
          row.createdAt,
        );
      }
    } else {
      const comments = await pages(`${listing}/${encodedId}`, "comments");
      for (const row of comments) {
        if (
          typeof row.platform === "string" &&
          normalizeMarketingNetwork(row.platform) !== network
        ) {
          partial = true;
          continue;
        }
        if (Number(row.replyCount) > 0) partial = true;
        const author = object(row.from);
        if (author.isOwner === true || row.isHidden === true) continue;
        const externalId = str(row.id, 1024);
        if (!externalId) {
          partial = true;
          continue;
        }
        add(
          {
            externalId,
            authorId: str(author.id, 1024),
            authorName: str(author.name, 250),
            authorHandle: str(author.username, 250),
            body: text(row.message, 12_000),
            rating: null,
            replyContext: { postId: remoteId },
          },
          row.createdTime,
        );
      }
    }
  }
  return { items: [...items.values()], partial };
}
