import { zernioBaseUrl } from "../zernio/credentials";
import { checkDirectReplySupport } from "./reply-capabilities";

interface SocialReplyInput {
  provider: string;
  network: unknown;
  apiKey: string;
  accountId: string;
  kind: unknown;
  context: Record<string, unknown>;
  externalId: unknown;
  text: string;
}

function replyUnavailable(message: string) {
  return Object.assign(new Error(message), { status: 422, code: "marketing_reply_not_supported" });
}

/** Prepara o envio antes de reservar a resposta no banco. */
export function prepareSocialReply(input: SocialReplyInput) {
  const support = checkDirectReplySupport(input.provider, input.network, input.kind);
  if (!support.supported) {
    throw replyUnavailable("Este conector não oferece resposta nesta caixa. Use a rede nativa ou uma conexão compatível autorizada.");
  }

  let path: string;
  const body: Record<string, unknown> = { accountId: input.accountId, message: input.text };
  if (input.kind === "dm") {
    const conversationId = input.context.conversationId;
    if (typeof conversationId !== "string" || !conversationId.trim()) {
      throw replyUnavailable("Conversa remota não identificada. Sincronize a interação.");
    }
    path = `/v1/inbox/conversations/${encodeURIComponent(conversationId)}/messages`;
  } else {
    const externalId = input.externalId;
    if (typeof externalId !== "string" || !externalId.trim()) {
      throw replyUnavailable("Interação remota não identificada. Sincronize a interação.");
    }
    if (input.kind === "review") {
      path = `/v1/inbox/reviews/${encodeURIComponent(externalId)}/reply`;
    } else {
      const postId = input.context.postId;
      if (typeof postId !== "string" || !postId.trim()) {
        throw replyUnavailable("Publicação remota não identificada. Sincronize a interação.");
      }
      path = `/v1/inbox/comments/${encodeURIComponent(postId)}`;
      body.commentId = externalId;
    }
  }
  return (key: string) => fetch(`${zernioBaseUrl()}${path}`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${input.apiKey}`,
      "Content-Type": "application/json",
      "Idempotency-Key": key,
    },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(30_000),
  });
}
