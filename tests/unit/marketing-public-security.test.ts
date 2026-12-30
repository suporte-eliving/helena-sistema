import { beforeEach, describe, expect, it, vi } from "vitest";
const state = vi.hoisted(() => ({ tables: {} as Record<string, Record<string, unknown>[]>, sign: vi.fn() }));
vi.mock("@/lib/audit", () => ({ audit: vi.fn() }));
vi.mock("@/lib/branding/saida", () => ({ marcaDaSaida: vi.fn(async () => ({ nome: "Empresa" })) }));
vi.mock("@/lib/supabase/admin", () => ({
  createAdminClient: () => ({
    from: (table: string) => {
      let rows = [...(state.tables[table] ?? [])];
      let columns: string[] | null = null;
      const result = () => ({ data: rows.map((row) => columns ? Object.fromEntries(columns.map((c) => [c, row[c]])) : row), error: null });
      const q = {
        select: (fields: string) => { columns = fields === "*" ? null : fields.split(",").map((s) => s.trim()); return q; },
        eq: (key: string, value: unknown) => { rows = rows.filter((r) => r[key] === value); return q; },
        not: (key: string, _op: string, value: unknown) => { rows = rows.filter((r) => r[key] !== value); return q; },
        in: (key: string, values: unknown[]) => { rows = rows.filter((r) => values.includes(r[key])); return q; },
        order: () => q,
        limit: () => q,
        maybeSingle: async () => ({ ...result(), data: result().data[0] ?? null }),
        then: (resolve: (value: ReturnType<typeof result>) => unknown) => Promise.resolve(result()).then(resolve),
      };
      return q;
    },
    storage: { from: (bucket: string) => ({ createSignedUrl: (path: string, ttl: number) => state.sign(bucket, path, ttl) }) },
  }),
}));
import { hashExternalToken, inspectExternalApprovalToken } from "@/lib/marketing/external-links";
const org = "11111111-1111-4111-8111-111111111111";
const now = new Date("2026-11-12T12:00:00Z");
const token = "A".repeat(43);
function post() { return state.tables.marketing_posts![0]!; }
beforeEach(() => {
  state.sign.mockReset().mockResolvedValue({ data: { signedUrl: "https://signed.example/media" }, error: null });
  state.tables = {
    marketing_approval_links: [{ id: "link", token_hash: hashExternalToken(token), organization_id: org, post_id: "post", revision: 2,
      reviewer_label: "Cliente", expires_at: "2026-11-13T12:00:00Z", revoked_at: null, decided_at: null, decision: null, decision_note: null }],
    organizations: [{ id: org, display_name: "Empresa", status: "active" }],
    marketing_posts: [{ id: "post", organization_id: org, revision: 2, status: "review", entry_kind: "post", title: "Base", content: "Texto base",
      targets: [{ platform: "instagram", connection_id: "connection", destination_id: "account" }], target_overrides: {},
      media_items: [], scheduled_for: null, scheduled_timezone: "America/Sao_Paulo" }],
    marketing_post_comments: [],
  };
});
describe("segurança da aprovação pública de Marketing", () => {
  it("não devolve notas internas mesmo quando pertencem à revisão aprovada", async () => {
    state.tables.marketing_post_comments = [
      { id: "internal", organization_id: org, post_id: "post", revision: 2, kind: "comment", body: "NOTA INTERNA SIGILOSA", created_at: now.toISOString() },
      { id: "external", organization_id: org, post_id: "post", revision: 2, kind: "external_request_changes", body: "Pedido do cliente", external_author_name: "Cliente", created_at: now.toISOString() },
    ];
    const result = await inspectExternalApprovalToken(token, now);
    expect(result.ok).toBe(true);
    if (!result.ok) throw new Error(result.message);
    expect(result.data.post.comments.map((c) => c.body)).toEqual(["Pedido do cliente"]);
    expect(JSON.stringify(result)).not.toContain("NOTA INTERNA SIGILOSA");
  });
  it("mostra texto, título e mídia efetivos da variante por destino", async () => {
    post().media_items = [{ type: "image", url: "https://example.com/base.jpg" }];
    post().target_overrides = { "connection:account": { custom_content: "Texto da rede", custom_title: "Título da rede",
      media_items: [{ type: "video", storage_path: `${org}/marketing/variant.mp4`, alt_text: "Variante" }] } };
    const result = await inspectExternalApprovalToken(token, now);
    if (!result.ok) throw new Error(result.message);
    expect(result.data.post.variants).toHaveLength(1);
    expect(result.data.post.variants![0]).toMatchObject({ content: "Texto da rede", title: "Título da rede",
      mediaPreviews: [{ type: "video", url: "https://signed.example/media", altText: "Variante" }] });
    expect(state.sign).toHaveBeenCalledWith("whatsapp-media", `${org}/marketing/variant.mp4`, 1800);
  });
  it("não assina arquivo de outra empresa", async () => {
    post().media_items = [{ type: "image", storage_path: "outra-empresa/marketing/private.png" }];
    const result = await inspectExternalApprovalToken(token, now);
    if (!result.ok) throw new Error(result.message);
    expect(result.data.post.mediaPreviews[0]!.url).toBeNull();
    expect(state.sign).not.toHaveBeenCalled();
  });
  it.each([`${org}/../outra-empresa/private.png`, `${org}/marketing\\private.png`])("rejeita caminho malformado antes de assinar: %s", async (storagePath) => {
    post().media_items = [{ type: "image", storage_path: storagePath }];
    await expect(inspectExternalApprovalToken(token, now)).rejects.toThrow("fora do escopo");
    expect(state.sign).not.toHaveBeenCalled();
  });
});
