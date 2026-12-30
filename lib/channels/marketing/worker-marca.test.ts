import type { SupabaseClient } from "@supabase/supabase-js";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { MediaInspectionError } from "./media-inspector";
import { runMarketingWorker } from "./worker";

const fake = vi.hoisted(() => ({ prepare: vi.fn(), dispatch: vi.fn() }));
vi.mock("@/lib/audit", () => ({ audit: vi.fn() }));
vi.mock("./account-metrics", () => ({ syncDailyMarketingAccountMetrics: vi.fn() }));
vi.mock("@/lib/marketing/queries", () => ({ getMarketingAnalyticsReport: vi.fn() }));
vi.mock("@/lib/marketing/external-links", () => ({ generateExternalToken: vi.fn(), hashExternalToken: vi.fn() }));
vi.mock("@/lib/marketing/drive", () => ({ syncDueMarketingDriveSources: vi.fn() }));
vi.mock("@/lib/email/roteador", () => ({ sendEmail: vi.fn(), emailConfigurado: vi.fn() }));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: vi.fn() }));
vi.mock("@/lib/webhooks/secrets", () => ({ decryptWebhookSecret: async () => "simulado" }));
vi.mock("./media-inspector", () => ({
  resolveMediaForDelivery: fake.prepare, MediaInspectionError: class extends Error { readonly code = "marketing_midia_invalida"; },
}));
vi.mock("./publisher", () => ({
  dispatchDelivery: fake.dispatch,
  recordSocialProviderOperationCost: vi.fn(),
  markDestinationPublishVerified: vi.fn(),
  PublishError: class extends Error {
    code: string;
    constructor(message: string, readonly outcome: string, options: { code: string }) {
      super(message);
      this.code = options.code;
    }
  },
}));

const brand = "b8251ef0-cafe-4088-8c29-30f28214698a";
const other = "b8251ef0-cafe-4088-8c29-30f28214698b";
const conn = "30d331bb-1aca-4904-baaa-e80caf599811";
const postMedia = { type: "image", asset_id: "fc3524ec-ce3e-45d1-a0fa-452ccc18bc9d" };
const custom = { type: "image", asset_id: "fc3524ec-ce3e-45d1-a0fa-452ccc18bc9e" };
const video = { type: "video", asset_id: "fc3524ec-ce3e-45d1-a0fa-452ccc18bc9f", cover_storage_path: "org/marketing/capa.jpg" };

function session(options: { changed?: boolean; override?: boolean; approved?: string; story?: "image" | "video" } = {}) {
  const target = {
    connection_id: conn, destination_id: "dest", provider: "zernio",
    platform: options.story ? "instagram" : "linkedin",
    ...(options.story ? { content_type: "story" } : {}),
  };
  const delivery = {
    id: "envio", organization_id: "org", post_id: "post", revision: 4, status: "sending",
    scheduled_by: "gestor", updated_at: "2026-12-20T12:00:00Z", claimed_from_status: "queued", ...target,
  };
  const payload = {
    title: "Publicação de teste", content: options.story ? "" : "Texto sintético", media_items: [options.story === "video" ? video : postMedia], targets: [target],
    brand_id: options.approved, target_overrides: options.override ? { dest: { media_items: [custom, video] } } : {},
  };
  const rows: Record<string, unknown> = {
    organizations: { status: "active" },
    marketing_versions: { payload },
    marketing_provider_connections: {
      id: conn, provider: target.provider, enabled: true, scope_mode: "all",
      connection_state: "account_connected", credential_encrypted: "simulado",
    },
    marketing_destination_grants: {
      id: "grant", connection_id: conn, organization_id: "org", enabled: true,
      destination_uuid: "d", remote_destination_id: target.destination_id, min_role: "manager",
    },
    user_organizations: { role: "manager" },
    marketing_remote_destinations: {
      id: "d", connection_id: conn, remote_destination_id: target.destination_id,
      provider: target.provider, network: target.platform, remote_status: "ACTIVE",
    },
    marketing_deliveries: delivery,
  };
  const saved: Record<string, unknown>[] = [];
  let reads = 0;
  const db = {
    rpc: async () => ({ data: [delivery], error: null }),
    from: (table: string) => {
      const q = {
        eq: () => q, lt: () => q, is: () => q, insert: vi.fn(), upsert: vi.fn(),
        or: () => q,
        limit: async () => {
          expect(table).toBe("marketing_delivery_attempts");
          return { data: [], error: null };
        },
        update: (value: Record<string, unknown>) => {
          if (table === "marketing_deliveries" && value.status !== "awaiting_reconciliation") saved.push(value);
          return q;
        },
        select: (fields: string) => ({
          ...q, data: fields === "id" ? [{ id: delivery.id }] : [], error: null,
        }),
        single: async () => ({ data: rows[table] ?? null, error: null }),
        maybeSingle: async () => {
          if (table === "marketing_posts") {
            const brand_id = ++reads === 2 && options.changed ? other : brand;
            return { data: { status: "scheduled", approved_revision: 4, revision: 4, brand_id }, error: null };
          }
          return { data: rows[table] ?? null, error: null };
        },
      };
      return q;
    },
  } as unknown as SupabaseClient;
  return { db, saved };
}

beforeEach(() => {
  vi.resetAllMocks();
  fake.prepare.mockImplementation(async (_db, _org, item) => ({
    type: item.type, url: "mídia simulada", coverUrl: null, altText: null,
    assetId: item.asset_id,
    ...(item.type === "image" ? { width: 1080, height: 1350, sizeBytes: 8_000_001, mimeType: "image/jpeg" } :
      { width: 1920, height: 1080, sizeBytes: 14_000_000, mimeType: "video/mp4" }),
  }));
  fake.dispatch.mockResolvedValue({ status: "published", remote_id: "recibo", permalink: null });
});

describe("marca vigente da postagem no processamento da fila", () => {
  it("exige que a foto seja conferida novamente após a reserva e recusa o Story antes do transporte", async () => {
    const { db, saved } = session({ story: "image" });
    fake.prepare.mockRejectedValueOnce(new MediaInspectionError("Use uma foto vertical de proporção 9:16 no Story."));
    await expect(runMarketingWorker(db, { skipMaintenance: true })).resolves.toMatchObject({ failed: 1 });
    expect(fake.prepare).toHaveBeenCalledExactlyOnceWith(db, "org", postMedia, brand, { medirStory: true });
    expect(fake.dispatch).not.toHaveBeenCalled();
    expect(saved[0]).toMatchObject({ status: "failed", error_code: "marketing_midia_invalida" });
  });

  it("preserva o Story de vídeo e a resolução normal da capa", async () => {
    const { db } = session({ story: "video" });
    await expect(runMarketingWorker(db, { skipMaintenance: true })).resolves.toMatchObject({ failed: 0 });
    expect(fake.prepare).toHaveBeenCalledExactlyOnceWith(db, "org", video, brand);
    expect(fake.dispatch).toHaveBeenCalledOnce();
  });

  it.each([false, true])("passa a marca para todos os arquivos efetivos, com substituição por destino %s", async (override) => {
    const { db, saved } = session({ override });
    await expect(runMarketingWorker(db, { skipMaintenance: true })).resolves.toMatchObject({ failed: 0 });
    const media = override ? [custom, video] : [postMedia];
    expect(fake.prepare.mock.calls).toEqual(media.map((item) => [db, "org", item, brand]));
    expect(fake.dispatch).toHaveBeenCalledTimes(1);
    // O conector do destino decide o limite. A fila transporta as medidas, a identidade e a ordem.
    expect(fake.dispatch.mock.calls[0]?.[3]).toEqual(media.map((item) => expect.objectContaining({
      assetId: item.asset_id,
      ...(item.type === "image" ? { width: 1080, height: 1350, sizeBytes: 8_000_001, mimeType: "image/jpeg" } :
        { width: 1920, height: 1080, sizeBytes: 14_000_000, mimeType: "video/mp4" }),
    })));
    expect(saved[0]).toMatchObject({ status: "published" });
  });

  it("rejeita uma marca de revisão divergente antes de preparar arquivos", async () => {
    const { db, saved } = session({ approved: other });
    await runMarketingWorker(db, { skipMaintenance: true });
    expect(fake.prepare).not.toHaveBeenCalled();
    expect(fake.dispatch).not.toHaveBeenCalled();
    expect(saved[0]).toMatchObject({ status: "failed", error_code: "marketing_revisao_desatualizada" });
  });

  it("interrompe a publicação se a marca mudou durante a assinatura", async () => {
    const { db, saved } = session({ approved: brand, changed: true });
    await runMarketingWorker(db, { skipMaintenance: true });
    expect(fake.prepare).toHaveBeenCalledTimes(1);
    expect(fake.dispatch).not.toHaveBeenCalled();
    expect(saved[0]).toMatchObject({ status: "failed", error_code: "marketing_revisao_desatualizada" });
  });

  it("não envia um lote parcial se falhar a validação de uma capa no segundo arquivo", async () => {
    const { db, saved } = session({ override: true });
    fake.prepare.mockResolvedValueOnce({ type: "image", url: "simulada" }).mockRejectedValueOnce(new Error("capa inválida"));
    await runMarketingWorker(db, { skipMaintenance: true });
    expect(fake.prepare).toHaveBeenCalledTimes(2);
    expect(fake.dispatch).not.toHaveBeenCalled();
    expect(saved[0]).toMatchObject({ status: "failed" });
  });
});
