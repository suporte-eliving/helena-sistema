import { graphVersion } from "@/lib/graph-version";
import { createHmac } from "node:crypto";
import type { SupabaseClient } from "@supabase/supabase-js";
import { afterEach, describe, expect, it, vi } from "vitest";

import { getMarketingOperationalHealth } from "./diagnostics";
import {
  computeAspectRatioLabel,
  inspectMediaBuffer,
  MediaInspectionError,
  validateExternalMediaUrl,
} from "./media-inspector";
import {
  dispatchDelivery,
  escapeLinkedInLittleText,
  normalizeZernio,
  resolveMatonConnectionTarget,
  PublishError,
} from "./publisher";
import {
  canTransitionDeliveryStatusFromWebhook,
  processMarketingProviderWebhook,
  verifyMarketingWebhookSignature,
} from "./webhooks";
import {
  hasConfirmationTimedOut,
  revalidateDeliveryAccessBeforeDispatch,
  runMarketingWorker,
} from "./worker";
import {
  inspectCrosspostPolicy,
  resolveScheduledTimeToUtc,
  validateDeliveryFormat,
  type Delivery,
  type MarketingDraft,
} from "./workflow-model";

vi.mock("@/lib/audit", () => ({
  audit: vi.fn().mockResolvedValue(undefined),
}));

vi.mock("@/lib/webhooks/secrets", () => ({
  decryptWebhookSecret: vi.fn(async (_db: unknown, cipher: string) =>
    cipher === "enc:valid-key" ? "plain-api-key" : null,
  ),
}));

afterEach(() => {
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

// ============================================================================
// GERADORES SINTÉTICOS DE BUFFERS BINÁRIOS REAIS (MAGIC BYTES + ÁTOMOS)
// ============================================================================
function buildValidPngBuffer(width: number, height: number): Buffer {
  const buf = Buffer.alloc(33);
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(buf, 0);
  buf.writeUInt32BE(13, 8);
  buf.write("IHDR", 12, "ascii");
  buf.writeUInt32BE(width, 16);
  buf.writeUInt32BE(height, 20);
  buf[24] = 8;
  buf[25] = 6;
  return buf;
}

function buildValidGifBuffer(width: number, height: number): Buffer {
  const buf = Buffer.alloc(14);
  buf.write("GIF89a", 0, "ascii");
  buf.writeUInt16LE(width, 6);
  buf.writeUInt16LE(height, 8);
  return buf;
}

function buildValidJpegSof0Buffer(width: number, height: number): Buffer {
  // SOI (FF D8) + APP0 (FF E0, len 4) + SOF0 (FF C0, len 11, precision 8, height, width) + EOI (FF D9)
  const buf = Buffer.alloc(23);
  buf[0] = 0xff;
  buf[1] = 0xd8;
  buf[2] = 0xff;
  buf[3] = 0xe0;
  buf.writeUInt16BE(4, 4);
  buf[6] = 0x00;
  buf[7] = 0x00;
  buf[8] = 0xff;
  buf[9] = 0xc0;
  buf.writeUInt16BE(11, 10);
  buf[12] = 8;
  buf.writeUInt16BE(height, 13);
  buf.writeUInt16BE(width, 15);
  buf[17] = 3;
  buf[21] = 0xff;
  buf[22] = 0xd9;
  return buf;
}

function buildValidWebpVp8xBuffer(width: number, height: number): Buffer {
  const buf = Buffer.alloc(30);
  buf.write("RIFF", 0, "ascii");
  buf.writeUInt32LE(22, 4);
  buf.write("WEBP", 8, "ascii");
  buf.write("VP8X", 12, "ascii");
  buf.writeUInt32LE(10, 16);
  const wMinus1 = width - 1;
  const hMinus1 = height - 1;
  buf[24] = wMinus1 & 0xff;
  buf[25] = (wMinus1 >> 8) & 0xff;
  buf[26] = (wMinus1 >> 16) & 0xff;
  buf[27] = hMinus1 & 0xff;
  buf[28] = (hMinus1 >> 8) & 0xff;
  buf[29] = (hMinus1 >> 16) & 0xff;
  return buf;
}

function makeIsoBox(type: string, payload: Buffer): Buffer {
  const out = Buffer.alloc(8 + payload.length);
  out.writeUInt32BE(out.length, 0);
  out.write(type, 4, "ascii");
  payload.copy(out, 8);
  return out;
}

function buildValidMp4Buffer(params: {
  width: number;
  height: number;
  timescale: number;
  durationUnits: number;
}): Buffer {
  const ftypPayload = Buffer.alloc(12);
  ftypPayload.write("isom", 0, "ascii");
  ftypPayload.writeUInt32BE(512, 4);
  ftypPayload.write("mp42", 8, "ascii");
  const ftyp = makeIsoBox("ftyp", ftypPayload);

  const mvhdPayload = Buffer.alloc(100);
  mvhdPayload[0] = 0; // version 0
  mvhdPayload.writeUInt32BE(params.timescale, 12);
  mvhdPayload.writeUInt32BE(params.durationUnits, 16);
  const mvhd = makeIsoBox("mvhd", mvhdPayload);

  const tkhdPayload = Buffer.alloc(84);
  tkhdPayload[0] = 0; // version 0
  tkhdPayload.writeInt32BE(0x00010000, 40); // matrix A = 1.0
  tkhdPayload.writeInt32BE(0x00010000, 56); // matrix D = 1.0
  tkhdPayload.writeUInt32BE(params.width * 65536, 76);
  tkhdPayload.writeUInt32BE(params.height * 65536, 80);
  const tkhd = makeIsoBox("tkhd", tkhdPayload);
  const trak = makeIsoBox("trak", tkhd);
  const moov = makeIsoBox("moov", Buffer.concat([mvhd, trak]));

  return Buffer.concat([ftyp, moov]);
}

// ============================================================================
// BANCO EM MEMÓRIA PARA EXERCITAR WORKER, WEBHOOKS E DIAGNÓSTICO
// ============================================================================
interface InMemoryMarketingDbState {
  orgStatus: string;
  posts: Array<Record<string, unknown>>;
  versions: Array<Record<string, unknown>>;
  deliveries: Array<Record<string, unknown>>;
  claimedQueue: Delivery[];
  connections: Array<Record<string, unknown>>;
  destinations: Array<Record<string, unknown>>;
  grants: Array<Record<string, unknown>>;
  members?: Array<Record<string, unknown>>;
  changedReservation?: boolean;
  depoisDaLeituraDosEstados?: () => Promise<void>;
  cortarLeituraDosEstados?: boolean;
  attempts: Array<Record<string, unknown>>;
  falhaHistorico?: "erro" | "exceção" | "sem dados";
  costs: Array<Record<string, unknown>>;
  heartbeats: Array<Record<string, unknown>>;
  webhookEvents: Set<string>;
  webhookFault?: "read" | "partial" | "write" | "missing" | "wrong" | "changed" | "summary" | "finish";
  eventos?: Array<Record<string, unknown>>;
  interactions: Array<Record<string, unknown>>;
  contacts: Array<{ id: string; organization_id: string; is_anonymized: boolean; is_merged_into: string | null; social_identity: string | null }>;
}

function createFakeMarketingDb(state: InMemoryMarketingDbState): SupabaseClient {
  function filterRows(table: string, filters: Array<(row: Record<string, unknown>) => boolean>) {
    const source: Array<Record<string, unknown>> =
      table === "marketing_webhook_events" ? (state.eventos ?? []) :
      table === "marketing_delivery_attempts" ? state.attempts :
      table === "user_organizations" ? (state.members ?? []) :
      table === "organizations"
        ? [{ id: "org-1", status: state.orgStatus }]
        : table === "marketing_posts"
          ? state.posts
          : table === "marketing_versions"
            ? state.versions
            : table === "marketing_deliveries"
              ? state.deliveries
              : table === "marketing_provider_connections"
                ? state.connections
                : table === "marketing_remote_destinations"
                  ? state.destinations
                  : table === "marketing_destination_grants"
                    ? state.grants
                    : table === "marketing_worker_heartbeats"
                      ? state.heartbeats
                      : table === "contacts"
                        ? (state.contacts as unknown as Array<Record<string, unknown>>)
                        : [];

    return source.filter((r) => filters.every((fn) => fn(r)));
  }

  function makeQueryBuilder(table: string) {
    const filters: Array<(row: Record<string, unknown>) => boolean> = [];
    let pendingUpdate: Record<string, unknown> | null = null;
    let isCountHead = false;
    let leEstados = false;
    let contaEstados = false;

    const builder: Record<string, unknown> = {
      select(_cols?: string, opts?: { count?: string; head?: boolean }) {
        if (opts?.head) isCountHead = true;
        leEstados = table === "marketing_deliveries" && _cols === "status";
        contaEstados = opts?.count === "exact";
        return builder;
      },
      eq(col: string, val: unknown) {
        if (col === "payload_summary->>fingerprint") {
          filters.push((r) => (r.payload_summary as Record<string, unknown>).fingerprint === val);
          return builder;
        }
        if (col.includes(".")) return builder;
        filters.push((r) => r[col] === val);
        return builder;
      },
      in(col: string, vals: unknown[]) {
        filters.push((r) => vals.includes(r[col]));
        return builder;
      },
      is(col: string, val: unknown) {
        filters.push((r) => (val === null ? r[col] === null || r[col] === undefined : r[col] === val));
        return builder;
      },
      not(col: string, op: string, val: unknown) {
        if (op === "is" && val === null) {
          filters.push((r) => r[col] !== null && r[col] !== undefined);
        }
        return builder;
      },
      lt(col: string, val: string) {
        filters.push((r) => typeof r[col] === "string" && Date.parse(r[col] as string) < Date.parse(val));
        return builder;
      },
      lte(col: string, val: string) {
        filters.push((r) => typeof r[col] === "string" && Date.parse(r[col] as string) <= Date.parse(val));
        return builder;
      },
      gte(col: string, val: string) {
        filters.push((r) => typeof r[col] === "string" && Date.parse(r[col] as string) >= Date.parse(val));
        return builder;
      },
      or(expressao: string) {
        if (table === "marketing_delivery_attempts") {
          expect(expressao).toBe("outcome.in.(submitted,published,ambiguous_timeout,pending),remote_id.not.is.null");
          filters.push((r) => r.remote_id != null ||
            ["submitted", "published", "ambiguous_timeout", "pending"].includes(String(r.outcome)));
        }
        return builder;
      },
      order() {
        return builder;
      },
      limit() {
        return builder;
      },
      update(values: Record<string, unknown>) {
        pendingUpdate = values;
        return builder;
      },
      async insert(values: Record<string, unknown>) {
        if (table === "marketing_webhook_events") {
          const key = `${values.provider}:${values.event_id}`;
          if (state.webhookEvents.has(key)) {
            return { data: null, error: { code: "23505", message: "duplicate key value" } };
          }
          state.webhookEvents.add(key);
          (state.eventos ??= []).push({ ...values });
          return { data: values, error: null };
        }
        if (table === "marketing_delivery_attempts") {
          state.attempts.push(values);
          return { data: values, error: null };
        }
        if (table === "marketing_operation_costs") {
          state.costs.push(values);
          return { data: values, error: null };
        }
        return { data: values, error: null };
      },
      async upsert(values: Record<string, unknown>) {
        if (table === "marketing_worker_heartbeats") {
          const idx = state.heartbeats.findIndex((h) => h.worker_name === values.worker_name);
          if (idx >= 0) state.heartbeats[idx] = { ...state.heartbeats[idx], ...values };
          else state.heartbeats.push(values);
          return { data: values, error: null };
        }
        if (table === "marketing_social_interactions") {
          state.interactions.push(values);
          return { data: values, error: null };
        }
        return { data: values, error: null };
      },
      async single() {
        const rows = filterRows(table, filters);
        if (!rows[0]) return { data: null, error: { message: "not found" } };
        return { data: { ...rows[0] }, error: null };
      },
      async maybeSingle() {
        const rows = filterRows(table, filters);
        return { data: rows[0] ?? null, error: null };
      },
      then(onFulfilled: (val: unknown) => unknown) {
        if (table === "marketing_delivery_attempts" && state.falhaHistorico) {
          if (state.falhaHistorico === "exceção") throw new Error("Consulta interrompida");
          const error = state.falhaHistorico === "erro" ? { message: "Leitura recusada" } : null;
          return Promise.resolve({ data: error ? [] : null, error }).then(onFulfilled);
        }
        if (state.webhookFault === "finish" && table === "marketing_webhook_events" &&
            pendingUpdate?.processed_status === "processed") {
          return Promise.resolve({ data: [], error: null }).then(onFulfilled);
        }
        if (state.webhookFault === "summary" && table === "marketing_posts" && pendingUpdate) {
          return Promise.resolve({ data: null, error: { message: "falha de consolidação" } }).then(onFulfilled);
        }
        if (state.webhookFault && state.webhookFault !== "summary" &&
            state.webhookFault !== "finish" && table === "marketing_deliveries") {
          const caso = state.webhookFault;
          if (!pendingUpdate && (caso === "read" || caso === "partial")) {
            const rows = filterRows(table, filters);
            return Promise.resolve(caso === "read"
              ? { data: null, error: { message: "falha de leitura" } }
              : { data: rows, count: rows.length + 1, error: null }).then(onFulfilled);
          }
          if (pendingUpdate) {
            if (caso === "changed") {
              Object.assign(state.deliveries[0]!, { status: "cancelled", updated_at: "2027-01-01T11:00:00Z" });
            } else {
              return Promise.resolve({
                data: caso === "wrong" ? [{ ...state.deliveries[0], ...pendingUpdate, organization_id: "outra" }] : [],
                error: caso === "write" ? { message: "falha de escrita" } : null,
              }).then(onFulfilled);
            }
          }
        }
        const rows = filterRows(table, filters);
        if (pendingUpdate) {
          for (const r of rows) {
            Object.assign(r, pendingUpdate);
          }
          return Promise.resolve({ data: rows, error: null }).then(onFulfilled);
        }
        if (leEstados && (state.depoisDaLeituraDosEstados || state.cortarLeituraDosEstados)) {
          const resposta = rows.map(({ status }) => ({ status }));
          const depois = state.depoisDaLeituraDosEstados;
          delete state.depoisDaLeituraDosEstados;
          const data = state.cortarLeituraDosEstados ? resposta.slice(0, 1) : resposta;
          const count = contaEstados ? resposta.length : null;
          return Promise.resolve(depois?.()).then(() => ({ data, count, error: null })).then(onFulfilled);
        }
        if (isCountHead) {
          return Promise.resolve({ count: rows.length, data: null, error: null }).then(onFulfilled);
        }
        return Promise.resolve({ data: rows, count: rows.length, error: null }).then(onFulfilled);
      },
    };
    return builder;
  }

  return {
    from: (table: string) => makeQueryBuilder(table),
    rpc: async (fnName: string) => {
      if (fnName === "fn_marketing_claim") {
        const items = [...state.claimedQueue];
        state.claimedQueue = [];
        for (const item of items) {
          const stored = state.deliveries.find((d) => d.id === item.id);
          const snapshot = new Date().toISOString();
          item.updated_at = snapshot;
          item.status = "sending";
          if (stored) {
            stored.status = "sending";
            stored.updated_at = state.changedReservation ? "2030-01-01T00:00:00.000Z" : snapshot;
          }
        }
        return { data: items, error: null };
      }
      return { data: null, error: null };
    },
    storage: {
      from: () => ({
        createSignedUrl: async (p: string) => ({
          data: { signedUrl: `https://zernio.com/signed/${p}` },
          error: null,
        }),
      }),
    },
  } as unknown as SupabaseClient;
}

describe("Inspeção binária real de mídia e guarda anti-SSRF", () => {
  it("extrai dimensões reais de PNG, GIF, JPEG (SOF0) e WebP (VP8X) pelos magic bytes", () => {
    const png = inspectMediaBuffer(buildValidPngBuffer(1080, 1350), { fileName: "arte.png" });
    expect(png).toMatchObject({
      mediaType: "image",
      mimeType: "image/png",
      width: 1080,
      height: 1350,
      aspectRatio: "4:5",
      durationSeconds: null,
    });
    expect(png.sha256).toHaveLength(64);

    const gif = inspectMediaBuffer(buildValidGifBuffer(800, 600));
    expect(gif).toMatchObject({
      mediaType: "image",
      mimeType: "image/gif",
      width: 800,
      height: 600,
      aspectRatio: "4:3",
    });

    const jpg = inspectMediaBuffer(buildValidJpegSof0Buffer(1920, 1080));
    expect(jpg).toMatchObject({
      mediaType: "image",
      mimeType: "image/jpeg",
      width: 1920,
      height: 1080,
      aspectRatio: "16:9",
    });

    const webp = inspectMediaBuffer(buildValidWebpVp8xBuffer(1080, 1920));
    expect(webp).toMatchObject({
      mediaType: "image",
      mimeType: "image/webp",
      width: 1080,
      height: 1920,
      aspectRatio: "9:16",
    });
  });

  it("extrai largura, altura (tkhd) e duração real em segundos (mvhd) de contêiner MP4", () => {
    const mp4Bytes = buildValidMp4Buffer({
      width: 1080,
      height: 1920,
      timescale: 1000,
      durationUnits: 15_500,
    });
    const inspected = inspectMediaBuffer(mp4Bytes, { declaredMimeType: "video/mp4" });
    expect(inspected).toMatchObject({
      mediaType: "video",
      mimeType: "video/mp4",
      width: 1080,
      height: 1920,
      aspectRatio: "9:16",
      durationSeconds: 15.5,
    });
    expect(computeAspectRatioLabel(1080, 1080)).toBe("1:1");
  });

  it("rejeita arquivos vazios, texto disfarçado de .mp4/.jpg e imagem renomeada para .mp4", () => {
    expect(() => inspectMediaBuffer(Buffer.alloc(0))).toThrow(MediaInspectionError);
    expect(() =>
      inspectMediaBuffer(Buffer.from("este texto nao eh um video", "utf8"), {
        fileName: "video.mp4",
      }),
    ).toThrow(MediaInspectionError);
    expect(() =>
      inspectMediaBuffer(Buffer.from("<html>erro</html>", "utf8"), {
        fileName: "foto.jpg",
      }),
    ).toThrow(MediaInspectionError);
    expect(() =>
      inspectMediaBuffer(buildValidPngBuffer(400, 400), {
        declaredMimeType: "video/mp4",
      }),
    ).toThrow("diverge");
  });

  it("bloqueia URLs privadas, localhost e HTTP na guarda anti-SSRF", async () => {
    await expect(validateExternalMediaUrl("http://example.com/foto.jpg")).rejects.toThrow(
      MediaInspectionError,
    );
    await expect(validateExternalMediaUrl("https://127.0.0.1/interno.png")).rejects.toThrow(
      MediaInspectionError,
    );
    await expect(validateExternalMediaUrl("https://169.254.169.254/latest/meta-data")).rejects.toThrow(
      MediaInspectionError,
    );
  });
});

describe("Fuso horário explícito IANA e políticas de crosspost / capacidades", () => {
  it("converte data/hora local em fusos IANA distintos para UTC exato sem depender do navegador", () => {
    const manaus = resolveScheduledTimeToUtc({
      scheduledLocalAt: "2026-11-20T14:30",
      timezone: "America/Manaus", // UTC-4 fixo
    });
    expect(manaus.scheduledForUtc).toBe("2026-11-20T18:30:00.000Z");

    const saoPaulo = resolveScheduledTimeToUtc({
      scheduledLocalAt: "2026-11-20T14:30",
      timezone: "America/Sao_Paulo", // UTC-3
    });
    expect(saoPaulo.scheduledForUtc).toBe("2026-11-20T17:30:00.000Z");

    const lisboa = resolveScheduledTimeToUtc({
      scheduledLocalAt: "2026-11-20T14:30",
      timezone: "Europe/Lisbon", // UTC+0 em novembro
    });
    expect(lisboa.scheduledForUtc).toBe("2026-11-20T14:30:00.000Z");
  });

  it("bloqueia Instagram + Facebook explícito quando crosspost nativo da Meta está ativo", () => {
    const check = inspectCrosspostPolicy(
      [
        { platform: "instagram", provider: "zernio" },
        { platform: "facebook", provider: "zernio" },
      ],
      "meta_native_ig_to_fb",
    );
    expect(check.allowed).toBe(false);
    expect(check.blockingReason).toContain("duplicada");

    const draftComDuplicacao: MarketingDraft = {
      title: "Campanha Black Friday",
      content: "Oferta especial",
      media_items: [{ type: "image", url: "https://zernio.com/media/1.jpg" }],
      crosspost_policy: "meta_native_ig_to_fb",
      targets: [
        {
          connection_id: "11111111-1111-4111-8111-111111111111",
          destination_id: "ig-1",
          platform: "instagram",
          provider: "zernio",
        },
        {
          connection_id: "11111111-1111-4111-8111-111111111111",
          destination_id: "fb-1",
          platform: "facebook",
          provider: "zernio",
        },
      ],
    };
    expect(() => validateDeliveryFormat(draftComDuplicacao)).toThrow("duplicada");
  });
});

describe("Publisher unificado (Zernio 200/202/207/429 + Maton Facebook/LinkedIn/GBP)", () => {
  const connId = "11111111-1111-4111-8111-111111111111";

  it("trata HTTP 207 Multi-Status diferenciando falha real por plataforma de estado transitório", () => {
    const failed207 = normalizeZernio(
      {
        post: {
          _id: "post-207-a",
          platforms: [
            {
              accountId: "acc-ig",
              status: "failed",
              error: "Aspect ratio not supported by Instagram Reels",
            },
          ],
        },
      },
      "acc-ig",
      null,
      207,
    );
    expect(failed207.status).toBe("failed");
    expect(failed207.error).toContain("Aspect ratio");

    const pending207 = normalizeZernio(
      {
        post: {
          _id: "post-207-b",
          platforms: [{ accountId: "acc-ig", status: "pending" }],
        },
      },
      "acc-ig",
      null,
      207,
    );
    expect(pending207.status).toBe("submitted");
    expect(pending207.remote_id).toBe("post-207-b");
  });

  it("nunca marca publicado quando HTTP 200 não devolve remote_id (vai para awaiting_reconciliation)", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(
        new Response(JSON.stringify({ status: "published" }), { status: 200 }),
      ),
    );
    const draft: MarketingDraft = {
      title: "Post",
      content: "Texto base",
      media_items: [],
      target_overrides: {
        linkedin: {
          custom_content: "Texto customizado para LinkedIn",
          first_comment: "Confira o link nos comentários!",
        },
      },
      targets: [
        {
          connection_id: connId,
          destination_id: "li-acc",
          platform: "linkedin",
          provider: "zernio",
        },
      ],
    };
    const delivery = {
      id: "del-1",
      connection_id: connId,
      destination_id: "li-acc",
      platform: "linkedin",
      provider: "zernio",
      remote_id: null,
      logical_dispatch_key: "post-1:rev1:li-acc",
    } as Delivery;

    const res = await dispatchDelivery("secret", delivery, draft, []);
    expect(res.status).toBe("awaiting_reconciliation");
    expect(res.error_code).toBe("missing_remote_id");
  });

  it("propaga HTTP 202 pending_credits e HTTP 429 Retry-After estruturados", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValueOnce(
        new Response(JSON.stringify({ code: "pending_credits" }), { status: 202 }),
      ),
    );
    const draft: MarketingDraft = {
      title: "Tweet",
      content: "Novidade",
      media_items: [],
      targets: [
        {
          connection_id: connId,
          destination_id: "tw-1",
          platform: "twitter",
          provider: "zernio",
        },
      ],
    };
    const del = {
      id: "del-tw",
      connection_id: connId,
      destination_id: "tw-1",
      platform: "twitter",
      provider: "zernio",
      remote_id: null,
    } as Delivery;

    await expect(dispatchDelivery("secret", del, draft, [])).rejects.toMatchObject({
      code: "pending_credits",
      httpStatus: 202,
    });

    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValueOnce(
        new Response(JSON.stringify({ error: "Too many requests" }), {
          status: 429,
          headers: { "Retry-After": "95" },
        }),
      ),
    );
    await expect(dispatchDelivery("secret", del, draft, [])).rejects.toMatchObject({
      outcome: "retryable",
      code: "rate_limited",
      httpStatus: 429,
      retryAfterSeconds: 95,
    });
  });

  it("publica via Maton com Maton-Connection explícito em Facebook Page, LinkedIn 202606 e Google Meu Negócio", async () => {
    expect(escapeLinkedInLittleText("Promoção #1 (50% OFF) @time")).toBe(
      "Promoção \\#1 \\(50% OFF\\) \\@time",
    );

    // Recusa imediata sem Maton-Connection válido
    await expect(
      dispatchDelivery(
        "maton-key",
        {
          id: "d0",
          connection_id: connId,
          destination_id: "maton:facebook-page::123",
          platform: "facebook",
          provider: "maton",
          remote_id: null,
        } as Delivery,
        {
          title: "Sem conn",
          content: "Olá",
          media_items: [],
          targets: [
            {
              connection_id: connId,
              destination_id: "maton:facebook-page::123",
              platform: "facebook",
              provider: "maton",
            },
          ],
        },
        [],
      ),
    ).rejects.toThrow(PublishError);

    const fetchMock = vi
      .fn()
      // 1. Facebook /me/accounts (Page Token em memória)
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            data: [{ id: "998877", name: "Página Oficial", access_token: "page-tok-ephemeral" }],
          }),
          { status: 200 },
        ),
      )
      // 2. Facebook /{pageId}/photos
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ post_id: "998877_112233" }), { status: 200 }),
      )
      // 3. LinkedIn Company Page /rest/posts
      .mockResolvedValueOnce(
        new Response("", {
          status: 201,
          headers: { "x-restli-id": "urn:li:share:777888" },
        }),
      )
      // 4. Google Business Profile /v4/.../localPosts
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            name: "accounts/10/locations/20/localPosts/30",
            searchUrl: "https://zernio.com/gbp-preview",
          }),
          { status: 200 },
        ),
      );

    vi.stubGlobal("fetch", fetchMock);

    // Facebook Page
    const fbRes = await dispatchDelivery(
      "maton-secret",
      {
        id: "del-fb",
        connection_id: connId,
        destination_id: "maton:facebook-page:conn-fb-1:998877",
        platform: "facebook",
        provider: "maton",
        remote_id: null,
      } as Delivery,
      {
        title: "FB",
        content: "Legenda FB",
        media_items: [{ type: "image", url: "https://zernio.com/img.jpg" }],
        targets: [
          {
            connection_id: connId,
            destination_id: "maton:facebook-page:conn-fb-1:998877",
            platform: "facebook",
            provider: "maton",
          },
        ],
      },
      [{ type: "image", url: "https://zernio.com/img.jpg" }],
    );
    expect(fbRes).toMatchObject({ status: "published", remote_id: "998877_112233" });
    expect(fetchMock.mock.calls[0]![1].headers["Maton-Connection"]).toBe("conn-fb-1");
    expect(fetchMock.mock.calls[1]![0]).toBe(
      `https://api.maton.ai/facebook-page/${graphVersion()}/998877/photos`,
    );

    // LinkedIn Company Page
    const liRes = await dispatchDelivery(
      "maton-secret",
      {
        id: "del-li",
        connection_id: connId,
        destination_id: "maton:linkedin-community-management:conn-li-1:554433",
        platform: "linkedin",
        provider: "maton",
        remote_id: null,
      } as Delivery,
      {
        title: "LI",
        content: "Lançamento #CRM (2026)",
        media_items: [],
        targets: [
          {
            connection_id: connId,
            destination_id: "maton:linkedin-community-management:conn-li-1:554433",
            platform: "linkedin",
            provider: "maton",
            account_type: "organization",
          },
        ],
      },
      [],
      { accountType: "organization" },
    );
    expect(liRes).toMatchObject({ status: "published", remote_id: "urn:li:share:777888" });
    const liCallInit = fetchMock.mock.calls[2]![1];
    expect(liCallInit.headers["Maton-Connection"]).toBe("conn-li-1");
    expect(liCallInit.headers["LinkedIn-Version"]).toBe("202606");
    expect(liCallInit.headers["X-Restli-Protocol-Version"]).toBe("2.0.0");
    expect(JSON.parse(liCallInit.body).commentary).toBe("Lançamento \\#CRM \\(2026\\)");

    // Google Business Profile
    const gbpRes = await dispatchDelivery(
      "maton-secret",
      {
        id: "del-gbp",
        connection_id: connId,
        destination_id: "maton:google-business-profile:conn-gbp-1:accounts/10/locations/20",
        platform: "googlebusiness",
        provider: "maton",
        remote_id: null,
      } as Delivery,
      {
        title: "GBP",
        content: "Horário especial neste sábado!",
        media_items: [],
        targets: [
          {
            connection_id: connId,
            destination_id: "maton:google-business-profile:conn-gbp-1:accounts/10/locations/20",
            platform: "googlebusiness",
            provider: "maton",
          },
        ],
      },
      [],
    );
    expect(gbpRes).toMatchObject({
      status: "published",
      remote_id: "accounts/10/locations/20/localPosts/30",
    });
  });
});

describe("Worker de fila: submitted_at vs created_at, reconciliação antes de reenvio, 429 e revogação", () => {
  const connId = "22222222-2222-4222-8222-222222222222";

  function buildBaseState(): InMemoryMarketingDbState {
    const sevenDaysAgo = new Date(Date.now() - 7 * 24 * 60 * 60_000).toISOString();
    return {
      orgStatus: "active",
      posts: [
        {
          id: "post-1",
          organization_id: "org-1",
          revision: 1,
          updated_at: sevenDaysAgo,
          approved_revision: 1,
          status: "scheduled",
        },
      ],
      versions: [
        {
          organization_id: "org-1",
          post_id: "post-1",
          revision: 1,
          payload: {
            title: "Post agendado 7 dias antes",
            content: "Conteúdo único reconciliável",
            media_items: [],
            targets: [
              {
                connection_id: connId,
                destination_id: "dest-1",
                platform: "linkedin",
                provider: "zernio",
              },
            ],
          },
        },
      ],
      deliveries: [
        {
          id: "del-7d",
          organization_id: "org-1",
          post_id: "post-1",
          revision: 1,
          connection_id: connId,
          destination_id: "dest-1",
          platform: "linkedin",
          provider: "zernio",
          status: "queued",
          scheduled_by: "gestor",
          remote_id: null,
          permalink: null,
          error: null,
          metrics: null,
          metrics_at: null,
          created_at: sevenDaysAgo,
          submitted_at: null,
          confirmed_at: null,
          logical_dispatch_key: "post-1:rev1:dest-1",
        },
      ],
      claimedQueue: [],
      connections: [
        {
          id: connId,
          provider: "zernio",
          credential_encrypted: "enc:valid-key",
          connection_state: "account_connected",
          scope_mode: "selected",
          allowed_organization_ids: ["org-1"],
          enabled: true,
        },
      ],
      destinations: [
        {
          id: "dest-uuid-1",
          connection_id: connId,
          remote_destination_id: "dest-1",
          provider: "zernio",
          network: "linkedin",
          account_type: "organization",
          remote_connection_ref: null,
          remote_status: "ACTIVE",
        },
      ],
      members: [{ organization_id: "org-1", user_id: "gestor", role: "manager", revoked_at: null }],
      grants: [
        {
          id: "grant-1",
          organization_id: "org-1",
          connection_id: connId,
          destination_uuid: "dest-uuid-1",
          remote_destination_id: "dest-1",
          enabled: true,
          native_target_override: null,
          min_role: "manager",
          allowed_user_ids: null,
        },
      ],
      attempts: [],
      costs: [],
      heartbeats: [],
      webhookEvents: new Set(),
      interactions: [],
      contacts: [],
    };
  }

function reserve(state: InMemoryMarketingDbState, previous = "queued") {
    const row = state.deliveries[0] as unknown as Delivery;
    row.status = previous;
    state.claimedQueue = [{...row, claimed_from_status: previous}];
  }

  it.each(["sem autor", "revogado", "outra empresa", "rebaixado", "admin obrigatório",
    "fora da lista", "conexão trocada", "destino trocado", "outra marca", "rede diferente",
    "conta trocada", "grant trocado", "alvo trocado", "sem conexão", "revisão pendente", "suspensa"])(
    "não solicita publicação se o escopo mudou após reservar (%s)", async (caseName) => {
      const state = buildBaseState();
      const actor = state.members![0]!;
      const grant = state.grants[0]!;
      const destination = state.destinations[0]!;
      const draft = state.versions[0]!.payload as MarketingDraft;
      switch (caseName) {
        case "sem autor": state.deliveries[0]!.scheduled_by = null; break;
        case "revogado": actor.revoked_at = new Date().toISOString(); break;
        case "outra empresa": actor.organization_id = "org-2"; break;
        case "rebaixado": actor.role = "agent"; break;
        case "admin obrigatório": grant.min_role = "admin"; break;
        case "fora da lista": grant.allowed_user_ids = ["outro"]; break;
        case "conexão trocada": destination.connection_id = "outra"; break;
        case "destino trocado": destination.remote_destination_id = "outro"; break;
        case "outra marca": grant.brand_id = "outra"; break;
        case "rede diferente": draft.targets[0]!.platform = "facebook"; break;
        case "conta trocada": state.deliveries[0]!.canonical_identity_key = "outra"; break;
        case "grant trocado": draft.targets[0]!.grant_id = "426307ad-2c67-4117-9496-3d5ee95d8a5c"; break;
        case "alvo trocado": grant.native_target_override = "alterado"; break;
        case "sem conexão": state.connections = []; break;
        case "revisão pendente": state.posts[0]!.status = "review"; break;
        case "suspensa": state.orgStatus = "suspended"; break;
      }
      reserve(state);
      const provider = vi.fn();
      vi.stubGlobal("fetch", provider);
      await runMarketingWorker(createFakeMarketingDb(state), {skipMaintenance:true});
      expect(provider).not.toHaveBeenCalled();
      expect(state.deliveries[0]!.status).toBe("failed");
    },
  );

  it.each(["lista vazia", "texto idêntico", "identidade divergente", "outro destinatário", "dois resultados", "limite", "inválido"])(
    "retorno parcial sem ID nunca dispara de novo nem confirma por semelhança (%s)",
    async (caseName) => {
      const state = buildBaseState();
      reserve(state,"awaiting_reconciliation");
      const post = { _id:"new-1", content:"Conteúdo único reconciliável",createdAt:new Date().toISOString(),
        platforms:[{accountId:caseName === "outro destinatário" ? "dest-2" : "dest-1", status:"published"}],
        idempotencyKey:caseName === "texto idêntico" ? undefined : caseName === "identidade divergente" ? "outra" : "post-1:rev1:dest-1" };
      const posts = caseName === "lista vazia" ? [] : caseName === "dois resultados" ? [post,{...post,_id:"new-2"}] : [post];
      const provider = vi.fn(async () => Response.json(caseName === "inválido" ? {} : {posts}, {
        status: caseName === "limite" ? 429 : 200,
      }));
      vi.stubGlobal("fetch",provider);
      await runMarketingWorker(createFakeMarketingDb(state),{skipMaintenance:true});
      expect(provider).toHaveBeenCalledTimes(1);
      expect(provider).toHaveBeenCalledWith(expect.any(String),expect.objectContaining({method:"GET"}));
      expect(state.deliveries[0]!.status).toBe(caseName === "limite" ? "awaiting_reconciliation":"unknown");
      expect(state.deliveries[0]!.remote_id).toBeNull();
    },
  );

  it("não reclassifica uma tentativa inconclusiva como liberada se o acesso for revogado",async()=>{
    const state=buildBaseState();
    state.grants[0]!.enabled=false;
    reserve(state,"awaiting_reconciliation");
    const provider=vi.fn();
    vi.stubGlobal("fetch",provider);
    await runMarketingWorker(createFakeMarketingDb(state),{skipMaintenance:true});
    expect(provider).not.toHaveBeenCalled();
    expect(state.deliveries[0]!.status).toBe("unknown");
    expect(state.deliveries[0]!.confirmed_at).toBeNull();
  });

  it.each([
    { status: 408, conta: "dest-1", resultado: "published" },
    { status: 409, conta: "outra", resultado: "unknown" },
  ])("reconcilia carrossel misto após HTTP $status sem repetir o POST", async ({ status, conta, resultado }) => {
    const state = buildBaseState();
    const draft = state.versions[0]!.payload as MarketingDraft;
    draft.targets[0]!.platform = "instagram";
    draft.media_items = [
      { type: "image", url: "https://arquivos.invalid/foto.jpg" },
      { type: "video", url: "https://arquivos.invalid/filme.mp4" },
    ];
    const entrega = state.deliveries[0]!;
    entrega.platform = "instagram";
    Object.assign(state.destinations[0]!, { network: "instagram", account_type: "business" });
    const inspetor = await import("./media-inspector");
    const resolver = vi.spyOn(inspetor, "resolveMediaForDelivery").mockImplementation(async (_db, _org, item) => ({
      type: item.type, url: item.url!, mimeType: item.type === "image" ? "image/jpeg" : "video/mp4",
      width: null, height: null, durationSeconds: null, altText: null, coverUrl: null,
      sourceKind: "external_url" as const, assetId: null, sizeBytes: null,
    }));
    const provider = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(Response.json({}, { status }))
      .mockResolvedValueOnce(Response.json({ posts: [{
        _id: "recibo", externalId: entrega.id,
        platforms: [{ status: "published", accountId: conta, platform: "instagram" }],
      }] }));
    vi.stubGlobal("fetch", provider);
    try {
      reserve(state);
      await runMarketingWorker(createFakeMarketingDb(state), { skipMaintenance: true });
      expect(entrega).toMatchObject({ status: "awaiting_reconciliation", submitted_at: expect.any(String) });
      // Até se voltar como queued, a existência de submitted_at exige uma consulta.
      reserve(state);
      await runMarketingWorker(createFakeMarketingDb(state), { skipMaintenance: true });
      expect(provider.mock.calls.map(([, init]) => init?.method)).toEqual(["POST", "GET"]);
      expect(String(provider.mock.calls[1]![0])).toContain("accountId=dest-1&externalId=del-7d");
      expect(entrega.status).toBe(resultado);
      expect(entrega.remote_id).toBe(resultado === "published" ? "recibo" : null);
      expect(resolver).toHaveBeenCalledTimes(2);
    } finally {
      resolver.mockRestore();
    }
  });

  it("reserva superada antes do POST não confirma envio nem grava na linha de outro processo",async()=>{
    const state=buildBaseState();
    state.changedReservation = true;
    reserve(state);
    const provider=vi.fn();
    vi.stubGlobal("fetch",provider);
    await expect(runMarketingWorker(createFakeMarketingDb(state),{skipMaintenance:true})).rejects.toThrow("persistido");
    expect(provider).not.toHaveBeenCalled();
    expect(state.deliveries[0]!.status).toBe("sending");
  });

  it("uma confirmação externa entre o POST e a gravação não é sobrescrita",async()=>{
    const state=buildBaseState();
    reserve(state);
    const provider=vi.fn(async()=>{
      Object.assign(state.deliveries[0]!,{status:"published",remote_id:"recibo-do-webhook"});
      return Response.json({post:{_id:"poll",status:"published"}});
    });
    vi.stubGlobal("fetch",provider);
    await expect(runMarketingWorker(createFakeMarketingDb(state),{skipMaintenance:true})).rejects.toThrow("persistido");
    expect(provider).toHaveBeenCalledTimes(1);
    expect(state.deliveries[0]!.remote_id).toBe("recibo-do-webhook");
  });

  it.each(["youtube", "tiktok"])("envia apenas o nível de privacidade aprovado para %s",async(platform)=>{
    const state=buildBaseState();
    const draft=state.versions[0]!.payload as MarketingDraft;
    const target=draft.targets[0]!;
    target.platform=platform;
    draft.target_overrides={[connId+":dest-1"]:{privacy_level:"SELF_ONLY", youtube_visibility:"private"}};
    state.deliveries[0]!.platform=platform;
    state.destinations[0]!.network=platform;
    state.members![0]!.role="admin";
    state.grants[0]!.min_role="admin";
    state.grants[0]!.allowed_user_ids=["gestor"];
    reserve(state);
    const provider=vi.fn().mockResolvedValue(
      Response.json({post:{_id:"remoto-1",platforms:[{accountId:"dest-1",status:"published"}]}}),
    );
    vi.stubGlobal("fetch",provider);
    await runMarketingWorker(createFakeMarketingDb(state),{skipMaintenance:true});
    expect(provider).toHaveBeenCalledTimes(1);
    const body=JSON.parse(String(provider.mock.calls[0]![1].body));
    expect(body.platforms[0].platformSpecificData).toEqual(
      platform==="youtube"?{title:draft.title,visibility:"private"}:{privacyLevel:"SELF_ONLY"},
    );
    expect(state.deliveries[0]!.status).toBe("published");
  });

  it("permite medir uma entrega publicada de revisão anterior sem autorizar novo disparo", async () => {
    const state = buildBaseState();
    const [post] = state.posts;
    const [deliveryRow] = state.deliveries;
    const [grant] = state.grants;
    if (!post || !deliveryRow || !grant) throw new Error("Fixture incompleta.");
    post.revision = 2;
    Object.assign(deliveryRow, {
      status: "published",
      remote_id: "remote-published-1",
      confirmed_at: "2026-11-12T10:00:00.000Z",
    });
    const delivery = deliveryRow as unknown as Delivery;
    const db = createFakeMarketingDb(state);

    await expect(revalidateDeliveryAccessBeforeDispatch(db, delivery, "metrics"))
      .resolves.toMatchObject({ provider: "zernio", grantId: "grant-1" });
    await expect(revalidateDeliveryAccessBeforeDispatch(db, delivery))
      .rejects.toMatchObject({ code: "marketing_revisao_desatualizada" });

    grant.enabled = false;
    await expect(revalidateDeliveryAccessBeforeDispatch(db, delivery, "metrics"))
      .rejects.toMatchObject({ code: "marketing_destino_nao_autorizado" });
  });

  it("NÃO expira post agendado 7 dias antes (submitted_at nulo) e mede 24h apenas a partir de submitted_at", async () => {
    expect(hasConfirmationTimedOut(null)).toBe(false);
    expect(hasConfirmationTimedOut(new Date(Date.now() - 23 * 3600_000).toISOString())).toBe(false);
    expect(hasConfirmationTimedOut(new Date(Date.now() - 25 * 3600_000).toISOString())).toBe(true);

    const state = buildBaseState();
    state.claimedQueue = [
      { ...(state.deliveries[0] as unknown as Delivery), claimed_from_status: "queued" },
    ];

    const fetchMock = vi.fn().mockResolvedValue(
      new Response(
        JSON.stringify({
          post: {
            _id: "rem-ok-1",
            platforms: [
              {
                accountId: "dest-1",
                status: "published",
                platformPostUrl: "https://zernio.com/p/rem-ok-1",
              },
            ],
          },
        }),
        { status: 200 },
      ),
    );
    vi.stubGlobal("fetch", fetchMock);

    const summary = await runMarketingWorker(createFakeMarketingDb(state), {
      skipMaintenance: true,
    });
    expect(summary.processed).toBe(1);
    expect(summary.failed).toBe(0);
    expect(state.deliveries[0]?.status).toBe("published");
    expect(state.deliveries[0]?.submitted_at).toBeTruthy();
    expect(state.deliveries[0]?.confirmed_at).toBeTruthy();
    expect(state.connections[0]?.connection_state).toBe("publish_verified");
    expect(state.posts[0]?.status).toBe("published");
  });

  it("reconcilia no provedor ANTES de reenviar quando entrega estava em awaiting_reconciliation (evita post duplicado)", async () => {
    const state = buildBaseState();
    const twoMinutesAgo = new Date(Date.now() - 2 * 60_000).toISOString();
    state.deliveries[0]!.status = "awaiting_reconciliation";
    state.deliveries[0]!.submitted_at = twoMinutesAgo;
    state.claimedQueue = [
      {
        ...(state.deliveries[0] as unknown as Delivery),
        claimed_from_status: "awaiting_reconciliation",
      },
    ];

    const fetchMock = vi.fn().mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          posts: [
            {
              _id: "recovered-remote-99",
              idempotencyKey: "post-1:rev1:dest-1",
              content: "Conteúdo único reconciliável",
              createdAt: twoMinutesAgo,
              platforms: [
                {
                  accountId: "dest-1",
                  status: "published",
                  platformPostUrl: "https://zernio.com/p/recovered-99",
                },
              ],
            },
          ],
        }),
        { status: 200 },
      ),
    );
    vi.stubGlobal("fetch", fetchMock);

    await runMarketingWorker(createFakeMarketingDb(state), { skipMaintenance: true });

    // Fez apenas 1 GET de reconciliação e NENHUM POST duplicado!
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock.mock.calls[0]![1].method).toBe("GET");
    expect(state.deliveries[0]?.status).toBe("published");
    expect(state.deliveries[0]?.remote_id).toBe("recovered-remote-99");
  });

  it.each([
    { outcome: "submitted", remote_id: null },
    { outcome: "published", remote_id: null },
    { outcome: "pending", remote_id: null },
    { outcome: "ambiguous_timeout", remote_id: null },
    { outcome: "retryable_error", remote_id: "recibo-remoto" },
  ])("retém a fila restaurada quando existe sinal anterior de envio ($outcome)", async (tentativa) => {
    const state = buildBaseState();
    const alvo = { organization_id: "org-1", delivery_id: "del-7d" };
    state.attempts.push(
      { ...alvo, ...tentativa, attempt_no: 1 },
      { ...alvo, outcome: "retryable_error", attempt_no: 2 },
    );
    reserve(state);
    const provider = vi.fn();
    vi.stubGlobal("fetch", provider);
    await expect(runMarketingWorker(createFakeMarketingDb(state), { skipMaintenance: true }))
      .resolves.toMatchObject({ failed: 1 });
    expect(provider).not.toHaveBeenCalled();
    expect(state.deliveries[0]).toMatchObject({
      status: "unknown", error_code: "marketing_tentativa_anterior", submitted_at: null, confirmed_at: null,
    });
    expect(state.posts[0]?.status).toBe("unknown");
    expect(state.attempts).toHaveLength(2);
  });

  it.each(["erro", "exceção", "sem dados"] as const)(
    "não presume histórico vazio em caso de %s", async (falha) => {
      const state = buildBaseState();
      state.falhaHistorico = falha;
      reserve(state);
      const provider = vi.fn();
      vi.stubGlobal("fetch", provider);
      await runMarketingWorker(createFakeMarketingDb(state), { skipMaintenance: true });
      expect(provider).not.toHaveBeenCalled();
      expect(state.deliveries[0]).toMatchObject({
        status: "unknown", error_code: "marketing_historico_indisponivel", submitted_at: null,
      });
      expect(state.attempts).toHaveLength(0);
    },
  );

  it("retenta uma recusa segura sem misturar recibos de outra entrega ou empresa", async () => {
    const state = buildBaseState();
    state.attempts.push(
      { organization_id: "org-1", delivery_id: "del-7d", outcome: "retryable_error", http_status: 429 },
      { organization_id: "org-2", delivery_id: "del-7d", outcome: "submitted" },
      { organization_id: "org-1", delivery_id: "outra", outcome: "pending" },
    );
    reserve(state);
    const provider = vi.fn().mockResolvedValueOnce(Response.json({
      post: { _id: "aceito", platforms: [{ accountId: "dest-1", status: "published" }] },
    }));
    vi.stubGlobal("fetch", provider);
    await runMarketingWorker(createFakeMarketingDb(state), { skipMaintenance: true });
    expect(provider).toHaveBeenCalledExactlyOnceWith(expect.any(String), expect.objectContaining({ method: "POST" }));
    expect(state.deliveries[0]?.status).toBe("published");
  });

  it("concilia por ID remoto mesmo com histórico indisponível", async () => {
    const state = buildBaseState();
    state.falhaHistorico = "erro";
    state.deliveries[0]!.remote_id = "remoto-1";
    reserve(state);
    const provider = vi.fn().mockResolvedValueOnce(Response.json({
      post: { _id: "remoto-1", platforms: [{ accountId: "dest-1", status: "published" }] },
    }));
    vi.stubGlobal("fetch", provider);
    await runMarketingWorker(createFakeMarketingDb(state), { skipMaintenance: true });
    expect(provider).toHaveBeenCalledExactlyOnceWith(expect.any(String), expect.objectContaining({ method: "GET" }));
    expect(state.deliveries[0]?.status).toBe("published");
  });

  it("reagenda sem perder a entrega quando recebe HTTP 429 (rate_limited)", async () => {
    const state = buildBaseState();
    state.claimedQueue = [
      { ...(state.deliveries[0] as unknown as Delivery), claimed_from_status: "queued" },
    ];

    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValueOnce(
        new Response(JSON.stringify({ error: "rate limit" }), {
          status: 429,
          headers: { "Retry-After": "120" },
        }),
      ),
    );

    const beforeMs = Date.now();
    await runMarketingWorker(createFakeMarketingDb(state), { skipMaintenance: true });

    expect(state.deliveries[0]?.status).toBe("queued");
    expect(state.deliveries[0]?.error_code).toBe("rate_limited");
    const nextAttemptMs = Date.parse(state.deliveries[0]?.next_attempt_at as string);
    expect(nextAttemptMs).toBeGreaterThanOrEqual(beforeMs + 120_000);
    expect(state.attempts[0]?.outcome).toBe("retryable_error");
  });

  it("bloqueia envio sem chamar HTTP se o grant da empresa foi revogado após o agendamento", async () => {
    const state = buildBaseState();
    state.grants[0]!.enabled = false; // Revogado após agendar!
    state.claimedQueue = [
      { ...(state.deliveries[0] as unknown as Delivery), claimed_from_status: "queued" },
    ];

    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);

    await runMarketingWorker(createFakeMarketingDb(state), { skipMaintenance: true });

    expect(fetchMock).not.toHaveBeenCalled();
    expect(state.deliveries[0]?.status).toBe("failed");
    expect(state.deliveries[0]?.error_code).toBe("marketing_destino_nao_autorizado");
  });
});

describe("Webhooks assinados, deduplicados, fora de ordem e interações sociais + diagnóstico", () => {
  const secret = "whsec_marketing_test_secret_123456";

  function signBody(body: string): string {
    return `sha256=${createHmac("sha256", secret).update(body, "utf8").digest("hex")}`;
  }

  function bancoDeRecibo(): InMemoryMarketingDbState {
    return {
      orgStatus: "active",
      posts: [{ id: "post", organization_id: "empresa", revision: 2, status: "processing",
        updated_at: "2027-01-01T09:00:00Z" }],
      deliveries: [{
        id: "entrega", organization_id: "empresa", post_id: "post", revision: 2,
        connection_id: "vinculo", destination_id: "perfil", provider: "zernio", platform: "instagram",
        status: "submitted", remote_id: "remoto", permalink: null, confirmed_at: null,
        updated_at: "2027-01-01T10:00:00Z",
      }],
      versions: [], claimedQueue: [], connections: [], destinations: [], grants: [], attempts: [],
      costs: [], heartbeats: [], webhookEvents: new Set(), interactions: [], contacts: [],
    };
  }

  async function notificar(state: InMemoryMarketingDbState, campos: Record<string, unknown>) {
    const rawBody = JSON.stringify({ event: "post.published", eventId: "evento", post: { _id: "remoto", ...campos } });
    return processMarketingProviderWebhook({
      provider: "zernio", rawBody, db: createFakeMarketingDb(state), secretOverride: secret,
      headers: new Headers({ "x-zernio-signature": signBody(rawBody) }),
    });
  }

  it.each(["instagram", "facebook"] as const)(
    "mantém a confirmação do último destino (%s) quando a leitura do worker ficou para trás",
    async (ultima) => {
      const state = bancoDeRecibo();
      const primeira = ultima === "instagram" ? "facebook" : "instagram";
      state.deliveries = [primeira, ultima].map((rede) => ({
        ...state.deliveries[0]!,
        id: "entrega-" + rede, platform: rede, destination_id: "destino-" + rede,
        remote_id: "recibo-" + rede, connection_id: "conexao-" + rede,
        // A entrega em recuperação já foi submetida. O lote do worker não a reserva outra vez.
        ...(rede === ultima ? { status: "sending", started_at: "2020-01-01T00:00:00Z" } : {}),
      }));

      async function confirmar(rede: string) {
        const rawBody = JSON.stringify({
          event: "post.published",
          eventId: "evento-" + rede,
          post: {
            _id: "recibo-" + rede, externalId: "entrega-" + rede,
            platforms: [{ platform: rede, accountId: "destino-" + rede, status: "published" }],
          },
        });
        return processMarketingProviderWebhook({
          provider: "zernio", rawBody, db: createFakeMarketingDb(state), secretOverride: secret,
          headers: new Headers({ "x-zernio-signature": signBody(rawBody) }),
        });
      }

      expect((await confirmar(primeira)).resolvedOrgId).toBe("empresa");
      expect(state.posts[0]!.status).toBe("processing");
      state.depoisDaLeituraDosEstados = async () => {
        expect(state.deliveries.map((d) => d.status)).toEqual(["published", "awaiting_reconciliation"]);
        expect((await confirmar(ultima)).resolvedOrgId).toBe("empresa");
        expect(state.posts[0]!.status).toBe("published");
      };
      const resultado = await runMarketingWorker(createFakeMarketingDb(state), { skipMaintenance: true });
      expect(resultado.processed).toBe(0);
      expect(resultado.recovered).toBe(1);
      expect(state.deliveries.map((d) => d.status)).toEqual(["published", "published"]);
      expect(state.posts[0]!.status).toBe("published");
      expect((await confirmar(ultima)).duplicate).toBe(true);
      expect(state.posts[0]!.status).toBe("published");
      expect(state.attempts.map((d) => d.delivery_id)).toEqual(["entrega-" + primeira, "entrega-" + ultima]);
    },
  );

  it("o worker não anuncia publicação completa com leitura truncada de dois destinos", async () => {
    const state = bancoDeRecibo();
    state.deliveries[0]!.status = "published";
    state.deliveries.push({
      ...state.deliveries[0]!, id: "entrega-2", platform: "facebook",
      destination_id: "outro-destino", remote_id: "outro-recibo",
      status: "sending", started_at: "2020-01-01T00:00:00Z",
    });
    state.cortarLeituraDosEstados = true;
    await expect(runMarketingWorker(createFakeMarketingDb(state), { skipMaintenance: true }))
      .rejects.toThrow("Não foi possível consolidar o resultado.");
    expect(state.posts[0]!.status).toBe("processing");
    expect(state.deliveries.map((d) => d.status)).toEqual(["published", "awaiting_reconciliation"]);
    expect(state.attempts).toHaveLength(0);
  });

  it("consolida os outros posts do lote mesmo se o primeiro continuar truncado", async () => {
    const state = bancoDeRecibo();
    const outra = { ...state.posts[0]!, id: "outro-post", status: "scheduled" };
    state.posts.push(outra);
    const pendente = { ...state.deliveries[0]!, status: "sending", started_at: "2020-01-01T00:00:00Z" };
    state.deliveries[0]!.status = "published";
    state.deliveries.push(
      { ...pendente, id: "segunda", destination_id: "pagina", platform: "facebook", remote_id: "r2" },
      { ...pendente, id: "proxima", post_id: outra.id, remote_id: "r3" },
    );
    state.cortarLeituraDosEstados = true;
    await expect(runMarketingWorker(createFakeMarketingDb(state), { skipMaintenance: true }))
      .rejects.toThrow("Não foi possível consolidar o resultado.");
    expect(state.posts[0]!.status).toBe("processing");
    expect(outra.status).toBe("processing");
    expect(state.attempts).toHaveLength(0);
  });

  const conta = { platform: "instagram", accountId: "perfil", status: "published" };
  it.each([
    { platforms: [{ ...conta, accountId: "outro" }] },
    { platforms: [{ ...conta, platform: "facebook" }] },
    { externalId: "outra-entrega", platforms: [conta] },
    { accountId: "outra-conta", platforms: [conta] },
    { platforms: [{ ...conta, status: "pending" }] },
    { platforms: [{ ...conta, status: "sem_estado" }] },
    { platforms: [conta, conta] }, { platforms: [] }, {},
  ])("não usa sucesso global sem recibo compatível para a conta do Instagram %#", async (dados) => {
    const state = bancoDeRecibo();
    const resposta = await notificar(state, dados);
    expect(resposta.resolvedOrgId).toBeFalsy();
    expect(state.attempts).toHaveLength(0);
    expect(state.deliveries[0]!.status).toBe("submitted");
    expect(state.posts[0]!.status).toBe("processing");
  });

  it("não confirma duas empresas quando o ID remoto e a conta coincidem", async () => {
    const state = bancoDeRecibo();
    state.deliveries.push({ ...state.deliveries[0]!, id: "outra-entrega", organization_id: "outra" });
    await notificar(state, { platforms: [conta] });
    expect(state.deliveries.map((x) => x.status)).toEqual(["submitted", "submitted"]);
    expect(state.attempts).toHaveLength(0);
  });

  it("aceita a conta estruturada e só altera a entrega referenciada", async () => {
    const state = bancoDeRecibo();
    state.deliveries.push({ ...state.deliveries[0]!, id: "outra-entrega", organization_id: "outra" });
    await notificar(state, { externalId: "entrega", platforms: [{ ...conta, accountId: { _id: "perfil" } }] });
    expect(state.deliveries.map((x) => x.status)).toEqual(["published", "submitted"]);
    expect(state.attempts).toHaveLength(1);
  });

  it.each(["read", "partial", "write", "wrong", "missing", "changed"] as const)(
    "não confirma nem registra tentativa de sucesso sem comprovar a atualização (%s)", async (fault) => {
      const state = bancoDeRecibo();
      state.webhookFault = fault;
      const r = await notificar(state, { platforms: [conta] });
      expect(r.ok).toBe(false);
      expect(state.deliveries[0]!.status).toBe(fault === "changed" ? "cancelled" : "submitted");
      expect(state.posts[0]!.status).toBe("processing");
      expect(state.attempts).toHaveLength(0);
      expect(state.eventos).toHaveLength(1);
      expect(state.eventos![0]!.processed_status).toBe("unconfirmed_delivery");
    });

  it("retoma a mesma chave só com o evento original e mantém a deduplicação após confirmar", async () => {
    const state = bancoDeRecibo();
    state.webhookFault = "write";
    const original = { platforms: [conta] };
    expect((await notificar(state, original)).httpStatus).toBe(503);
    delete state.webhookFault;
    const divergente = { platforms: [{ ...conta, status: "failed" }] };
    await expect(notificar(state, divergente)).resolves.toMatchObject({ ok: false, httpStatus: 409 });
    expect(state.attempts).toHaveLength(0);
    const retomada = await notificar(state, original);
    expect(retomada.ok).toBe(true);
    expect(retomada.duplicate).toBeFalsy();
    expect(state.deliveries[0]!.status).toBe("published");
    expect(state.posts[0]!.status).toBe("published");
    expect((await notificar(state, original)).duplicate).toBe(true);
    expect((await notificar(state, divergente)).httpStatus).toBe(409);
    expect(state.attempts).toHaveLength(1);
    expect(state.eventos).toHaveLength(1);
    expect(JSON.stringify(state.eventos![0]!.payload_summary)).not.toContain("perfil");
  });

  it("só uma das retomadas concorrentes pode gravar a entrega", async () => {
    const state = bancoDeRecibo();
    state.webhookFault = "read";
    const original = { platforms: [conta] };
    await notificar(state, original);
    delete state.webhookFault;
    const respostas = await Promise.all([notificar(state, original), notificar(state, original)]);
    expect(respostas.map((r) => r.httpStatus).sort()).toEqual([200, 503]);
    expect(state.attempts).toHaveLength(1);
    expect(state.eventos).toHaveLength(1);
    expect(state.eventos![0]!.processed_status).toBe("processed");
  });

  it("não reabre o evento em processamento ou uma falha antiga sem impressão do conteúdo", async () => {
    const state = bancoDeRecibo();
    const original = { platforms: [conta] };
    state.webhookFault = "read";
    await notificar(state, original);
    delete state.webhookFault;
    const evento = state.eventos![0]!;
    evento.processed_status = "processing";
    expect((await notificar(state, original)).httpStatus).toBe(503);
    evento.processed_status = "unconfirmed_delivery";
    evento.payload_summary = {};
    expect((await notificar(state, original)).ok).toBe(false);
    evento.processed_status = "processed";
    expect((await notificar(state, original)).duplicate).toBe(true);
    expect(state.deliveries[0]!.status).toBe("submitted");
    expect(state.attempts).toHaveLength(0);
  });

  it.each(["summary", "finish"] as const)("recupera somente a consolidação, sem segunda confirmação ou tentativa de envio (%s)", async (falha) => {
    const state = bancoDeRecibo();
    const original = { platforms: [conta] };
    state.webhookFault = falha;
    expect((await notificar(state, original)).httpStatus).toBe(503);
    const entrega = { ...state.deliveries[0] };
    expect(entrega.status).toBe("published");
    expect(state.eventos![0]!.processed_status).toBe("unconfirmed_summary");
    expect(state.posts[0]!.status).toBe(falha === "finish" ? "published" : "processing");
    const antes = { ...state.posts[0] };
    delete state.webhookFault;
    expect((await notificar(state, original)).ok).toBe(true);
    expect(state.deliveries[0]).toEqual(entrega);
    expect(state.posts[0]!.status).toBe("published");
    if (falha === "finish") expect(state.posts[0]).toEqual(antes);
    expect((await notificar(state, original)).duplicate).toBe(true);
    expect(state.attempts).toHaveLength(1);
  });

  it("preserva confirmação legada com ID único em outro canal", async () => {
    const state = bancoDeRecibo();
    state.deliveries[0]!.platform = "linkedin";
    await notificar(state, {});
    expect(state.deliveries[0]!.status).toBe("published");
  });

  it("registra o recibo da entrega, sem anunciar que alterou uma revisão posterior da postagem", async () => {
    const { audit } = await import("@/lib/audit");
    const state = bancoDeRecibo();
    state.posts[0]!.revision = 3;
    await notificar(state, { platforms: [conta] });
    expect(state.deliveries[0]!.status).toBe("published");
    expect(state.posts[0]!.status).toBe("processing");
    expect(audit).toHaveBeenCalledWith(expect.objectContaining({
      metadata: expect.objectContaining({ delivery_status: "published", post_status: null }),
    }));
  });

  it("valida HMAC em tempo constante, ignora duplicatas (23505) e impede regressão de entrega já publicada", async () => {
    const bodyPublished = JSON.stringify({
      eventId: "evt-pub-1",
      event: "post.published",
      post: {
        _id: "rem-10",
        platforms: [{ accountId: "dest-1", status: "published" }],
      },
    });

    expect(verifyMarketingWebhookSignature(bodyPublished, "sha256=deadbeef", secret)).toBe(false);
    expect(verifyMarketingWebhookSignature(bodyPublished, signBody(bodyPublished), secret)).toBe(
      true,
    );
    expect(canTransitionDeliveryStatusFromWebhook("published", "sending")).toBe(false);
    expect(canTransitionDeliveryStatusFromWebhook("published", "submitted")).toBe(false);

    const state: InMemoryMarketingDbState = {
      orgStatus: "active",
      posts: [{ id: "post-1", organization_id: "org-1", revision: 1, status: "processing" }],
      versions: [],
      deliveries: [
        {
          id: "del-10",
          organization_id: "org-1",
          post_id: "post-1",
          revision: 1,
          connection_id: "conn-1",
          destination_id: "dest-1",
          platform: "instagram",
          provider: "zernio",
          status: "submitted",
          remote_id: "rem-10",
          updated_at: "2027-01-01T10:00:00Z",
          permalink: null,
          confirmed_at: null,
        },
      ],
      claimedQueue: [],
      connections: [],
      destinations: [],
      grants: [
        {
          id: "grant-ig",
          organization_id: "org-1",
          connection_id: "conn-1",
          destination_uuid: "d-1",
          remote_destination_id: "dest-1",
          enabled: true,
          native_target_override: null,
        },
      ],
      attempts: [],
      costs: [],
      heartbeats: [],
      webhookEvents: new Set(),
      interactions: [],
      contacts: [
        {
          id: "contact-maria",
          organization_id: "org-1",
          is_anonymized: false,
          is_merged_into: null,
          social_identity: "maria_cliente",
        },
      ],
    };

    const db = createFakeMarketingDb(state);

    // 1. Confirma publicação pelo webhook
    const res1 = await processMarketingProviderWebhook({
      provider: "zernio",
      rawBody: bodyPublished,
      headers: new Headers({ "x-zernio-signature": signBody(bodyPublished) }),
      db,
      secretOverride: secret,
    });
    expect(res1.ok).toBe(true);
    expect(state.deliveries[0]?.status).toBe("published");

    // 2. Reenvio idêntico do mesmo evento retorna 200 duplicate sem reprocessar
    const resDup = await processMarketingProviderWebhook({
      provider: "zernio",
      rawBody: bodyPublished,
      headers: new Headers({ "x-zernio-signature": signBody(bodyPublished) }),
      db,
      secretOverride: secret,
    });
    expect(resDup).toMatchObject({ ok: true, httpStatus: 200, duplicate: true });

    // 3. Evento atrasado fora de ordem ("post.publishing") NÃO regride entrega já publicada!
    const bodyLate = JSON.stringify({
      eventId: "evt-late-0",
      event: "post.publishing",
      post: { _id: "rem-10", status: "publishing" },
    });
    const resLate = await processMarketingProviderWebhook({
      provider: "zernio",
      rawBody: bodyLate,
      headers: new Headers({ "x-zernio-signature": signBody(bodyLate) }),
      db,
      secretOverride: secret,
    });
    expect(resLate.ignoredOutOfOrder).toBe(true);
    expect(state.deliveries[0]?.status).toBe("published");

    // 4. Evento de comentário vincula post_id, delivery_id e contact_id automaticamente
    const bodyComment = JSON.stringify({
      eventId: "evt-comment-1",
      event: "comment.received",
      platform: "instagram",
      comment: {
        id: "ig-comm-55",
        postId: "rem-10",
        accountId: "dest-1",
        text: "Qual o valor do plano anual?",
        author: { username: "@maria_cliente", name: "Maria Silva" },
      },
    });
    const resComment = await processMarketingProviderWebhook({
      provider: "zernio",
      rawBody: bodyComment,
      headers: new Headers({ "x-zernio-signature": signBody(bodyComment) }),
      db,
      secretOverride: secret,
    });
    expect(resComment.ok).toBe(true);
    expect(state.interactions[0]).toMatchObject({
      organization_id: "org-1",
      post_id: "post-1",
      delivery_id: "del-10",
      contact_id: "contact-maria",
      interaction_kind: "comment",
      external_interaction_id: "ig-comm-55",
    });
  });

  it("diagnostica worker parado e conexões inválidas com status critical", async () => {
    const thirtyMinsAgo = new Date(Date.now() - 30 * 60_000).toISOString();
    const state: InMemoryMarketingDbState = {
      orgStatus: "active",
      posts: [],
      versions: [],
      deliveries: [
        {
          id: "d-overdue",
          organization_id: "org-1",
          status: "queued",
          next_attempt_at: thirtyMinsAgo,
          updated_at: thirtyMinsAgo,
        },
      ],
      claimedQueue: [],
      connections: [
        {
          id: "conn-inv",
          enabled: true,
          connection_state: "invalid",
          scope_mode: "selected",
          allowed_organization_ids: ["org-1"],
        },
      ],
      destinations: [],
      grants: [],
      attempts: [],
      costs: [],
      heartbeats: [
        {
          worker_name: "marketing-publish",
          last_started_at: thirtyMinsAgo,
          last_completed_at: thirtyMinsAgo,
          last_status: "ok",
        },
      ],
      webhookEvents: new Set(),
      interactions: [],
      contacts: [],
    };

    const health = await getMarketingOperationalHealth("org-1", createFakeMarketingDb(state));
    expect(health.status).toBe("critical");
    expect(health.workerStale).toBe(true);
    expect(health.overdueQueuedCount).toBe(1);
    expect(health.invalidConnectionsCount).toBe(1);
    expect(health.issues.map((i) => i.code)).toEqual(
      expect.arrayContaining(["worker_stale", "overdue_deliveries", "invalid_connections"]),
    );
  });
});


describe("Maton authorized subdestination", () => {
  const delivery = { destination_id: "maton:facebook:connection:page-A", platform: "facebook" };
  it("rejects replacing the authorized page with a request-controlled page", () => {
    expect(() => resolveMatonConnectionTarget(delivery, { native_target: "page-B" })).toThrow("Destino Maton divergente");
  });
  it("preserves the subdestination encoded in the grant", () => {
    expect(resolveMatonConnectionTarget(delivery, { native_target: "page-A" }).subTargetId).toBe("page-A");
  });
  it("accepts a server-resolved grant override, but rejects a different request target", () => {
    expect(resolveMatonConnectionTarget(delivery, {}, { nativeTargetOverride: "page-C" }).subTargetId).toBe("page-C");
    expect(() => resolveMatonConnectionTarget(delivery, { native_target: "page-B" }, { nativeTargetOverride: "page-C" })).toThrow("Destino Maton divergente");
  });
});
