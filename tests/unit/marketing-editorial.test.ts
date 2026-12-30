import { describe, it, expect } from "vitest";
import { filterEditorialPosts } from "@/lib/channels/marketing/editorial";
import type { MarketingConnection } from "@/lib/channels/marketing/model";
const c: MarketingConnection = {
  id: "11111111-1111-4111-8111-111111111111",
  provider: "zernio",
  label: "Conta",
  enabled: true,
  access: { mode: "all", organizationIds: [] },
  encryptedKey: "cipher",
  fingerprint: "hash",
  last4: "1234",
  syncedAt: "2026-11-11",
  destinations: [
    { id: "allowed", platform: "instagram", label: "Marca", status: "ACTIVE", profileId: "perfil" },
  ],
};
const post = {
  _id: "p",
  content: "Conteúdo privado",
  status: "scheduled",
  scheduledFor: "2026-11-12T14:00:00Z",
  platforms: [{ platform: "instagram", accountId: "allowed" }],
};
describe("Marketing editorial: isolamento de destinos", () => {
  it("normaliza somente o destino autorizado", () => {
    expect(filterEditorialPosts({ posts: [post] }, c)[0]).toMatchObject({
      id: "p",
      connectionLabel: "Conta",
      date: post.scheduledFor,
      platforms: ["instagram"],
    });
  });
  it("não revela post de outro destino", () =>
    expect(
      filterEditorialPosts(
        { posts: [{ ...post, platforms: [{ platform: "instagram", accountId: "foreign" }] }] },
        c,
      ),
    ).toEqual([]));
  it("recusa posts misturando contas autorizadas e não autorizadas", () =>
    expect(
      filterEditorialPosts(
        {
          posts: [
            {
              ...post,
              platforms: [...post.platforms, { platform: "facebook", accountId: "foreign" }],
            },
          ],
        },
        c,
      ),
    ).toEqual([]));
  it("conta desativada não aparece no histórico", () =>
    expect(filterEditorialPosts({ posts: [post] }, { ...c, destinations: [] })).toEqual([]));
  it("aceita accountId populado pelo provedor", () =>
    expect(
      filterEditorialPosts(
        {
          posts: [
            { ...post, platforms: [{ platform: "instagram", accountId: { _id: "allowed" } }] },
          ],
        },
        c,
      ),
    ).toHaveLength(1));
  it("falha sem entregar resultado parcial em payload incompatível", () =>
    expect(() => filterEditorialPosts({ posts: [post, { content: "Inválido" }] }, c)).toThrow());
});
