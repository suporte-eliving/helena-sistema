import { MARKETING_CAPABILITY_MATRIX, type MarketingOperation } from "./contracts";
import { normalizeMarketingNetwork } from "./identity";

type ReplyKind = "comment" | "dm" | "review";

const OPERATIONS_BY_REPLY_KIND: Record<ReplyKind, MarketingOperation> = {
  comment: "comments",
  dm: "dms",
  review: "reviews",
};

/** Respostas diretas exigem um adaptador de envio, além da operação na matriz. */
export function checkDirectReplySupport(provider: unknown, network: unknown, kind: unknown) {
  if (kind !== "comment" && kind !== "dm" && kind !== "review") {
    return { supported: false, requiredOp: null } as const;
  }
  const requiredOp = OPERATIONS_BY_REPLY_KIND[kind];
  if (typeof provider !== "string" || provider.trim().toLowerCase() !== "zernio" || typeof network !== "string") {
    return { supported: false, requiredOp } as const;
  }
  const normalizedNetwork = normalizeMarketingNetwork(network);
  const supported = MARKETING_CAPABILITY_MATRIX.some((entry) =>
    entry.providerId === "zernio" && entry.network === normalizedNetwork && entry.supportedOperations.includes(requiredOp),
  );
  return { supported, requiredOp };
}
