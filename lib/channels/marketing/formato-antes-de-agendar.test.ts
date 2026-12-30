// @vitest-environment node
import type { SupabaseClient } from "@supabase/supabase-js";
import { afterEach, describe, expect, it, vi } from "vitest";
import { destinoInstagramDeTeste } from "./fixtures/destino-instagram";
import { approveMarketingPost, rescheduleMarketingPost, retryMarketingPost, saveMarketingPost, scheduleMarketingPost } from "./service";

vi.mock("@/lib/env", () => ({ env: { MARKETING_PUBLICATION_FLOW: "editorial" } }));
vi.mock("@/lib/audit", () => ({ audit: vi.fn() }));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: () => { throw new Error("Cliente externo inesperado"); } }));
vi.mock("@/lib/organizacao/operante", () => ({ assertOrgOperante: vi.fn() }));

const org = "11111111-1111-4111-8111-111111111111";
const marca = "22222222-2222-4222-8222-222222222222";
const id = "33333333-3333-4333-8333-333333333333";
const alvo = destinoInstagramDeTeste("44444444-4444-4444-8444-444444444444", "perfil");
const ref = { type: "image", asset_id: "55555555-5555-4555-8555-555555555555" };
const post = {
  title: "Ensaio", content: "Uma legenda", targets: [alvo], media_items: [ref],
  brand_id: marca, id, revision: 4, approved_revision: 4, organization_id: org,
  updated_at: "2027-01-11T09:52:00.002001Z",
};
const foto = {
  id: ref.asset_id, organization_id: org, brand_id: marca, archived_at: null, source_kind: "upload",
  media_type: "image", mime_type: "image/jpeg", width: 1080, height: 1350, size_bytes: 8_000_000,
  storage_bucket: "whatsapp-media", storage_path: org + "/marketing/original.jpg",
};
const reserva = { expectedScheduledFor: "2099-11-30T12:00:00Z", expectedUpdatedAt: "2027-01-11T09:52:00.001999Z" };
const comando = { id, revision: 4, reserva, scheduledFor: "2099-12-03T10:00:00Z", scheduledTimezone: "UTC" };

const vertical = Buffer.from("ffd8ffc0000b080780043801011100ffda0008010100003f0001ffd9", "hex");

function banco(edicao: object = {}, ativo: object | null = foto, bytes = vertical) {
  const leituras: Record<string, unknown>[] = [];
  const rpc = vi.fn(async (): Promise<{ data: unknown }> => ({ data: { ...post, status: "scheduled", scheduled_for: comando.scheduledFor } }));
  function from(tabela: string) {
    const filtros: Record<string, unknown> = {};
    const query = {
      eq(k: string, v: unknown) { filtros[k] = v; return query; },
      is(k: string, v: unknown) { filtros[k] = v; return query; },
      select() { return query; },
      async maybeSingle() {
        const linhas: Record<string, object | null> = {
          marketing_posts: { ...post, ...edicao },
          marketing_brands: { id: marca, organization_id: org, require_approval: false },
          marketing_media_assets: ativo, marketing_drive_sources: null,
          marketing_destination_grants: {
            id: id, brand_id: marca, enabled: true, min_role: "manager", allowed_user_ids: null,
            destination_uuid: id, connection_id: alvo.connection_id, remote_destination_id: filtros.remote_destination_id,
          },
          marketing_provider_connections: {
            id: alvo.connection_id, provider: alvo.provider, enabled: true,
            scope_mode: "selected", allowed_organization_ids: [org], connection_state: "active",
          },
          marketing_remote_destinations: {
            id, provider: alvo.provider, network: "instagram", remote_status: "ACTIVE",
            account_type: "business", canonical_identity_key: "perfil-" + String(filtros.remote_destination_id),
          },
        };
        if (!(tabela in linhas)) throw new Error("Leitura não prevista");
        if (tabela === "marketing_media_assets") leituras.push(filtros);
        return { data: linhas[tabela], error: null };
      },
    };
    return query;
  }
  const download = vi.fn(() => ({
    asStream: async () => ({
      error: null, data: new ReadableStream<Uint8Array>({
        start(controller) { controller.enqueue(bytes); controller.close(); },
      }),
    }),
  }));
  const db = { from, rpc, storage: { from: () => ({ download }) } } as unknown as SupabaseClient;
  return { download, actor: { db, organizationId: org, actorRole: "manager", actorUserId: id }, rpc, leituras };
}

afterEach(() => vi.unstubAllGlobals());

describe("Fotos de Instagram antes da reserva editorial", () => {
  it.each([
    { caso: "Story com legenda", dados: { targets: [{ ...alvo, content_type: "story" }] } },
    { caso: "Story com comentário", dados: { content: "", targets: [{ ...alvo, content_type: "story" }],
      target_overrides: { perfil: { first_comment: "Olá" } } } },
    { caso: "Story com carrossel", dados: { content: "", media_items: [ref, ref], targets: [{ ...alvo, content_type: "story" }] } },
    { caso: "Reel só de foto", dados: { targets: [{ ...alvo, content_type: "reel" }] } },
    { caso: "origens conflitantes", dados: { media_items: [{ ...ref, storage_path: foto.storage_path }] } },
    { caso: "segunda conta incompatível", dados: { targets: [alvo, { ...alvo, destination_id: "perfil2", content_type: "story" }] } },
  ])("bloqueia $caso sem reservar nem transmitir", async ({ dados }) => {
    const rede = vi.fn();
    vi.stubGlobal("fetch", rede);
    const { actor, rpc } = banco(dados);
    await expect(approveMarketingPost(actor, comando)).rejects.toMatchObject({ httpStatus: 422, code: "marketing_formato_incompativel" });
    await expect(scheduleMarketingPost(actor, comando)).rejects.toMatchObject({ httpStatus: 422 });
    expect(rpc).not.toHaveBeenCalled();
    expect(rede).not.toHaveBeenCalled();
  });

  it.each([
    null, { ...foto, organization_id: id }, { ...foto, brand_id: id }, { ...foto, archived_at: "2026-12-30" },
    { ...foto, mime_type: "image/webp" }, { ...foto, width: 3000 }, { ...foto, size_bytes: 8_000_001 },
  ])("impede um arquivo indisponível ou incompatível %#", async (ativo) => {
    const { actor, rpc, leituras } = banco({}, ativo);
    await expect(scheduleMarketingPost(actor, comando)).rejects.toMatchObject({ httpStatus: 422 });
    expect(leituras).toEqual([{ organization_id: org, archived_at: null, id: ref.asset_id }]);
    expect(rpc).not.toHaveBeenCalled();
  });

  it.each([
    foto, { ...foto, mime_type: "image/png", storage_path: org + "/marketing/convertida.png", brand_id: null },
    { ...foto, size_bytes: null, width: null, height: null, storage_path: org + "/marketing/convertida.jpeg" },
  ])("preserva JPEG ou PNG de Feed sem exigir metadados opcionais %#", async (ativo) => {
    const { actor, rpc } = banco({}, ativo);
    await scheduleMarketingPost(actor, comando);
    expect(rpc).toHaveBeenCalledOnce();
  });

  it("inclui a versão integral e os segundos no reagendamento", async () => {
    const { actor, rpc } = banco();
    const novo = "2099-12-03T10:00:07Z";
    rpc.mockResolvedValue({ data: { ...post, status: "scheduled", scheduled_for: novo } });
    await rescheduleMarketingPost(actor, { ...comando, scheduledFor: novo });
    expect(rpc).toHaveBeenCalledExactlyOnceWith("fn_marketing_agendamento_condicional", {
      p_id: id, p_actor: id, p_org: org, p_revision: 4, p_command: "reschedule",
      p_scheduled_for: reserva.expectedScheduledFor, p_updated_at: reserva.expectedUpdatedAt,
      p_expected_status: "scheduled",
      p_payload: { scheduled_for: "2099-12-03T10:00:07.000Z", scheduled_timezone: "UTC", scheduled_local_at: "2099-12-03T10:00:07" },
    });
  });

  it.each([null, { ...post, status: "scheduled", scheduled_for: "2099-12-04T10:00:00Z" }])(
    "não confirma reserva nem reagendamento de foto sem recibo correto no serviço %#", async (data) => {
      const { actor, rpc } = banco();
      rpc.mockResolvedValue({ data });
      for (const reservar of [scheduleMarketingPost, rescheduleMarketingPost]) {
        await expect(reservar(actor, comando)).rejects.toMatchObject({ code: "state_conflict", httpStatus: 409 });
      }
      expect(rpc).toHaveBeenCalledTimes(2);
    },
  );

  it("não reserva nem aprova um Story quadrado ainda que o cadastro declare 9:16", async () => {
    const rede = vi.fn();
    vi.stubGlobal("fetch", rede);
    const bytes = Buffer.from(vertical);
    bytes.writeUInt16BE(1080, 7);
    const { actor, rpc, download } = banco({
      content: "", targets: [{ ...alvo, content_type: "story" }],
    }, { ...foto, height: 1920, size_bytes: bytes.length, sha256_hash: null }, bytes);
    for (const operacao of [approveMarketingPost, scheduleMarketingPost, rescheduleMarketingPost]) {
      await expect(operacao(actor, comando)).rejects.toMatchObject({
        httpStatus: 422, code: "marketing_formato_incompativel", message: expect.stringContaining("9:16"),
      });
    }
    expect(download).toHaveBeenCalledTimes(3);
    expect(rpc).not.toHaveBeenCalled();
    expect(rede).not.toHaveBeenCalled();
  });

  it("não infere dimensões da URL e aceita um link 9:16 declarado sem buscar o endereço", async () => {
    const rede = vi.fn();
    vi.stubGlobal("fetch", rede);
    const link = { type: "image", mime_type: "image/jpeg", url: "https://foto.invalid/story.jpg" };
    const imagem = { content: "", media_items: [link], targets: [{ ...alvo, content_type: "story" }] };
    const sem = banco(imagem);
    await expect(scheduleMarketingPost(sem.actor, comando)).rejects.toMatchObject({ httpStatus: 422 });
    expect(sem.rpc).not.toHaveBeenCalled();
    const com = banco({ ...imagem, media_items: [{ ...link, width: 1080, height: 1920 }] });
    await scheduleMarketingPost(com.actor, comando);
    expect(com.rpc).toHaveBeenCalledOnce();
    expect(com.download).not.toHaveBeenCalled();
    expect(rede).not.toHaveBeenCalled();
  });

  it("confere a foto da variação de Story e preserva a legenda vazia sem mudar o conteúdo mestre", async () => {
    const { actor, rpc, leituras } = banco({
      media_items: [{ ...ref, asset_id: id }], targets: [{ ...alvo, content_type: "story" }],
      target_overrides: { [alvo.connection_id + ":perfil"]: { media_items: [ref], custom_content: "" } },
    }, { ...foto, height: 1920, size_bytes: vertical.length, sha256_hash: null });
    await scheduleMarketingPost(actor, comando);
    expect(leituras).toEqual([{ organization_id: org, archived_at: null, id: ref.asset_id }]);
    expect(rpc).toHaveBeenCalledOnce();
  });

  it.each(["story", "reel"])("não aprova nem reserva carrossel misto em %s", async (tipo) => {
    const { actor, rpc } = banco({
      targets: [{ ...alvo, content_type: tipo }], content: "",
      media_items: [ref, { type: "video", asset_id: id }],
    });
    await expect(approveMarketingPost(actor, comando)).rejects.toMatchObject({ httpStatus: 422 });
    await expect(scheduleMarketingPost(actor, comando)).rejects.toMatchObject({ httpStatus: 422 });
    expect(rpc).not.toHaveBeenCalled();
  });

  it.each([foto, { ...foto, brand_id: id }, { ...foto, organization_id: id }, { ...foto, size_bytes: 8_000_001 }])(
    "confere a foto do carrossel da conta mesmo com vídeo mestre %#", async (ativo) => {
      const video = { type: "video", asset_id: id };
      const { actor, rpc, leituras } = banco({
        media_items: [video],
        target_overrides: { [alvo.connection_id + ":perfil"]: { media_items: [video, ref] } },
      }, ativo);
      if (ativo === foto) {
        await scheduleMarketingPost(actor, comando);
        expect(rpc).toHaveBeenCalledOnce();
      } else {
        await expect(scheduleMarketingPost(actor, comando)).rejects.toMatchObject({ httpStatus: 422 });
        expect(rpc).not.toHaveBeenCalled();
      }
      expect(leituras).toEqual([{ organization_id: org, archived_at: null, id: ref.asset_id }]);
    },
  );

  it("não aplica o requisito de foto ao Reel com vídeo", async () => {
    const { actor, rpc, leituras } = banco({ media_items: [{ ...ref, type: "video" }],
      targets: [{ ...alvo, content_type: "reel" }] });
    await scheduleMarketingPost(actor, comando);
    expect(leituras).toHaveLength(0);
    expect(rpc).toHaveBeenCalledOnce();
  });

  it("preserva rascunho incompleto e retomada para conciliação", async () => {
    const incompleto = { ...post, targets: [{ ...alvo, content_type: "story" }] };
    const { actor, rpc, leituras } = banco(incompleto, null);
    await saveMarketingPost(actor, { id, revision: 4, payload: incompleto });
    await retryMarketingPost(actor, comando);
    expect(leituras).toHaveLength(0);
    expect(rpc).toHaveBeenCalledTimes(2);
  });
});
