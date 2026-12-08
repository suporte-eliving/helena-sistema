import { describe, expect, it } from "vitest";

import {
  computeSyncHash,
  newLauncherConfigPatchSchema,
  newLauncherWebhookEventSchema,
  normalizePhoneDigits,
  signSyncPayload,
  stageSlugPorVencimento,
  SYNC_HEADER_DELIVERY,
  SYNC_HEADER_ORIGIN,
  SYNC_HEADER_SIGNATURE,
  SYNC_HEADER_TIMESTAMP,
  verifySyncSignature,
} from "./protocol";

describe("newlauncher protocol — HMAC e anti-replay", () => {
  const SECRET = "segredo-compartilhado-super-forte-123456";
  const RAW_BODY = JSON.stringify({ event: "sync.ping", timestamp: "2026-12-07T18:00:00Z" });
  const DELIVERY = "550e8400-e29b-41d4-a716-446655440000";
  const NOW = 1_796_666_400;

  it("gera assinatura t=<ts>,v1=<hex> e valida com sucesso dentro da janela", () => {
    const signature = signSyncPayload(SECRET, NOW, DELIVERY, RAW_BODY);
    expect(signature).toMatch(/^t=\d+,v1=[0-9a-f]{64}$/);

    const headers = new Headers({
      [SYNC_HEADER_ORIGIN]: "newlauncher",
      [SYNC_HEADER_DELIVERY]: DELIVERY,
      [SYNC_HEADER_TIMESTAMP]: String(NOW),
      [SYNC_HEADER_SIGNATURE]: signature,
    });

    const res = verifySyncSignature(SECRET, headers, RAW_BODY, NOW + 120);
    expect(res).toEqual({ ok: true, deliveryId: DELIVERY, timestamp: NOW });
  });

  it("rejeita payload adulterado ou segredo diferente", () => {
    const signature = signSyncPayload(SECRET, NOW, DELIVERY, RAW_BODY);
    const headers = {
      [SYNC_HEADER_DELIVERY]: DELIVERY,
      [SYNC_HEADER_TIMESTAMP]: String(NOW),
      [SYNC_HEADER_SIGNATURE]: signature,
    };

    expect(verifySyncSignature(SECRET, headers, `${RAW_BODY} `, NOW)).toEqual({
      ok: false,
      reason: "signature_mismatch",
    });
    expect(verifySyncSignature("outro-segredo-diferente-1234", headers, RAW_BODY, NOW)).toEqual({
      ok: false,
      reason: "signature_mismatch",
    });
  });

  it("rejeita replay fora da janela de 300 segundos (passado ou futuro)", () => {
    const signature = signSyncPayload(SECRET, NOW, DELIVERY, RAW_BODY);
    const headers = {
      [SYNC_HEADER_DELIVERY]: DELIVERY,
      [SYNC_HEADER_TIMESTAMP]: String(NOW),
      [SYNC_HEADER_SIGNATURE]: signature,
    };

    expect(verifySyncSignature(SECRET, headers, RAW_BODY, NOW + 301)).toEqual({
      ok: false,
      reason: "timestamp_out_of_window",
    });
    expect(verifySyncSignature(SECRET, headers, RAW_BODY, NOW - 301)).toEqual({
      ok: false,
      reason: "timestamp_out_of_window",
    });
    expect(verifySyncSignature(SECRET, headers, RAW_BODY, NOW + 300).ok).toBe(true);
  });

  it("rejeita cabeçalho X-Sync-Timestamp divergente do timestamp da assinatura", () => {
    const signature = signSyncPayload(SECRET, NOW, DELIVERY, RAW_BODY);
    const res = verifySyncSignature(
      SECRET,
      {
        [SYNC_HEADER_DELIVERY]: DELIVERY,
        [SYNC_HEADER_TIMESTAMP]: String(NOW + 10),
        [SYNC_HEADER_SIGNATURE]: signature,
      },
      RAW_BODY,
      NOW,
    );
    expect(res).toEqual({ ok: false, reason: "timestamp_mismatch" });
  });
});

describe("newlauncher protocol — computeSyncHash", () => {
  it("normaliza telefone, e-mail, preço 2 casas, data YYYY-MM-DD e espaços de forma determinística", () => {
    const h1 = computeSyncHash({
      name: "  João da Silva  ",
      phone: "+55 (11) 98765-4321",
      email: "  JOAO@Example.COM ",
      status: "active",
      tv_username: "  joaotv01 ",
      tv_password: "secret",
      monthly_price_brl: 35,
      next_due_date: "2026-12-20T15:30:00.000Z",
      notes: "  Paga via PIX  ",
    });

    const h2 = computeSyncHash({
      name: "João da Silva",
      phone: "5511987654321",
      email: "joao@example.com",
      status: "ACTIVE",
      tv_username: "joaotv01",
      tv_password: "secret",
      monthly_price_brl: "35.00",
      next_due_date: "2026-12-20",
      notes: "Paga via PIX",
    });

    expect(h1).toBe(h2);
    expect(h1).toMatch(/^[0-9a-f]{64}$/);
  });

  it("altera o hash quando qualquer campo relevante muda", () => {
    const base = {
      name: "Maria",
      phone: "5511999990000",
      email: "maria@example.com",
      status: "ACTIVE",
      tv_username: "maria01",
      tv_password: "123",
      monthly_price_brl: 40,
      next_due_date: "2026-12-25",
      notes: "",
    };
    const hBase = computeSyncHash(base);
    expect(computeSyncHash({ ...base, next_due_date: "2027-01-25" })).not.toBe(hBase);
    expect(computeSyncHash({ ...base, monthly_price_brl: 45 })).not.toBe(hBase);
    expect(normalizePhoneDigits("+55 (11) 99999-0000")).toBe("5511999990000");
  });
});

describe("newlauncher protocol — stageSlugPorVencimento", () => {
  const REF = new Date("2026-12-10T12:00:00Z");

  it("classifica todas as faixas de vencimento e status corretamente", () => {
    expect(stageSlugPorVencimento("SUSPENDED", "2026-12-30", REF)).toBe("cancelado");
    expect(stageSlugPorVencimento("ARCHIVED", null, REF)).toBe("cancelado");
    expect(stageSlugPorVencimento("ACTIVE", "2026-12-09", REF)).toBe("vencido");
    expect(stageSlugPorVencimento("ACTIVE", "2026-12-10", REF)).toBe("vence-hoje-3-dias");
    expect(stageSlugPorVencimento("ACTIVE", "2026-12-13", REF)).toBe("vence-hoje-3-dias");
    expect(stageSlugPorVencimento("ACTIVE", "2026-12-14", REF)).toBe("vence-4-7-dias");
    expect(stageSlugPorVencimento("ACTIVE", "2026-12-17", REF)).toBe("vence-4-7-dias");
    expect(stageSlugPorVencimento("ACTIVE", "2026-12-18", REF)).toBe("vence-8-15-dias");
    expect(stageSlugPorVencimento("ACTIVE", "2026-12-25", REF)).toBe("vence-8-15-dias");
    expect(stageSlugPorVencimento("ACTIVE", "2026-12-26", REF)).toBe("ativo-16-mais-dias");
    expect(stageSlugPorVencimento("ACTIVE", null, REF)).toBeNull();
  });
});

describe("newlauncher protocol — schemas Zod", () => {
  it("aceita customer.unlinked e customer.deleted", () => {
    const unlinked = newLauncherWebhookEventSchema.safeParse({
      event: "customer.unlinked",
      customer_id: "cust-123",
      tv_username: "topflix_74",
    });
    expect(unlinked.success).toBe(true);

    const deleted = newLauncherWebhookEventSchema.safeParse({
      event: "customer.deleted",
      customer: { id: "cust-123", tv_username: "topflix_74" },
    });
    expect(deleted.success).toBe(true);
  });

  it("aceita lock_tv_on_cancel no schema de patch de configuração", () => {
    const parsed = newLauncherConfigPatchSchema.safeParse({
      enabled: true,
      base_url: "https://painel.example.com",
      tenant_slug: "topflix",
      lock_tv_on_cancel: false,
    });
    expect(parsed.success).toBe(true);
  });
});
