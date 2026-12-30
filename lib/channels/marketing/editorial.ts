import type { SupabaseClient } from "@supabase/supabase-js";
import { z } from "zod";
import { decryptWebhookSecret } from "@/lib/webhooks/secrets";
import { socialRequest } from "../social/client";
import { authorized, type MarketingConnection } from "./model";

export interface EditorialPost {
  id: string;
  connectionId: string;
  connectionLabel: string;
  content: string;
  status: string;
  date: string | null;
  platforms: string[];
}
const postSchema = z.object({
  _id: z.string(),
  content: z.string().nullish(),
  status: z.string(),
  scheduledFor: z.string().nullish(),
  publishedAt: z.string().nullish(),
  createdAt: z.string().nullish(),
  platforms: z
    .array(
      z.object({
        platform: z.string(),
        accountId: z.union([z.string(), z.object({ _id: z.string() })]),
      }),
    )
    .default([]),
});
export function filterEditorialPosts(raw: unknown, c: MarketingConnection): EditorialPost[] {
  const data = z.object({ posts: z.array(postSchema) }).parse(raw);
  const allowed = new Set(c.destinations.filter((d) => d.status === "ACTIVE").map((d) => d.id));
  return data.posts.flatMap((p) => {
    const targets = p.platforms.filter((t) =>
      allowed.has(typeof t.accountId === "string" ? t.accountId : t.accountId._id),
    );
    // Content targeting an unauthorized account must never appear in a tenant's dashboard.
    if (!targets.length || targets.length !== p.platforms.length) return [];
    return [
      {
        id: p._id,
        connectionId: c.id,
        connectionLabel: c.label,
        content: p.content ?? "",
        status: p.status,
        date: p.scheduledFor ?? p.publishedAt ?? p.createdAt ?? null,
        platforms: [...new Set(targets.map((t) => t.platform))],
      },
    ];
  });
}
export async function readEditorial(
  db: SupabaseClient,
  orgId: string,
  connections: MarketingConnection[],
) {
  const sources = connections.filter((c) => authorized(c, orgId) && c.provider === "zernio");
  const results = await Promise.all(
    sources.map(async (c) => {
      try {
        const key = await decryptWebhookSecret(db, c.encryptedKey);
        if (!key) throw Error("Credencial indisponível");
        const posts = filterEditorialPosts(await socialRequest(key, "posts?limit=100&page=1"), c);
        return { posts, error: null };
      } catch {
        return {
          posts: [] as EditorialPost[],
          error: `Não foi possível consultar as postagens de ${c.label}. Confira a conexão.`,
        };
      }
    }),
  );
  return {
    posts: results.flatMap((r) => r.posts),
    errors: results.flatMap((r) => (r.error ? [r.error] : [])),
    connected: sources.length > 0,
  };
}
