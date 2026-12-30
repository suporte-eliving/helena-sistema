import type { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { roleAtLeast } from "@/lib/auth/types";

const api = vi.hoisted(() => ({
  auth: vi.fn(),
  db: vi.fn(),
  sign: vi.fn(),
  list: vi.fn(),
  setup: vi.fn(),
  sync: vi.fn(),
  stream: vi.fn(),
  claim: vi.fn(),
  limit: vi.fn(),
  audit: vi.fn(),
}));
vi.mock("@/lib/auth/require-role", () => ({ requireRole: api.auth }));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: api.db }));
vi.mock("@/lib/impersonate/support", () => ({ requireSupportWrite: async () => null }));
vi.mock("@/lib/audit", () => ({ audit: api.audit }));
vi.mock("@/lib/env", () => ({ env: { INTERNAL_CRON_SECRET: "fixture" } }));
vi.mock("@/lib/ai/dispatcher/rate-limit", () => ({
  checkRateLimit: async () => ({ allowed: true }),
}));
vi.mock("@/lib/marketing/limite-publico", () => ({ limitarAcessoEditorial: api.limit }));
vi.mock("@/lib/marketing/drive-delivery", () => ({ verifyDriveDeliveryToken: api.claim }));
vi.mock("@/lib/marketing/drive-mode", () => ({}));
vi.mock("@/lib/messaging/media/url-de-midia-externa", () => ({}));
vi.mock("@/lib/marketing/drive", async () => {
  const { z } = await import("zod");
  return {
    driveIdSchema: z.string(),
    driveReviewSchema: z.enum(["pending", "approved", "rejected"]),
    listMarketingDriveWorkspace: api.list,
    setupMarketingDriveSource: api.setup,
    syncMarketingDriveSource: api.sync,
    streamDriveAsset: api.stream,
    MarketingDriveError: class extends Error {},
  };
});
vi.mock("@/lib/api/wrappers", () => ({
  ok: (data: unknown, options?: { headers?: HeadersInit }) =>
    Response.json({ data }, { headers: options?.headers }),
  fail: (code: string, _m: string, status: number) =>
    Response.json({ error: { code } }, { status }),
}));
vi.mock("@/app/app/marketing/_lib/context", () => ({}));
vi.mock("@/lib/plataformas-de-anuncio/credenciais-de-leitura", () => ({}));

import { GET as biblioteca, POST as cadastrar } from "./route";
import { marketingPostPayloadSchema, targetOverrideSchema } from "@/lib/channels/marketing/contracts";
import { GET as drive, POST as alterar } from "../drive/route";
import { GET as previa } from "../drive/[assetId]/preview/route";
import { GET as entrega } from "../drive/[assetId]/delivery/[token]/route";
import { loadMediaLibraryData } from "@/app/app/marketing/_lib/queries";

const org = "426307ad-2c67-4117-9496-3d5ee95d8a5c";
const outra = "95dabc49-d3f3-4325-93d4-a555165f9914";
const id = "4f307aa1-d9ee-4ecf-be90-d4c010e5d22d";
const version = "a".repeat(64);
const aprov = {
  id,
  version,
  reviewStatus: "approved",
  name: "Arquivo",
  previewUrl: "/previa",
  reviewNote: "interno",
  driveUrl: "reservado",
  reviewedAt: "ontem",
};
const arquivo = {
  id,
  source_kind: "upload",
  organization_id: org,
  storage_bucket: "whatsapp-media",
  storage_path: org + "/marketing/a.mp4",
  thumbnail_storage_path: outra + "/b.png",
  external_url: "http://localhost/video",
  thumbnail_url: "javascript:void(0)",
  metadata: { detalhe: "interno" },
  drive_review_note: "interno",
};
function req(query = "", body = {}) {
  return {
    headers: new Headers({ range: "bytes=0-9" }),
    nextUrl: new URL("https://teste.example/" + query),
    json: async () => body,
  } as NextRequest;
}
function sessao(role: "agent" | "manager" | "admin", suporte = false) {
  api.auth.mockImplementation((minimum: Parameters<typeof roleAtLeast>[1]) =>
    roleAtLeast(role, minimum)
      ? {
          ok: true,
          org: { orgId: org, role },
          user: {
            id,
            support: suporte ? { access_mode: "full" } : null,
            is_platform_admin: suporte,
          },
        }
      : { ok: false, response: new Response(null, { status: 403 }) },
  );
}
function banco(data: unknown[], error: unknown = null) {
  const q = {
    select: vi.fn().mockReturnThis(),
    eq: vi.fn().mockReturnThis(),
    neq: vi.fn().mockReturnThis(),
    is: vi.fn().mockReturnThis(),
    in: vi.fn().mockReturnThis(),
    order: vi.fn().mockReturnThis(),
    range: vi.fn().mockReturnThis(),
    data,
    error,
    count: data.length,
  };
  const db = {
    from: (table: string) => (table === "marketing_posts" ? { ...q, data: [] } : q),
    storage: { from: () => ({ createSignedUrl: api.sign }) },
  };
  api.db.mockReturnValue(db);
  return { db, q };
}
beforeEach(() => {
  vi.resetAllMocks();
  sessao("agent");
  banco([arquivo]);
  api.sign.mockResolvedValue({ data: { signedUrl: "/temporario" } });
  api.stream.mockImplementation(async () => new Response("ok", { status: 206 }));
  api.list.mockResolvedValue({
    settings: { connectionId: "interno" },
    files: [aprov, { ...aprov, reviewStatus: "pending" }],
    nextCursor: null,
  });
});

describe("Referências de fotos externas", () => {
  const url = "https://midia.invalid/ensaio.jpg";
  const imagem = { source_kind: "external_https", media_type: "image", title: "Foto", mime_type: "image/jpeg", external_url: url };

  function aceita(midia: unknown) {
    return marketingPostPayloadSchema.safeParse({ title: "Teste", media_items: [midia] }).success;
  }

  it.each([{ width: 1080 }, { height: 1920 }, { width: 1, height: 32769 }, { width: 32769, height: 1 }])(
    "rejeita medidas inválidas no cadastro e na postagem %j", async (medidas) => {
      const res = await cadastrar(req("", { ...imagem, ...medidas }));
      expect(res.status).toBe(422);
      expect((await res.json()).error.code).toBe("marketing_midia_invalida");
      expect(aceita({ type: "image", url, ...medidas })).toBe(false);
      expect(api.auth).not.toHaveBeenCalled();
      expect(api.db).not.toHaveBeenCalled();
    },
  );

  it.each([{}, { width: 1080, height: 1920 }, { width: 32768, height: 32768 }])(
    "aceita links sem medidas ou com medidas em par %j", async (medidas) => {
      api.auth.mockResolvedValueOnce({ ok: false, response: new Response(null, { status: 401 }) });
      expect((await cadastrar(req("", { ...imagem, ...medidas }))).status).toBe(401);
      expect(api.auth).toHaveBeenCalledOnce();
      expect(aceita({ type: "image", url, ...medidas })).toBe(true);
      expect(api.db).not.toHaveBeenCalled();
    },
  );

  it("abre uma variação antiga para correção e exige as duas medidas ao gravar", () => {
    const variacao = { media_items: [{ type: "image", url, width: 720 }] };
    expect(targetOverrideSchema.safeParse(variacao).success).toBe(true);
    const campos = { title: "Aviso", content: "Exemplo", target_overrides: { conta: variacao } };
    expect(marketingPostPayloadSchema.safeParse(campos).success).toBe(false);
    expect(marketingPostPayloadSchema.safeParse({
      ...campos,
      target_overrides: { conta: { media_items: [{ type: "image", url, width: 720, height: 1280 }] } },
    }).success).toBe(true);
  });

  it("preserva metadados parciais quando a mídia é vídeo ou um arquivo privado", () => {
    expect(aceita({ type: "video", url: "https://midia.invalid/a.mp4", width: 720 })).toBe(true);
    expect(aceita({ type: "image", asset_id: id, width: 720 })).toBe(true);
  });
});

describe("escopo da biblioteca e do Drive", () => {
  it("não abre a biblioteca de gestão nem a lista de pendências para atendente", async () => {
    expect((await biblioteca(req())).status).toBe(403);
    expect((await drive(req("?status=pending"))).status).toBe(403);
    expect(api.db).not.toHaveBeenCalled();
  });
  it("preserva o uso aprovado sem entregar dados de gestão, conexão ou links diretos", async () => {
    const r = await drive(req("?status=approved"));
    expect(r.status).toBe(200);
    expect(api.list).toHaveBeenCalledWith(
      expect.anything(),
      org,
      expect.objectContaining({ approvedOnly: true }),
    );
    expect((await r.json()).data).toEqual({
      settings: null,
      files: [{ id, version, name: "Arquivo", reviewStatus: "approved", previewUrl: "/previa" }],
      nextCursor: null,
    });
  });
  it("mantém as informações de conferência para o gestor", async () => {
    sessao("manager");
    const r = await drive(req());
    expect((await r.json()).data.settings).toEqual({ connectionId: "interno" });
  });
  it("troca da empresa recusa antes de carregar o provedor", async () => {
    expect((await drive(req("?approvedOnly=true&organizationId=" + outra))).status).toBe(409);
    expect(api.db).not.toHaveBeenCalled();
  });
  it.each(["manager", "agent"] as const)(
    "prévia para %s exige a versão e o nível de aprovação adequado",
    async (role) => {
      sessao(role);
      const params = Promise.resolve({ assetId: id });
      expect((await previa(req(), { params })).status).toBe(422);
      expect(api.stream).not.toHaveBeenCalled();
      expect((await previa(req("?version=" + version), { params })).status).toBe(206);
      expect(api.stream).toHaveBeenCalledWith(expect.anything(), org, id, {
        range: "bytes=0-9",
        expectedVersion: version,
        requireApproved: role === "agent",
      });
    },
  );
  it("nega alteração de conexão no suporte completo e mantém a sincronização operacional", async () => {
    sessao("admin", true);
    expect(
      (
        await alterar(
          req("", {
            organizationId: org,
            action: "setup",
            folderId: "a",
            connectionId: id,
            remoteConnectionId: "b",
          }),
        )
      ).status,
    ).toBe(403);
    expect(api.setup).not.toHaveBeenCalled();
    expect(api.audit).not.toHaveBeenCalled();
    api.sync.mockResolvedValue({ processed: 0 });
    expect((await alterar(req("", { organizationId: org, action: "sync" }))).status).toBe(200);
    expect(api.sync).toHaveBeenCalledWith(expect.anything(), org, { manual: true });
  });
});
describe("acesso público por entrega assinada", () => {
  const params = Promise.resolve({ assetId: id, token: "fixture" });
  it("recusa limite, comprovante inválido ou de outro vídeo antes do cliente administrativo", async () => {
    api.limit.mockResolvedValueOnce(new Response(null, { status: 429 }));
    expect((await entrega(req(), { params })).status).toBe(429);
    expect(api.claim).not.toHaveBeenCalled();
    api.claim.mockReturnValueOnce(null).mockReturnValueOnce({ org, asset: outra, version });
    expect((await entrega(req(), { params })).status).toBe(404);
    expect((await entrega(req(), { params })).status).toBe(404);
    expect(api.db).not.toHaveBeenCalled();
  });
  it("usa empresa e versão do comprovante, exige aprovação e não expõe o motivo de recusa", async () => {
    api.claim.mockReturnValue({ org, asset: id, version });
    expect((await entrega(req("?organizationId=" + outra), { params })).status).toBe(206);
    expect(api.stream).toHaveBeenCalledWith(expect.anything(), org, id, {
      expectedVersion: version,
      requireApproved: true,
      range: "bytes=0-9",
    });
    api.stream.mockRejectedValueOnce(new Error("interno"));
    const r = await entrega(req(), { params });
    expect(r.status).toBe(404);
    expect(await r.text()).not.toContain("interno");
  });
});

describe("prévia da biblioteca na tela e na API", () => {
  const ctx = {
    activeOrg: { id: org },
    eligibleOrgs: [{ id: org }],
    consolidatedMode: false,
    selectedBrandId: null,
    brands: [],
  } as unknown as Parameters<typeof loadMediaLibraryData>[1];
  const rows = [
    arquivo,
    { ...arquivo, id: "bucket", storage_bucket: "outro" },
    { ...arquivo, id: "path", storage_path: outra + "/a.mp4" },
    { ...arquivo, id: "malformado", storage_path: org + "/../a.mp4" },
    {
      ...arquivo,
      id: "externo",
      external_url: "https://cdn.example/ok.mp4",
      thumbnail_url: "https://cdn.example/capa.png",
    },
    { ...arquivo, id: "excluido", archived_at: "ontem" },
    { ...arquivo, id: "reservado", source_kind: "google_drive" },
    { ...arquivo, id: "outra", organization_id: outra, storage_path: outra + "/a.mp4" },
  ];
  it("limita leitura à empresa ativa, sem importar URLs inválidas ou metadados livres", async () => {
    sessao("manager");
    const { q } = banco(rows);
    const r = await biblioteca(req());
    expect(r.status).toBe(200);
    expect(r.headers.get("cache-control")).toBe("private, no-store");
    const items = (await r.json()).data;
    expect(q.eq).toHaveBeenCalledWith("organization_id", org);
    expect(q.neq).toHaveBeenCalledWith("source_kind", "google_drive");
    expect(items).toHaveLength(5);
    expect(items[0]).toMatchObject({
      id,
      preview_url: "/temporario",
      external_url: null,
      thumbnail_url: null,
      thumbnail_storage_path: null,
    });
    expect(JSON.stringify(items)).not.toContain("interno");
    expect(JSON.stringify(items)).not.toContain(outra);
    expect(
      items.slice(1, 4).map((item: { preview_url: string | null }) => item.preview_url),
    ).toEqual([null, null, null]);
    expect(items[4].preview_url).toBe("https://cdn.example/ok.mp4");
    expect(api.sign).toHaveBeenCalledTimes(1);
    expect(api.sign).toHaveBeenCalledWith(arquivo.storage_path, 3600);
  });
  it("biblioteca do painel usa os mesmos critérios sem ampliar o escopo consolidado", async () => {
    const { db, q } = banco(rows);
    const { assets } = await loadMediaLibraryData(
      db as unknown as Parameters<typeof loadMediaLibraryData>[0],
      ctx,
      [org, outra],
    );
    expect(q.in).toHaveBeenCalledWith("organization_id", [org]);
    expect(assets).toHaveLength(5);
    expect(assets[0]).toMatchObject({
      publicUrl: null,
      resolvedPreviewUrl: "/temporario",
      coverUrl: null,
    });
    expect(assets[4]).toMatchObject({
      publicUrl: "https://cdn.example/ok.mp4",
      coverUrl: "https://cdn.example/capa.png",
    });
    expect(JSON.stringify(assets)).not.toContain(outra);
    expect(api.sign).toHaveBeenCalledTimes(1);
  });
  it("não reporta biblioteca vazia quando a leitura falha", async () => {
    sessao("manager");
    const { db } = banco([], new Error("interno"));
    await expect(
      loadMediaLibraryData(db as unknown as Parameters<typeof loadMediaLibraryData>[0], ctx, [org]),
    ).rejects.toThrow("biblioteca");
    expect((await biblioteca(req())).status).toBe(500);
    expect(api.sign).not.toHaveBeenCalled();
  });
  it("assinatura com erro não fornece a URL, nem apaga o restante da listagem", async () => {
    sessao("manager");
    banco(rows);
    api.sign.mockResolvedValue({ data: { signedUrl: "/invalida" }, error: new Error("interno") });
    const r = await biblioteca(req());
    const items = (await r.json()).data;
    expect(items).toHaveLength(5);
    expect(items[0].preview_url).toBeNull();
    expect(items[4].preview_url).toBe("https://cdn.example/ok.mp4");
  });
});
