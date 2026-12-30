import { describe, expect, it, vi } from "vitest";

import { loadApprovalsData, loadPostsRecords } from "./queries";

vi.mock("./context", () => ({ loadTeamMembers: async () => [] }));
vi.mock("@/lib/plataformas-de-anuncio/credenciais-de-leitura", () => ({ existeConexaoDeLeitura: () => false }));
vi.mock("@/lib/marketing/previa-da-midia", () => ({ urlPublicaDaMidia: () => null }));

const organizationId = "11111111-1111-4111-8111-111111111111";
const ctx = {
  activeOrg: { id: organizationId, timezone: "UTC" }, brands: [], eligibleOrgs: [],
} as unknown as Parameters<typeof loadPostsRecords>[1];

function consulta(mode = "ok") {
  const calls: string[] = [];
  const rows = Array.from({ length: 353 }, (_, i) => ({
    id: "22222222-2222-4222-8222-" + String(i).padStart(12, "0"),
    organization_id: i === 352 ? "outra" : organizationId,
    revision: 1, approval_required: true, status: i < 251 ? "published" : "review",
    title: "Peça " + i,
  }));
  const db = {
    from(table: string) {
      let filtered = table === "marketing_posts" ? rows.slice() : [];
      return {
        select() { return this; },
        in(column: string, ids: string[]) {
          if (column === "organization_id") filtered = filtered.filter((r) => ids.includes(r.organization_id));
          return this;
        },
        eq(column: string, value: string) {
          if (column === "id") filtered = filtered.filter((r) => r.id === value);
          return this;
        },
        order(column: string) { if (table === "marketing_posts") calls.push(column); return this; },
        or(filter: string) {
          calls.push(filter);
          if (filter === "status.in.(review,changes_requested),and(status.eq.approved,approval_required.eq.true)") {
            filtered = filtered.filter((r) => r.status === "review");
          } else if (filter.includes("Peça 350")) {
            filtered = filtered.filter((r) => r.title === "Peça 350");
          }
          return this;
        },
        range(start: number, end: number) {
          calls.push(table + ":range:" + start);
          const data = filtered.slice(start, end + 1);
          return {
            count: mode === "no_count" ? null : filtered.length,
            data: mode === "partial" ? data.slice(1) : data, error: mode === "error" ? { message: "indisponível" } : null,
          };
        },
      };
    },
  } as unknown as Parameters<typeof loadPostsRecords>[0];
  return { db, rows, calls };
}

describe("Fila editorial da empresa ativa", () => {
  it("filtra no servidor antes da página, ordena univocamente e permite ver o fim da fila", async () => {
    const { db, calls, rows } = consulta();
    const page = await loadApprovalsData(db, ctx, [organizationId], { page: 3 });
    expect(page.unavailable).toBe(false);
    expect(page.total).toBe(101);
    expect(page.posts.map((p) => p.id)).toEqual([rows[351]!.id]);
    expect(calls).toEqual(["updated_at", "id",
      "status.in.(review,changes_requested),and(status.eq.approved,approval_required.eq.true)", "marketing_posts:range:100", "marketing_deliveries:range:0"]);
  });

  it("busca o ID solicitado além da página e mantém o filtro de empresa", async () => {
    const { db, rows } = consulta();
    const alvo = rows[350]!.id;
    const page = await loadApprovalsData(db, ctx, [organizationId], { postId: alvo });
    expect(page.posts[0]?.id).toBe(alvo);
    expect(page.posts).toHaveLength(51);
    const fora = await loadApprovalsData(db, ctx, [organizationId], { postId: rows[352]!.id });
    expect(fora.posts).toHaveLength(50);
    expect(fora.posts.every((p) => p.organizationId === organizationId)).toBe(true);
  });

  it("localiza uma peça na busca mesmo que esteja fora das 20 mais recentes", async () => {
    const { db } = consulta();
    const result = await loadPostsRecords(db, ctx, [organizationId], { limit: 20, search: "Peça 350" });
    expect(result.total).toBe(1);
    expect(result.posts[0]?.title).toBe("Peça 350");
  });

  it.each(["no_count", "error", "partial"])("sinaliza %s em vez de fila vazia", async (mode) => {
    const { db } = consulta(mode);
    const result = await loadApprovalsData(db, ctx, [organizationId]);
    expect(result.unavailable).toBe(true);
    expect(result.posts).toEqual([]);
  });
});
