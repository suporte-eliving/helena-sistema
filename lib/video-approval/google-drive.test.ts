import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  decryptWebhookSecret: vi.fn(),
  encryptWebhookSecret: vi.fn(),
}));

vi.mock("@/lib/webhooks/secrets", () => ({
  decryptWebhookSecret: mocks.decryptWebhookSecret,
  encryptWebhookSecret: mocks.encryptWebhookSecret,
}));

import { access } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

import { MediaTooLargeError } from "@/lib/messaging/media/types";

import {
  VideoTooLargeError,
  baixarArquivoDriveParaTemporario,
  baixarBufferArquivoDrive,
  resolverTransporteDriveMaton,
  sincronizarPastaDrive,
} from "./google-drive";
import { MAX_SOCIAL_VIDEO_BYTES } from "./types";

const ORG_A = "11111111-1111-4111-8111-111111111111";
const ORG_B = "22222222-2222-4222-8222-222222222222";

function criarDbMaton(opts: {
  connections: Array<Record<string, unknown>>;
  remoteConnectionId?: string | null;
}) {
  return {
    from: (table: string) => {
      if (table === "marketing_provider_connections") {
        return {
          select: () => ({
            eq: () => ({
              eq: () => ({
                order: async () => ({ data: opts.connections, error: null }),
              }),
            }),
          }),
        };
      }
      if (table === "marketing_drive_sources") {
        return {
          select: () => ({
            eq: () => ({
              maybeSingle: async () => ({
                data:
                  opts.remoteConnectionId !== undefined
                    ? { remote_connection_id: opts.remoteConnectionId }
                    : null,
                error: null,
              }),
            }),
          }),
        };
      }
      throw new Error(`Unexpected table ${table}`);
    },
  } as never;
}

const versaoDrive = "2026-10-01T12:00:00.000Z";
function destinosDaVersao(
  video: string, data: Array<Record<string, unknown>>, parcial = false, falha = false,
) {
  const filtros: Record<string, string> = {};
  return {
    select(_campos: string, opcoes: { count: string }) {
      expect(opcoes.count).toBe("exact");
      return this;
    },
    eq(k: string, v: string) { filtros[k] = v; return this; },
    then(resolver: (v: unknown) => void) {
      expect(filtros).toEqual({ organization_id: ORG_A, video_id: video });
      resolver({ data, count: data.length + Number(parcial), error: falha ? { message: "teste" } : null });
    },
  };
}

function atualizarComVersao(atualizados: string[], perdeuVersao = false) {
  const filtros: Record<string, string> = {};
  return {
    eq(campo: string, valor: string) { filtros[campo] = valor; return this; },
    select() { return this; },
    async maybeSingle() {
      expect(filtros).toMatchObject({ organization_id: ORG_A, updated_at: versaoDrive, status: "approved" });
      if (perdeuVersao) return { data: null, error: null };
      atualizados.push(filtros.id!);
      return { data: { id: filtros.id }, error: null };
    },
  };
}

describe("google-drive.ts — isolamento Maton multi-tenant, paginação >1000 vídeos e erro de tamanho", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.unstubAllGlobals();
    mocks.decryptWebhookSecret.mockResolvedValue("maton_api_key_secret");
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("bloqueia auto-descoberta no Maton para conexão compartilhada (scope_mode='all') sem remote_connection_id", async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);

    const db = criarDbMaton({
      connections: [
        {
          id: "conn-shared",
          credential_encrypted: "enc_maton",
          scope_mode: "all",
          allowed_organization_ids: null,
        },
      ],
      remoteConnectionId: null,
    });

    const transporte = await resolverTransporteDriveMaton(db, ORG_B);
    expect(transporte).toBeNull();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("bloqueia auto-descoberta no Maton para conexão multi-org (2+ allowed_organization_ids) sem remote_connection_id", async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);

    const db = criarDbMaton({
      connections: [
        {
          id: "conn-multi",
          credential_encrypted: "enc_maton",
          scope_mode: "selected",
          allowed_organization_ids: [ORG_A, ORG_B],
        },
      ],
      remoteConnectionId: null,
    });

    const transporte = await resolverTransporteDriveMaton(db, ORG_B);
    expect(transporte).toBeNull();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("usa remote_connection_id explícito da organização mesmo em conexão Maton compartilhada", async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);

    const db = criarDbMaton({
      connections: [
        {
          id: "conn-shared",
          credential_encrypted: "enc_maton",
          scope_mode: "all",
          allowed_organization_ids: null,
        },
      ],
      remoteConnectionId: "maton_conn_org_b",
    });

    const transporte = await resolverTransporteDriveMaton(db, ORG_B);
    expect(transporte).toEqual({
      filesBaseUrl: "https://gateway.maton.ai/google-drive/drive/v3/files",
      headers: {
        Authorization: "Bearer maton_api_key_secret",
        "Maton-Connection": "maton_conn_org_b",
      },
      via: "maton_gateway",
    });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("permite auto-descoberta somente quando a conexão Maton é exclusiva de uma única organização", async () => {
    const fetchMock = vi.fn(async () => {
      return new Response(
        JSON.stringify({
          connections: [
            { app: "google-drive", status: "ACTIVE", connection_id: "maton_exclusive_a" },
          ],
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    });
    vi.stubGlobal("fetch", fetchMock);

    const db = criarDbMaton({
      connections: [
        {
          id: "conn-org-a",
          credential_encrypted: "enc_maton",
          scope_mode: "selected",
          allowed_organization_ids: [ORG_A],
        },
      ],
      remoteConnectionId: null,
    });

    const transporte = await resolverTransporteDriveMaton(db, ORG_A);
    expect(transporte?.headers["Maton-Connection"]).toBe("maton_exclusive_a");
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it.each([
    ["approved", false, 1], ["approved", true, 0], ["publishing", false, 0], ["published", false, 0],
  ] as const)("pagina social_video_queue além de 1.000 itens sem duplicar, estado=%s corrida=%s", async (status, corrida, esperados) => {
    const rangesSolicitados: Array<[number, number]> = [];
    const insertsRecebidos: Array<Record<string, unknown>> = [];
    const updatesRecebidos: string[] = [];

    // 1.005 vídeos já existentes no banco
    const pagina1 = Array.from({ length: 1000 }, (_, i) => ({
      id: `vid_${i}`,
      drive_file_id: `drive_${i}`,
      updated_at: versaoDrive, status: "approved",
      caption_instagram: "ok",
      caption_tiktok: "ok",
      srt_content: null,
    }));
    const pagina2 = Array.from({ length: 5 }, (_, i) => ({
      id: `vid_${1000 + i}`,
      drive_file_id: `drive_${1000 + i}`,
      updated_at: versaoDrive, status,
      caption_instagram: "ok",
      caption_tiktok: "ok",
      srt_content: null,
    }));

    const db = {
      from: (table: string) => {
        if (table === "social_drive_sources") {
          return {
            select: () => ({
              eq: () => ({
                maybeSingle: async () => ({
                  data: {
                    id: "src_1",
                    root_folder_id: "root_folder_123456",
                    status: "connected",
                    oauth_access_token_encrypted: "enc_tok",
                    oauth_refresh_token_encrypted: "enc_ref",
                    token_expires_at: "2099-01-01T00:00:00Z",
                    default_cover_timestamp_ms: 1800,
                  },
                  error: null,
                }),
              }),
            }),
            update: () => ({
              eq: async () => ({ error: null }),
            }),
          };
        }
        if (table === "social_video_queue") {
          return {
            select: () => ({
              eq: () => ({
                order: () => ({
                  order: () => ({
                    range: async (from: number, to: number) => {
                      rangesSolicitados.push([from, to]);
                      if (from === 0) return { data: pagina1, error: null };
                      if (from === 1000) return { data: pagina2, error: null };
                      return { data: [], error: null };
                    },
                  }),
                }),
              }),
            }),
            update: () => atualizarComVersao(updatesRecebidos, corrida),
            upsert: (rows: Array<Record<string, unknown>>) => {
              insertsRecebidos.push(...rows);
              return {
                select: async () => ({ data: rows.map((_, idx) => ({ id: `new_${idx}` })), error: null }),
              };
            },
          };
        }
        if (table === "ad_tracking_links") {
          return {
            select: () => ({
              eq: () => ({
                eq: async () => ({ data: [], error: null }),
              }),
            }),
          };
        }
        throw new Error(`Unexpected table ${table}`);
      },
    } as never;

    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        return new Response(
          JSON.stringify({
            files: [
              // Item na página 2 (>1000) deve ser reconhecido como existente (atualizado, não reinserido)
              { id: "drive_1004", name: "VID-1004.mp4", mimeType: "video/mp4", size: "1024" },
              // Item realmente novo
              { id: "drive_new_1", name: "VID-NEW-1.mp4", mimeType: "video/mp4", size: "2048" },
            ],
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }),
    );

    const res = await sincronizarPastaDrive(db, ORG_A);

    expect(rangesSolicitados).toEqual([
      [0, 999],
      [1000, 1999],
    ]);
    expect(res.encontrados).toBe(2);
    expect(res.atualizados).toBe(esperados);
    expect(res.inseridos).toBe(1);
    expect(updatesRecebidos).toEqual(esperados ? ["vid_1004"] : []);
    expect(insertsRecebidos.map((r) => r.drive_file_id)).toEqual(["drive_new_1"]);
  });

  it.each([
    ["scheduled", "sem-versao", true],
    ["scheduled", "alterado", true],
    ["failed", "falha-sem-envio", true],
    ["failed", "parcial", false],
    ["failed", "ambigua", false],
    ["approved", "em-andamento", false],
    ["approved", "truncada", false],
    ["approved", "indisponivel", false],
    ["approved", "outra-empresa", false],
    ["scheduled", "versao-perdida", false],
  ] as const)("troca de bytes em %s (%s) exige revisão segura", async (status, caso, mudou) => {
    const video = {
      id: "local", drive_file_id: "drive_1004", status, updated_at: versaoDrive,
      drive_md5: caso === "sem-versao" ? null : "a".repeat(32),
      scheduled_for: "2027-03-01T14:00:00Z", caption_instagram: "Preservar", caption_tiktok: "Manter",
    };
    const tarefa = {
      organization_id: caso === "outra-empresa" ? ORG_B : ORG_A, video_id: video.id,
      status: caso === "parcial" ? "published" : caso === "em-andamento" ? "submitted" : "failed",
      error_message: caso === "ambigua" ? "Confirmação pendente. Confira a publicação antes de reenviar." : null,
    };
    const alteracoes: Record<string, unknown>[] = [];
    const db = {
      from(table: string) {
        if (table === "social_drive_sources") return {
          select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: {
            id: "src", root_folder_id: "root_folder_123456", status: "connected",
            oauth_access_token_encrypted: "enc_tok", token_expires_at: "2099-01-01T00:00:00Z",
          }, error: null }) }) }),
          update: () => ({ eq: async () => ({ error: null }) }),
        };
        if (table === "ad_tracking_links") return {
          select: () => ({ eq: () => ({ eq: async () => ({ data: [], error: null }) }) }),
        };
        if (table === "social_publish_jobs") {
          return destinosDaVersao(video.id, [tarefa], caso === "truncada", caso === "indisponivel");
        }
        if (table === "social_video_queue") return {
          select: () => ({ eq: () => ({ order: () => ({ order: () => ({
            range: async () => ({ data: [video], error: null }),
          }) }) }) }),
          update(patch: Record<string, unknown>) {
            const filtros: Record<string, string> = {};
            return {
              eq(k: string, v: string) { filtros[k] = v; return this; },
              select() { return this; },
              async maybeSingle() {
                expect(filtros).toMatchObject({ organization_id: ORG_A, id: video.id, status, updated_at: versaoDrive });
                if (caso === "versao-perdida") return { data: null, error: null };
                alteracoes.push(patch);
                return { data: { id: video.id }, error: null };
              },
            };
          },
        };
        throw new Error(table);
      },
    } as never;
    vi.stubGlobal("fetch", vi.fn(async () => Response.json({ files: [{
      id: video.drive_file_id, name: "VID-1004.mp4", mimeType: "video/mp4", md5Checksum: "b".repeat(32),
    }] })));
    const res = await sincronizarPastaDrive(db, ORG_A);
    expect(res.atualizados).toBe(mudou ? 1 : 0);
    if (mudou) {
      expect(alteracoes).toEqual([expect.objectContaining({
        status: "pending_approval", approved_at: null, approved_by: null, drive_md5: "b".repeat(32),
        next_retry_at: null, scheduled_for: null,
      })]);
      expect(alteracoes[0]).not.toHaveProperty("caption_instagram");
    } else {
      expect(alteracoes).toHaveLength(0);
    }
  });

  it("informa limite real de 150 MB no VideoTooLargeError mantendo compatibilidade instanceof MediaTooLargeError", async () => {
    const db = {
      from: (table: string) => {
        if (table === "social_drive_sources") {
          return {
            select: () => ({
              eq: () => ({
                maybeSingle: async () => ({
                  data: {
                    id: "src_1",
                    status: "connected",
                    oauth_access_token_encrypted: "enc_tok",
                    oauth_refresh_token_encrypted: null,
                    token_expires_at: "2099-01-01T00:00:00Z",
                  },
                  error: null,
                }),
              }),
            }),
          };
        }
        throw new Error(`Unexpected table ${table}`);
      },
    } as never;

    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        return new Response(null, {
          status: 200,
          headers: {
            "content-type": "video/mp4",
            "content-length": String(MAX_SOCIAL_VIDEO_BYTES + 10),
          },
        });
      }),
    );

    await expect(
      baixarBufferArquivoDrive(db, ORG_A, "file_huge", MAX_SOCIAL_VIDEO_BYTES),
    ).rejects.toSatisfy((err: unknown) => {
      expect(err).toBeInstanceOf(VideoTooLargeError);
      expect(err).toBeInstanceOf(MediaTooLargeError);
      expect((err as Error).message).toContain("150 MB");
      return true;
    });
  });

  it("faz streaming do vídeo para arquivo temporário em os.tmpdir(), valida limite por chunks e apaga em cleanup/erro", async () => {
    const db = {
      from: (table: string) => {
        if (table === "social_drive_sources") {
          return {
            select: () => ({
              eq: () => ({
                maybeSingle: async () => ({
                  data: {
                    id: "src_1",
                    status: "connected",
                    oauth_access_token_encrypted: "enc_tok",
                    oauth_refresh_token_encrypted: null,
                    token_expires_at: "2099-01-01T00:00:00Z",
                  },
                  error: null,
                }),
              }),
            }),
          };
        }
        throw new Error(`Unexpected table ${table}`);
      },
    } as never;

    // Caso 1: streaming bem-sucedido grava em os.tmpdir() e cleanup() remove o arquivo
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        const stream = new ReadableStream<Uint8Array>({
          start(controller) {
            controller.enqueue(new TextEncoder().encode("chunk-1-"));
            controller.enqueue(new TextEncoder().encode("chunk-2"));
            controller.close();
          },
        });
        return new Response(stream, {
          status: 200,
          headers: { "content-type": "video/mp4" },
        });
      }),
    );

    const temp = await baixarArquivoDriveParaTemporario(db, ORG_A, "file_ok", 1024);
    expect(path.dirname(temp.filePath)).toBe(os.tmpdir());
    expect(temp.sizeBytes).toBe(15);
    expect(temp.md5).toBe("442cde53b07d85fc10bced6c49a3008a");
    expect(temp.contentType).toBe("video/mp4");
    await expect(access(temp.filePath)).resolves.toBeUndefined();
    await temp.cleanup();
    await expect(access(temp.filePath)).rejects.toThrow();

    // Caso 2: stream sem Content-Length que excede maxBytes lança VideoTooLargeError e não vaza arquivo
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        const stream = new ReadableStream<Uint8Array>({
          start(controller) {
            controller.enqueue(new Uint8Array(60));
            controller.enqueue(new Uint8Array(60));
            controller.close();
          },
        });
        return new Response(stream, {
          status: 200,
          headers: { "content-type": "video/mp4" },
        });
      }),
    );

    await expect(
      baixarArquivoDriveParaTemporario(db, ORG_A, "file_over", 100),
    ).rejects.toBeInstanceOf(VideoTooLargeError);
  });

  it("pula UPDATE no-op em vídeos inalterados, limita concorrência de downloads e faz upsert incremental em lotes", async () => {
    const updatesRecebidos: string[] = [];
    const lotesUpsert: number[] = [];
    let downloadsEmVoo = 0;
    let picoDownloadsEmVoo = 0;

    const alteracoes: Array<Record<string, unknown>> = [];
    // 2 existentes: 1 totalmente inalterado e 1 com md5 alterado
    const existentes = [
      {
        id: "vid_same",
        drive_file_id: "drive_same",
        drive_file_name: "VID-SAME.mp4",
        drive_md5: "a".repeat(32),
        drive_web_view_link: "https://drive.google.com/file/d/drive_same",
        drive_thumbnail_link: "https://lh3.example.com/same.jpg",
        size_bytes: 5000,
        drive_srt_file_id: "srt_same",
        drive_caption_file_id: "txt_same",
        character_name: "Geral",
        updated_at: versaoDrive, status: "approved",
        caption_instagram: "Legenda já salva",
        caption_tiktok: "Legenda já salva",
        srt_content: "1\n00:00:00,000 --> 00:00:01,000\nOi",
      },
      {
        id: "vid_changed",
        drive_file_id: "drive_changed",
        drive_file_name: "VID-CHANGED.mp4",
        drive_md5: "b".repeat(32),
        drive_web_view_link: "https://drive.google.com/file/d/drive_changed",
        drive_thumbnail_link: "https://lh3.example.com/changed.jpg",
        size_bytes: 5000,
        drive_srt_file_id: null,
        drive_caption_file_id: null,
        character_name: "Geral",
        updated_at: versaoDrive, status: "approved",
        caption_instagram: "Ok",
        caption_tiktok: "Ok",
        srt_content: null,
      },
    ];

    // 65 novos vídeos com arquivos .txt e .srt para testar concorrência <= 8 e upsert incremental (< 65 por lote)
    const arquivosDrive: Array<Record<string, unknown>> = [
      {
        id: "drive_same",
        name: "VID-SAME.mp4",
        mimeType: "video/mp4",
        size: "5000",
        md5Checksum: "a".repeat(32),
        webViewLink: "https://drive.google.com/file/d/drive_same",
        thumbnailLink: "https://lh3.example.com/same.jpg",
      },
      { id: "srt_same", name: "VID-SAME.srt", mimeType: "text/plain", size: "40" },
      { id: "txt_same", name: "VID-SAME_legenda_post.txt", mimeType: "text/plain", size: "40" },
      {
        id: "drive_changed",
        name: "VID-CHANGED.mp4",
        mimeType: "video/mp4",
        size: "5000",
        md5Checksum: "c".repeat(32),
        webViewLink: "https://drive.google.com/file/d/drive_changed",
        thumbnailLink: "https://lh3.example.com/changed.jpg",
      },
    ];
    for (let i = 0; i < 65; i += 1) {
      arquivosDrive.push(
        { id: `new_vid_${i}`, name: `VID-NEW-${i}.mp4`, mimeType: "video/mp4", size: "1024" },
        { id: `new_txt_${i}`, name: `VID-NEW-${i}_legenda_post.txt`, mimeType: "text/plain", size: "20" },
        { id: `new_srt_${i}`, name: `VID-NEW-${i}.srt`, mimeType: "text/plain", size: "20" },
      );
    }

    const db = {
      from: (table: string) => {
        if (table === "social_drive_sources") {
          return {
            select: () => ({
              eq: () => ({
                maybeSingle: async () => ({
                  data: {
                    id: "src_1",
                    root_folder_id: "root_folder_123456",
                    status: "connected",
                    oauth_access_token_encrypted: "enc_tok",
                    oauth_refresh_token_encrypted: "enc_ref",
                    token_expires_at: "2099-01-01T00:00:00Z",
                    default_cover_timestamp_ms: 1800,
                  },
                  error: null,
                }),
              }),
            }),
            update: () => ({ eq: async () => ({ error: null }) }),
          };
        }
        if (table === "social_publish_jobs") {
          return destinosDaVersao("vid_changed", []);
        }
        if (table === "social_video_queue") {
          return {
            select: () => ({
              eq: () => ({
                order: () => ({
                  order: () => ({
                    range: async (from: number) => ({
                      data: from === 0 ? existentes : [],
                      error: null,
                    }),
                  }),
                }),
              }),
            }),
            update: (patch: Record<string, unknown>) => {
              alteracoes.push(patch);
              return atualizarComVersao(updatesRecebidos);
            },
            upsert: (rows: Array<Record<string, unknown>>) => {
              lotesUpsert.push(rows.length);
              return {
                select: async () => ({ data: rows.map((_, idx) => ({ id: `ins_${idx}` })), error: null }),
              };
            },
          };
        }
        if (table === "ad_tracking_links") {
          return {
            select: () => ({
              eq: () => ({ eq: async () => ({ data: [], error: null }) }),
            }),
          };
        }
        throw new Error(`Unexpected table ${table}`);
      },
    } as never;

    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url.includes("alt=media")) {
          downloadsEmVoo += 1;
          picoDownloadsEmVoo = Math.max(picoDownloadsEmVoo, downloadsEmVoo);
          await new Promise((r) => setTimeout(r, 5));
          downloadsEmVoo -= 1;
          return new Response("Legenda teste", {
            status: 200,
            headers: { "content-type": "text/plain" },
          });
        }
        return new Response(JSON.stringify({ files: arquivosDrive }), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }),
    );

    const res = await sincronizarPastaDrive(db, ORG_A);

    expect(res.encontrados).toBe(67);
    expect(res.inseridos).toBe(65);
    expect(res.atualizados).toBe(1);
    // Vídeo inalterado (`vid_same`) NÃO recebeu UPDATE no-op; apenas `vid_changed` recebeu UPDATE
    expect(updatesRecebidos).toEqual(["vid_changed"]);
    expect(alteracoes).toEqual([expect.objectContaining({
      status: "pending_approval", drive_md5: "c".repeat(32), scheduled_for: null,
      approved_by: null, approved_at: null, next_retry_at: null, retry_count: 0,
    })]);
    // Concorrência de downloads auxiliares limitada a <= 8 (e > 1 para provar paralelismo real)
    expect(picoDownloadsEmVoo).toBeGreaterThan(1);
    expect(picoDownloadsEmVoo).toBeLessThanOrEqual(8);
    // Upserts gravados incrementalmente em lotes <= 50 (e não 1 único lote de 65)
    expect(lotesUpsert.length).toBeGreaterThanOrEqual(2);
    expect(Math.max(...lotesUpsert)).toBeLessThanOrEqual(50);
    expect(lotesUpsert.reduce((a, b) => a + b, 0)).toBe(65);
  });
});
