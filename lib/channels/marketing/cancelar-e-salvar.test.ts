// @vitest-environment node
import type { SupabaseClient } from "@supabase/supabase-js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { destinoInstagramDeTeste } from "./fixtures/destino-instagram";
import { cancelarESalvarRascunho } from "./service";

const m = vi.hoisted(() => ({ audit: vi.fn(), drive: vi.fn(), foto: vi.fn(), rede: vi.fn() }));
vi.mock("@/lib/env", () => ({ env: { MARKETING_PUBLICATION_FLOW: "off" } }));
vi.mock("@/lib/audit", () => ({ audit: m.audit }));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: () => { throw new Error("Cliente externo inesperado"); } }));
vi.mock("@/lib/organizacao/operante", () => ({ assertOrgOperante: vi.fn() }));
vi.mock("@/lib/marketing/foto-da-biblioteca", () => ({ conferirFotoDaBiblioteca: m.foto }));
vi.mock("@/lib/marketing/drive", () => ({ readDriveAsset: m.drive }));

const org = "11111111-1111-4111-8111-111111111111";
const marca = "22222222-2222-4222-8222-222222222222";
const id = "33333333-3333-4333-8333-333333333333";
const alvo = destinoInstagramDeTeste("44444444-4444-4444-8444-444444444444", "perfil");
const ref1 = { type: "image", asset_id: "55555555-5555-4555-8555-555555555555", alt_text: "Capa", order: 0 };
const ref2 = { type: "image", asset_id: "66666666-6666-4666-8666-666666666666", alt_text: "Detalhe", order: 1 };
const video = { type: "video", asset_id: "77777777-7777-4777-8777-777777777777", drive_version: "v8" };
const conta = alvo.connection_id + ":" + alvo.destination_id;
const reserva = { expectedScheduledFor: "2099-04-30T11:30:00Z", expectedUpdatedAt: "2028-02-02T15:48:22.001310Z" };
const dueAt = "2099-04-24T18:45:00.411201+00:00";
const trecho = "Legenda de ensaio que não deve ir para o histórico de auditoria";
const payload = {
  entry_kind: "post", brand_id: marca, title: "Carrossel de ensaio", content: trecho,
  media_items: [ref1, ref2], targets: [{ ...alvo, content_type: "feed" }],
  target_overrides: { [conta]: { custom_title: "Da conta", custom_content: "", first_comment: "Amostra",
    media_items: [video], cover_timestamp_ms: 1000, youtube_visibility: "private", privacy_level: "SELF_ONLY" } },
  tags: ["HML, Marketing"], crosspost_policy: "explicit_only", approval_required: true,
  scheduled_timezone: "America/Sao_Paulo", scheduled_local_at: "2099-04-30T08:30", due_at: dueAt,
};
const pedido = { id, revision: 4, reserva, confirmCancel: true, payload } as const;

function banco(alteracao: Record<string, unknown> = {}, drive = true, habilitada = true) {
  const rpc = vi.fn(async (_nome: string, entrada: { p_payload: { draft: Record<string, unknown> } }) => {
    const draft = JSON.parse(JSON.stringify(entrada.p_payload.draft)) as Record<string, unknown>;
    return {
      data: { ...draft, id, organization_id: org, revision: 5, status: "draft", scheduled_for: null,
        approved_revision: null, approved_at: null, approved_by: null, updated_at: "2028-02-03T15:48:00+00:00", ...alteracao },
      error: null,
    };
  });
  function from(tabela: string) {
    const filtros: Record<string, unknown> = {};
    const query = {
      eq(k: string, v: unknown) { filtros[k] = v; return query; },
      is(k: string, v: unknown) { filtros[k] = v; return query; },
      select() { return query; },
      async maybeSingle() {
        if (tabela === "marketing_drive_sources" || tabela === "marketing_destination_grants") {
          expect(filtros.organization_id).toBe(org);
        }
        const linhas: Record<string, object | null> = {
          marketing_drive_sources: drive ? { organization_id: org } : null,
          marketing_destination_grants: {
            id, brand_id: marca, enabled: habilitada, min_role: "manager", allowed_user_ids: null,
            destination_uuid: id, connection_id: alvo.connection_id, remote_destination_id: alvo.destination_id,
          },
          marketing_provider_connections: {
            id: alvo.connection_id, provider: alvo.provider, enabled: true,
            scope_mode: "selected", allowed_organization_ids: [org], connection_state: "active",
          },
          marketing_remote_destinations: {
            id, provider: alvo.provider, network: "instagram", remote_status: "ACTIVE",
            account_type: "business", canonical_identity_key: "perfil",
          },
        };
        if (!(tabela in linhas)) throw new Error("Leitura não prevista");
        return { data: linhas[tabela], error: null };
      },
    };
    return query;
  }
  const db = { from, rpc } as unknown as SupabaseClient;
  return { actor: { db, organizationId: org, actorRole: "manager", actorUserId: id }, rpc };
}

beforeEach(() => {
  vi.resetAllMocks();
  m.drive.mockResolvedValue({ reviewStatus: "approved", version: "v8" });
  vi.stubGlobal("fetch", m.rede);
});
afterEach(() => {
  vi.unstubAllGlobals();
  expect(m.rede).not.toHaveBeenCalled();
});

describe("Recibo atômico de retirada da agenda e novo rascunho", () => {
  it("conserva carrossel, Drive, destino, legenda vazia e prazo. Registra as duas revisões sem efetuar envio", async () => {
    const { actor, rpc } = banco({ due_at: "2099-04-24T18:45:00.411201Z" });
    const salvo = await cancelarESalvarRascunho(actor, pedido);
    expect(salvo).toMatchObject({ status: "draft", revision: 5, scheduled_for: null, scheduled_local_at: null });
    expect(m.foto).toHaveBeenCalledTimes(2);
    expect(m.foto).toHaveBeenCalledWith(actor.db, org, ref2, marca);
    expect(m.drive).toHaveBeenCalledExactlyOnceWith(actor.db, org, video.asset_id);
    expect(rpc).toHaveBeenCalledExactlyOnceWith("fn_marketing_agendamento_condicional", {
      p_id: id, p_org: org, p_actor: id, p_revision: 4, p_command: "cancel_and_save", p_expected_status: "scheduled",
      p_scheduled_for: reserva.expectedScheduledFor, p_updated_at: reserva.expectedUpdatedAt,
      p_payload: { confirm_cancel: true, draft: expect.objectContaining({
        ...payload, scheduled_local_at: null, targets: [expect.objectContaining({ ...payload.targets[0], grant_id: id })],
      }) },
    });
    expect(m.audit).toHaveBeenCalledTimes(2);
    expect(m.audit).toHaveBeenNthCalledWith(1, expect.objectContaining({
      action: "marketing.post_cancelled", resourceId: id, organizationId: org,
      metadata: expect.objectContaining({ command: "cancel_and_save", revision: 4, status: "cancelled" }),
    }));
    expect(m.audit).toHaveBeenNthCalledWith(2, expect.objectContaining({
      action: "marketing.post_saved", resourceId: id, organizationId: org,
      metadata: expect.objectContaining({ command: "cancel_and_save", revision: 5, status: "draft" }),
    }));
    expect(JSON.stringify(m.audit.mock.calls)).not.toContain(trecho);
  });

  it("mantém referências do Estúdio, da biblioteca e de documentos sem mudar a origem", async () => {
    const { actor } = banco({}, false);
    const midias = [
      { type: "document", storage_path: org + "/marketing/documento.pdf", mime_type: "application/pdf" },
      { type: "video", estudio_export_ref: "amostra-qa", cover_storage_path: org + "/marketing/capa.jpg" },
      ref1,
    ];
    const salvo = await cancelarESalvarRascunho(actor, {
      ...pedido, payload: { ...payload, media_items: midias, targets: [], target_overrides: {} },
    });
    expect(salvo.media_items).toEqual(midias);
    expect(m.drive).not.toHaveBeenCalled();
  });

  it.each(["versão do Drive", "capa", "acesso à conta", "foto", "fuso"])(
    "protege a reserva antes do comando em caso de erro de %s", async (caso) => {
      const { actor, rpc } = banco({}, caso !== "capa", caso !== "acesso à conta");
      if (caso === "versão do Drive") m.drive.mockResolvedValue({ version: "v9", reviewStatus: "approved" });
      if (caso === "foto") m.foto.mockRejectedValue(new Error("Foto indisponível"));
      const alterado = { ...payload, ...(caso === "fuso" ? { scheduled_timezone: "Fuso/Ausente" } : {}),
        ...(caso === "capa" ? { media_items: [{ ...video, cover_storage_path: marca + "/capa.jpg" }] } : {}) };
      await expect(cancelarESalvarRascunho(actor, { ...pedido, payload: alterado })).rejects.toMatchObject({
        httpStatus: caso === "acesso à conta" ? 403 : 422,
      });
      expect(rpc).not.toHaveBeenCalled();
      expect(m.audit).not.toHaveBeenCalled();
    },
  );

  it.each([
    { media_items: [ref2, ref1] }, { target_overrides: {} }, { scheduled_for: reserva.expectedScheduledFor },
    { approved_revision: 4 }, { organization_id: marca }, { due_at: "2099-04-24T18:45:00.411202+00:00" },
    { revision: 4 }, { scheduled_local_at: "2099-04-30T08:30" },
  ])("não confirma um recibo divergente (%#)", async (alteracao) => {
    const { actor, rpc } = banco(alteracao);
    await expect(cancelarESalvarRascunho(actor, pedido)).rejects.toMatchObject({ httpStatus: 409 });
    expect(rpc).toHaveBeenCalledOnce();
    expect(m.audit).not.toHaveBeenCalled();
  });
});
