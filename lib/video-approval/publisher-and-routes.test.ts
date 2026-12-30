import { access, writeFile, unlink } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

import { NextRequest } from "next/server";
import type { SupabaseClient } from "@supabase/supabase-js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  publicarMidiaCanaisSociaisCrm: vi.fn(),
  consultarStatusPostCrm: vi.fn(),
  listarContasPublicacaoCrm: vi.fn(),
  validarContasPublicacaoDaOrg: vi.fn(),
  baixarBufferArquivoDrive: vi.fn(),
  baixarArquivoDriveParaTemporario: vi.fn(),
  configuracaoOAuthDrive: vi.fn(),
  temDriveConectadoViaMaton: vi.fn(),
  idsDeOrgsParadas: vi.fn(),
  dispararAlertaOperacionalParaEquipe: vi.fn(),
  requireRole: vi.fn(),
  requireSupportWrite: vi.fn(),
  createAdminClient: vi.fn(),
  audit: vi.fn(),
}));

// Estes contratos exercitam a grade de vídeos habilitada. Os cenários de pausa
// e troca de modo têm uma prova específica em fila-de-videos.test.ts.
vi.mock("@/lib/video-approval/fila-de-videos", () => ({ motivoDaPausaDeVideos: () => null }));

vi.mock("@/lib/channels/social/publicacao", () => ({
  publicarMidiaCanaisSociaisCrm: mocks.publicarMidiaCanaisSociaisCrm,
  consultarStatusPostCrm: mocks.consultarStatusPostCrm,
  listarContasPublicacaoCrm: mocks.listarContasPublicacaoCrm,
  validarContasPublicacaoDaOrg: mocks.validarContasPublicacaoDaOrg,
}));

vi.mock("./google-drive", () => ({
  CAMINHO_CALLBACK_DRIVE: "/api/v1/videos/drive/callback",
  baixarBufferArquivoDrive: mocks.baixarBufferArquivoDrive,
  baixarArquivoDriveParaTemporario: mocks.baixarArquivoDriveParaTemporario,
  configuracaoOAuthDrive: mocks.configuracaoOAuthDrive,
  temDriveConectadoViaMaton: mocks.temDriveConectadoViaMaton,
}));

vi.mock("@/lib/organizacao/operante", () => ({
  idsDeOrgsParadas: mocks.idsDeOrgsParadas,
}));

vi.mock("@/lib/escalacao/alerta-operacional-equipe", () => ({
  dispararAlertaOperacionalParaEquipe: mocks.dispararAlertaOperacionalParaEquipe,
}));

vi.mock("@/lib/auth/require-role", () => ({
  requireRole: mocks.requireRole,
}));

vi.mock("@/lib/impersonate/support", () => ({
  requireSupportWrite: mocks.requireSupportWrite,
}));

vi.mock("@/lib/supabase/admin", () => ({
  createAdminClient: mocks.createAdminClient,
}));

vi.mock("@/lib/audit", () => ({
  audit: mocks.audit,
}));

import { RecusaDeContaAntesDoEnvio, SocialError } from "@/lib/channels/social/client";
import { CONFERIR_ENVIO, REVER_CONTA } from "./confirmacao";
import { PATCH as patchVideo } from "@/app/api/v1/videos/[id]/route";
import { POST as approveVideo } from "@/app/api/v1/videos/[id]/approve/route";
import { POST as bulkApproveVideos } from "@/app/api/v1/videos/bulk-approve/route";
import { PUT as putConfig } from "@/app/api/v1/videos/config/route";

import { processarPublicacoesPendentes, publicarVideoDaFila } from "./publisher";

const ORG_A = "11111111-1111-4111-8111-111111111111";
const USER_ID = "22222222-2222-4222-8222-222222222222";
const VIDEO_1 = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const VIDEO_2 = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const TRACKING_OTHER_ORG = "99999999-9999-4999-8999-999999999999";
const TRACKING_DISABLED = "88888888-8888-4888-8888-888888888888";

describe("publisher.ts — bloqueio de link desativado/localhost e recuperação de deadlock >2h", () => {
  const prevAppUrl = process.env.NEXT_PUBLIC_APP_URL;

  beforeEach(() => {
    vi.clearAllMocks();
    mocks.idsDeOrgsParadas.mockResolvedValue([]);
    mocks.dispararAlertaOperacionalParaEquipe.mockResolvedValue({
      inboxCreated: false,
      whatsappSentCount: 0,
    });
    mocks.baixarBufferArquivoDrive.mockResolvedValue({
      buffer: Buffer.from("mp4bytes"),
      contentType: "video/mp4",
      sizeBytes: 8,
    });
    mocks.baixarArquivoDriveParaTemporario.mockImplementation(async () => {
      const filePath = path.join(
        os.tmpdir(),
        `helena-test-video-${Date.now()}-${Math.random().toString(16).slice(2)}.tmp`,
      );
      await writeFile(filePath, Buffer.from("mp4bytes"));
      return {
        filePath,
        contentType: "video/mp4",
        sizeBytes: 8,
        md5: "972786765939a488b1480dd5caff7e5e",
        cleanup: async () => {
          await unlink(filePath).catch(() => undefined);
        },
      };
    });
    mocks.validarContasPublicacaoDaOrg.mockResolvedValue(undefined);
    mocks.temDriveConectadoViaMaton.mockResolvedValue(false);
    mocks.publicarMidiaCanaisSociaisCrm.mockResolvedValue({
      ok: true,
      postId: "post_root_1",
      submittedAt: new Date().toISOString(),
      results: [
        {
          platform: "facebook",
          accountId: "fb_1",
          contentType: "reel",
          status: "published",
          postId: "post_root_1",
          permalink: "https://fb.example.com/1",
          error: null,
        },
      ],
    });
  });

  afterEach(() => {
    if (prevAppUrl === undefined) {
      delete process.env.NEXT_PUBLIC_APP_URL;
    } else {
      process.env.NEXT_PUBLIC_APP_URL = prevAppUrl;
    }
  });

  type Linha = Record<string, unknown>;
  type FalhaReserva = "mudou" | "adiado" | "recibo" | "reserva" | "erro" | "antes-do-envio" | "ultimo-update" | "recusa-sem-recibo";
  function criarDbPublicacao(opts: {
    trackingEnabled: boolean;
    observar?: { video?: Linha; job?: Linha };
    falha?: FalhaReserva;
    video?: Linha;
    job?: Linha;
    semJob?: boolean;
    parcial?: boolean;
    anterior?: Linha;
    truncado?: boolean;
    leituraFinalTruncada?: boolean;
    limpar?: () => void;
    upload?: () => void;
    vinculo?: () => string;
    antesDaReserva?: (video: Linha) => void;
    conferirReserva?: (filtros: Linha) => void;
  }) {
    const inicial = "2026-01-01T00:00:00.000Z";
    const video: Linha = {
      id: VIDEO_1, organization_id: ORG_A, approved_by: null, drive_file_id: "drive_1", drive_file_name: "v1.mp4",
      drive_md5: "972786765939a488b1480dd5caff7e5e",
      character_name: "Ana", title: "Título Vídeo", caption_instagram: "Legenda base",
      caption_tiktok: "Legenda TikTok", status: "approved", publish_mode: "immediate",
      target_accounts: (opts.parcial ? ["fb_1", "fb_2"] : ["fb_1"]).map((accountId) => ({
        platform: "facebook", accountId, contentType: "reel",
      })),
      tiktok_options: {}, cover_timestamp_ms: 1800, tracking_link_id: TRACKING_DISABLED,
      scheduled_for: null, retry_count: 0, next_retry_at: null, last_error: null, updated_at: inicial,
      ...opts.video,
    };
    if (opts.falha === "adiado") {
      video.status = "scheduled";
      video.publish_mode = "manual";
      video.scheduled_for = new Date(Date.now() + 86_400_000).toISOString();
    }
    const job: Linha = {
      id: "job_fb", organization_id: ORG_A, video_id: VIDEO_1, platform: "facebook", account_id: "fb_1",
      content_type: "reel", status: "queued", attempts: 0, updated_at: inicial, error_message: null,
      submitted_at: null, published_at: null, external_post_id: null, permalink: null,
      ...opts.job,
    };
    // As leituras entregam uma cópia. UPDATE com filtro divergente retorna
    // zero linhas, exatamente como o contrato que protege dois operadores.
    function consultar(linha: Linha, patch?: Linha) {
      const filtros = new Map<string, unknown>();
      const aplicar = () => {
        if (linha === video && patch && video.status !== "publishing") opts.antesDaReserva?.(video);
        if (linha === video && patch?.status === "publishing" && opts.falha === "mudou") {
          video.updated_at = "2026-01-02T00:00:00.000Z";
        }
        if (linha === video && !patch && video.status === "publishing") {
          opts.conferirReserva?.(Object.fromEntries(filtros));
        }
        if (linha === video && !patch && video.status === "publishing" && opts.falha === "antes-do-envio") {
          video.status = "rejected";
        }
        if (linha === job && patch?.status === "submitting" && opts.falha === "erro") {
          return { data: null, error: { message: "Erro simulado" } };
        }
        const semLinha = (linha === job && opts.semJob) ||
          (linha === job && patch?.status === "submitting" && opts.falha === "reserva") ||
          (linha === job && patch?.status === "published" && opts.falha === "recibo") ||
          (linha === job && patch?.status === "failed" && opts.falha === "recusa-sem-recibo") ||
          (linha === video && patch?.status === "published" && opts.falha === "ultimo-update");
        if (semLinha || [...filtros].some(([k, v]) => linha[k] !== v)) return { data: null, error: null };
        if (patch) {
          if (linha === job) {
            expect(filtros.get("organization_id")).toBe(ORG_A);
            expect(filtros.get("video_id")).toBe(VIDEO_1);
            expect(filtros.get("id")).toBe("job_fb");
            expect(filtros.get("status")).toBe(job.status);
            expect(filtros.get("attempts")).toBe(job.attempts);
            if (patch.status === "submitting") expect(filtros.get("updated_at")).toBe(job.updated_at);
          } else {
            expect(filtros.get("organization_id")).toBe(ORG_A);
            expect(filtros.get("id")).toBe(VIDEO_1);
            expect(filtros.get("status")).toBe(video.status);
            expect(filtros.get("updated_at")).toBe(video.updated_at);
          }
          Object.assign(linha, patch);
          if (opts.observar) opts.observar[linha === video ? "video" : "job"] = { ...linha };
        }
        return { data: { ...linha }, error: null };
      };
      const chain = {
        eq: (k: string, valor: unknown) => { filtros.set(k, valor); return chain; },
        is: (k: string, valor: null) => { filtros.set(k, valor); return chain; },
        select: () => chain,
        maybeSingle: async () => aplicar(),
        then: (resolve: (v: unknown) => void) => {
          const r = aplicar();
          const dados = r.data ? [r.data] : [];
          if (opts.parcial && linha === job && !patch) {
            dados.push({
              ...job, id: "ja-publicado", status: "published", external_post_id: "post-anterior",
              account_id: "fb_2", published_at: inicial, error_message: null,
            });
          }
          if (opts.anterior && linha === job && !patch) dados.push({ ...opts.anterior });
          const incompleto = opts.truncado || (opts.leituraFinalTruncada && job.status === "published");
          resolve({ ...r, data: dados, count: dados.length + Number(Boolean(incompleto)) });
        },
      };
      return chain;
    }
    const db = {
      storage: {
        getBucket: async () => ({ data: { id: "social-media" }, error: null }),
        from: () => ({
          upload: async () => { opts.upload?.(); return { error: null }; },
          createSignedUrl: async () => ({
            data: { signedUrl: "https://storage.example.com/signed.mp4" },
            error: null,
          }),
          remove: async () => { opts.limpar?.(); return { error: null }; },
        }),
      },
      from: (table: string) => {
        if (table === "user_organizations") {
          const filtros: Linha = {};
          const consulta = {
            select: () => consulta,
            eq: (k: string, v: unknown) => { filtros[k] = v; return consulta; },
            is: (k: string, v: null) => { filtros[k] = v; return consulta; },
            maybeSingle: async () => {
              expect(filtros).toEqual({ user_id: USER_ID, organization_id: ORG_A, revoked_at: null });
              const valor = opts.vinculo?.();
              if (valor === "erro") return { data: null, error: { message: "Falha simulada" } };
              if (valor === "ausente") return { data: null, error: null };
              return { data: {
                organization_id: valor === "outra-empresa" ? TRACKING_OTHER_ORG : ORG_A,
                user_id: valor === "outra-pessoa" ? VIDEO_2 : USER_ID,
                revoked_at: valor === "revogado" ? inicial : null,
                role: ["outra-empresa", "outra-pessoa", "revogado"].includes(valor ?? "") ? "admin" : valor,
              }, error: null };
            },
          };
          return consulta;
        }
        if (table === "social_video_queue" || table === "social_publish_jobs") {
          const linha = table === "social_video_queue" ? video : job;
          return {
            upsert: async () => ({ error: null }),
            select: () => consultar(linha),
            update: (patch: Linha) => consultar(linha, patch),
          };
        }
        if (table === "social_drive_sources") {
          return {
            select: () => ({
              eq: () => ({
                maybeSingle: async () => ({
                  data: {
                    default_targets: [],
                    character_targets: {},
                    default_tiktok_options: {},
                    default_cover_timestamp_ms: 1800,
                    auto_append_tracking_link: true,
                  },
                  error: null,
                }),
              }),
            }),
          };
        }
        if (table === "ad_tracking_links") {
          return {
            select: () => ({
              eq: () => ({
                eq: () => ({
                  maybeSingle: async () => ({
                    data: { id: TRACKING_DISABLED, enabled: opts.trackingEnabled },
                    error: null,
                  }),
                }),
              }),
            }),
          };
        }
        throw new Error(`Unexpected table ${table}`);
      },
    };
    return db as never;
  }

  it.each([
    [null, false], ["incompleto", false], ["a".repeat(32), false],
    [null, true], ["a".repeat(32), true],
  ] as const)("não publica se a referência %s diverge do vídeo, parcial=%s", async (referencia, parcial) => {
    const observar: { video?: Linha; job?: Linha } = {};
    const upload = vi.fn();
    const retorno = await publicarVideoDaFila(criarDbPublicacao({
      trackingEnabled: false, video: { drive_md5: referencia }, observar, parcial, upload,
    }), ORG_A, VIDEO_1);
    expect(retorno).toMatchObject({ ok: false, status: "failed" });
    expect(observar.video).toMatchObject({ status: "failed", drive_md5: referencia, next_retry_at: null });
    expect(retorno.error).toContain(parcial ? "entregas já registradas" : "Sincronize");
    expect(upload).not.toHaveBeenCalled();
    expect(mocks.publicarMidiaCanaisSociaisCrm).not.toHaveBeenCalled();
    if (referencia?.length === 32) {
      expect(observar.job).toMatchObject({ status: "failed", id: "job_fb" });
      const temporario = await mocks.baixarArquivoDriveParaTemporario.mock.results[0]?.value;
      expect(temporario.filePath).toBeTruthy();
      await expect(access(temporario.filePath)).rejects.toThrow();
    } else {
      expect(observar.job).toBeUndefined();
      expect(mocks.baixarArquivoDriveParaTemporario).not.toHaveBeenCalled();
    }
  });

  it.each(["revogado", "ausente", "viewer", "outra-empresa", "outra-pessoa", "ai_operator"])(
    "interrompe novos envios antes da reserva quando o vínculo fica %s", async (situacao) => {
      const observar: { video?: Linha; job?: Linha } = {};
      const retorno = await publicarVideoDaFila(criarDbPublicacao({
        trackingEnabled: false, observar, vinculo: () => situacao,
        video: { approved_by: USER_ID, status: "scheduled", scheduled_for: "2026-01-01T00:00:00Z" },
      }), ORG_A, VIDEO_1);
      expect(retorno).toMatchObject({ ok: false, status: "failed" });
      expect(observar.video).toMatchObject({
        status: "failed", approved_by: USER_ID, next_retry_at: null,
        last_error: expect.stringContaining("assumir o envio"),
      });
      expect(observar.job).toBeUndefined();
      expect(mocks.baixarArquivoDriveParaTemporario).not.toHaveBeenCalled();
      expect(mocks.publicarMidiaCanaisSociaisCrm).not.toHaveBeenCalled();
    },
  );

  it.each(["erro", "mudou", "outro-autor", "em-curso", "incerto"])(
    "preserva a fila em caso de leitura inconclusiva, concorrência ou conciliação (%s)", async (cenario) => {
      const observar: { video?: Linha; job?: Linha } = {};
      const retorno = await publicarVideoDaFila(criarDbPublicacao({
        trackingEnabled: false, observar,
        vinculo: () => cenario === "erro" ? "erro" : cenario === "outro-autor" ? "agent" : "revogado",
        video: { approved_by: USER_ID },
        job: cenario === "em-curso" ? { status: "submitted", external_post_id: "externo" } :
          cenario === "incerto" ? { status: "failed", error_message: "Confirmação pendente. Confira a publicação antes de reenviar." } : {},
        antesDaReserva: (v) => {
          if (cenario === "mudou") v.updated_at = "2026-05-02T00:00:00Z";
          if (cenario === "outro-autor") v.approved_by = null;
        },
      }), ORG_A, VIDEO_1);
      expect(retorno).toMatchObject({ ok: false, status: "skipped" });
      expect(observar).toEqual({});
      expect(mocks.baixarArquivoDriveParaTemporario).not.toHaveBeenCalled();
      expect(mocks.publicarMidiaCanaisSociaisCrm).not.toHaveBeenCalled();
    },
  );

  it.each(["revogado", "erro"])("reconfere o acesso após preparar o arquivo (%s)", async (situacao) => {
    const observar: { video?: Linha; job?: Linha } = {};
    const vinculo = vi.fn().mockReturnValueOnce("agent").mockReturnValue(situacao);
    const retorno = await publicarVideoDaFila(criarDbPublicacao({
      trackingEnabled: false, observar, vinculo, parcial: true, video: { approved_by: USER_ID },
    }), ORG_A, VIDEO_1);
    expect(vinculo).toHaveBeenCalledTimes(2);
    expect(mocks.baixarArquivoDriveParaTemporario).toHaveBeenCalledTimes(1);
    expect(retorno).toMatchObject({ ok: false, status: "failed" });
    expect(observar.video).toMatchObject({ status: "failed", next_retry_at: null });
    expect(observar.job).toMatchObject({ id: "job_fb", status: "failed", submitted_at: null });
    expect(mocks.publicarMidiaCanaisSociaisCrm).not.toHaveBeenCalled();
  });

  it.each(["agent", "manager", "admin", "token"])(
    "uma aprovação válida envia só o destino restante (%s)", async (papel) => {
      const vinculo = vi.fn(() => papel);
      const retorno = await publicarVideoDaFila(criarDbPublicacao({
        trackingEnabled: false, vinculo, parcial: true,
        video: {
          approved_by: papel === "token" ? null : USER_ID,
          target_accounts: ["fb_1", "fb_2"].map((accountId) => ({ platform: "facebook", accountId, contentType: "reel" })),
        },
      }), ORG_A, VIDEO_1);
      expect(retorno).toMatchObject({ ok: true, status: "published" });
      expect(vinculo).toHaveBeenCalledTimes(papel === "token" ? 0 : 2);
      expect(mocks.publicarMidiaCanaisSociaisCrm).toHaveBeenCalledTimes(1);
      expect(mocks.publicarMidiaCanaisSociaisCrm.mock.calls[0]?.[2].targets).toEqual([
        expect.objectContaining({ accountId: "fb_1" }),
      ]);
    },
  );

  it("mantém comprovante publicado mesmo sem a versão antiga no Drive", async () => {
    const retorno = await publicarVideoDaFila(criarDbPublicacao({
      trackingEnabled: false, video: { drive_md5: null },
      job: { status: "published", external_post_id: "post-anterior" },
    }), ORG_A, VIDEO_1);
    expect(retorno).toMatchObject({ ok: true, status: "published" });
    expect(mocks.baixarArquivoDriveParaTemporario).not.toHaveBeenCalled();
    expect(mocks.publicarMidiaCanaisSociaisCrm).not.toHaveBeenCalled();
  });

  it.each(["mudou", "adiado", "reserva", "erro", "antes-do-envio"] as const)(
    "não envia quando a reserva ou o horário mudam (%s)",
    async (falha) => {
      const observar: { video?: Linha; job?: Linha } = {};
      const res = await publicarVideoDaFila(criarDbPublicacao({ trackingEnabled: false, observar, falha }), ORG_A, VIDEO_1);
      expect(res.ok).toBe(false);
      expect(mocks.publicarMidiaCanaisSociaisCrm).not.toHaveBeenCalled();
      if (falha !== "antes-do-envio") expect(mocks.baixarArquivoDriveParaTemporario).not.toHaveBeenCalled();
      if (falha === "mudou" || falha === "adiado") expect(observar.video).toBeUndefined();
    },
  );

  it.each([
    { semJob: true },
    { job: { status: "submitting" } },
    { job: { status: "failed", error_message: "Confirmação pendente. Confira a publicação antes de reenviar." } },
    { video: { status: "rejected" } },
    { video: { status: "published", target_accounts: [] } },
    { video: { status: "failed", next_retry_at: null } },
  ])("recusa publicação sem reserva íntegra ou em estado final (%j)", async (opcoes) => {
    const res = await publicarVideoDaFila(criarDbPublicacao({ trackingEnabled: false, ...opcoes }), ORG_A, VIDEO_1);
    expect(res.ok).toBe(false);
    expect(mocks.publicarMidiaCanaisSociaisCrm).not.toHaveBeenCalled();
  });

  it.each(["recibo", "ultimo-update"] as const)("não confirma gravação perdida após o envio (%s)", async (falha) => {
    const observar: { video?: Linha; job?: Linha } = {};
    const res = await publicarVideoDaFila(criarDbPublicacao({ trackingEnabled: false, observar, falha }), ORG_A, VIDEO_1);
    expect(mocks.publicarMidiaCanaisSociaisCrm).toHaveBeenCalledOnce();
    expect(res.status).not.toBe("published");
    expect(observar.video?.next_retry_at).toBeNull();
    if (falha === "recibo") {
      expect(observar.video?.last_error).toContain("Confira a publicação");
      expect(observar.job?.status).toBe("submitting");
    }
  });

  it.each(["conta", "formato", "duplicado", "vazio"] as const)(
    "não usa o recibo geral ou de outro destino (%s)", async (motivo) => {
      const rec = {
        platform: "facebook", accountId: motivo === "conta" ? "fb_2" : "fb_1",
        contentType: motivo === "formato" ? "story" : "reel", status: "published",
        postId: "publicacao-externa", error: null,
      };
      mocks.publicarMidiaCanaisSociaisCrm.mockResolvedValueOnce({
        ok: true, postId: "global", submittedAt: new Date().toISOString(),
        results: motivo === "vazio" ? [] : motivo === "duplicado" ? [rec, rec] : [rec],
      });
      const observar: { video?: Linha; job?: Linha } = {};
      const res = await publicarVideoDaFila(criarDbPublicacao({ trackingEnabled: false, observar }), ORG_A, VIDEO_1);
      expect(res.status).toBe("failed");
      expect(observar.job?.external_post_id).toBeNull();
      expect(observar.video?.next_retry_at).toBeNull();
      expect(mocks.publicarMidiaCanaisSociaisCrm).toHaveBeenCalledOnce();
    },
  );

  function recusaAnterior(): Linha {
    return {
      id: "job-anterior", organization_id: ORG_A, video_id: VIDEO_1, platform: "facebook",
      account_id: "fb_2", content_type: "reel", attempts: 1, status: "failed",
      updated_at: "2026-01-01T00:00:00Z", error_message: REVER_CONTA, permalink: null,
      submitted_at: null, published_at: null, external_post_id: null,
    };
  }

  it("uma aprovação com outro destino encerra só o envio vigente e preserva a recusa anterior", async () => {
    const observar: { video?: Linha; job?: Linha } = {};
    const anterior = recusaAnterior();
    const db = criarDbPublicacao({
      trackingEnabled: false, anterior, observar, vinculo: () => "agent", video: { approved_by: USER_ID },
    });
    expect(await publicarVideoDaFila(db, ORG_A, VIDEO_1)).toMatchObject({ ok: true, status: "published" });
    expect(observar.video).toMatchObject({ status: "published", last_error: null, next_retry_at: null });
    expect(observar.job).toMatchObject({ status: "published", account_id: "fb_1" });
    expect(anterior).toEqual(recusaAnterior());
    expect((await publicarVideoDaFila(db, ORG_A, VIDEO_1)).status).toBe("skipped");
    expect(mocks.publicarMidiaCanaisSociaisCrm).toHaveBeenCalledExactlyOnceWith(
      db, ORG_A, expect.objectContaining({ targets: [expect.objectContaining({ accountId: "fb_1" })] }),
    );
  });

  it.each([
    { status: "submitting" }, { status: "submitted" }, { status: "published" },
    { error_message: CONFERIR_ENVIO }, { error_message: "sem classificação" },
    { permalink: "https://social.example.test/1" }, { external_post_id: "anterior" },
    { submitted_at: "2026-01-01T00:00:00Z" }, { published_at: "2026-01-01T00:00:00Z" },
    { attempts: 0 }, { video_id: VIDEO_2 }, { organization_id: TRACKING_OTHER_ORG },
  ] as const)("mudar o destino não anula entrega, dúvida ou histórico incoerente %o", async (extra) => {
    const observar: { video?: Linha; job?: Linha } = {};
    const anterior = { ...recusaAnterior(), ...extra };
    const db = criarDbPublicacao({ trackingEnabled: false, anterior, observar });
    expect(await publicarVideoDaFila(db, ORG_A, VIDEO_1)).toMatchObject({ ok: false, error: CONFERIR_ENVIO });
    expect(observar.video).toMatchObject({ last_error: CONFERIR_ENVIO, next_retry_at: null });
    expect(observar.job).toBeUndefined();
    expect(mocks.publicarMidiaCanaisSociaisCrm).not.toHaveBeenCalled();
    expect(mocks.baixarArquivoDriveParaTemporario).not.toHaveBeenCalled();
  });

  it("uma leitura final incompleta não apaga o vídeo nem autoriza um segundo envio", async () => {
    const observar: { video?: Linha; job?: Linha } = {};
    const limpar = vi.fn();
    const db = criarDbPublicacao({
      trackingEnabled: false, observar, limpar, anterior: recusaAnterior(), leituraFinalTruncada: true,
    });
    expect(await publicarVideoDaFila(db, ORG_A, VIDEO_1)).toMatchObject({
      ok: false, status: "publishing", error: CONFERIR_ENVIO,
    });
    expect(observar.video).toMatchObject({ last_error: CONFERIR_ENVIO, next_retry_at: null });
    expect(observar.job).toMatchObject({ status: "published", account_id: "fb_1" });
    expect(limpar).not.toHaveBeenCalled();
    expect((await publicarVideoDaFila(db, ORG_A, VIDEO_1)).status).toBe("skipped");
    expect(mocks.publicarMidiaCanaisSociaisCrm).toHaveBeenCalledOnce();
  });

  it.each(["truncado", "recibo", "versão"])("reconfere a troca de conta antes de publicar (%s)", async (caso) => {
    const anterior = recusaAnterior();
    const observar: { video?: Linha; job?: Linha } = {};
    const upload = vi.fn(() => {
      if (caso === "recibo") anterior.external_post_id = "anterior";
      else anterior.updated_at = "2026-01-02T12:00:00Z";
    });
    const db = criarDbPublicacao({ trackingEnabled: false, anterior, observar, upload, truncado: caso === "truncado" });
    expect(await publicarVideoDaFila(db, ORG_A, VIDEO_1)).toMatchObject({ ok: false, error: CONFERIR_ENVIO });
    expect(upload).toHaveBeenCalledTimes(caso === "truncado" ? 0 : 1);
    expect(observar.video).toMatchObject({ last_error: CONFERIR_ENVIO, next_retry_at: null });
    expect(mocks.publicarMidiaCanaisSociaisCrm).not.toHaveBeenCalled();
  });

  it("a recusa local não inicia retentativa e a nova aprovação preserva o destino já publicado", async () => {
    const observar: { video?: Linha; job?: Linha } = {};
    const destinos = ["fb_1", "fb_2"].map((accountId) => ({ platform: "facebook", accountId, contentType: "reel" }));
    const db = criarDbPublicacao({
      trackingEnabled: false, observar, parcial: true,
      video: { target_accounts: destinos, retry_count: 1 },
    });
    mocks.publicarMidiaCanaisSociaisCrm.mockRejectedValueOnce(new RecusaDeContaAntesDoEnvio("Conta inativa.", 403));
    expect(await publicarVideoDaFila(db, ORG_A, VIDEO_1)).toMatchObject({
      ok: false, status: "failed", error: REVER_CONTA,
    });
    expect(observar.video).toMatchObject({
      status: "failed", retry_count: 1, last_error: REVER_CONTA, next_retry_at: null,
    });
    expect(observar.job).toMatchObject({
      status: "failed", error_message: REVER_CONTA, attempts: 1, submitted_at: null, external_post_id: null,
    });
    expect(await publicarVideoDaFila(db, ORG_A, VIDEO_1)).toMatchObject({ ok: false, status: "skipped" });
    expect(mocks.publicarMidiaCanaisSociaisCrm).toHaveBeenCalledOnce();

    // A pessoa corrigiu a conta e aprovou de novo. Apenas o destino recusado pode ser enviado.
    const reaberto = criarDbPublicacao({
      trackingEnabled: false, observar, parcial: true, vinculo: () => "agent",
      video: { ...observar.video, status: "approved", last_error: null, approved_by: USER_ID },
      job: observar.job,
    });
    expect(await publicarVideoDaFila(reaberto, ORG_A, VIDEO_1)).toMatchObject({ ok: true, status: "published" });
    expect(observar.job).toMatchObject({ status: "published", attempts: 2, error_message: null });
    expect(mocks.publicarMidiaCanaisSociaisCrm).toHaveBeenCalledTimes(2);
    for (const [, orgId, envio] of mocks.publicarMidiaCanaisSociaisCrm.mock.calls) {
      expect(orgId).toBe(ORG_A);
      expect(envio.targets).toEqual([expect.objectContaining({ accountId: "fb_1", contentType: "reel" })]);
    }
  });

  it.each([
    new SocialError("Conta inativa.", 403),
    new SocialError("Conta inativa.", 422),
    new SocialError("Sem resposta", 502, 408),
    new SocialError("Sem resposta", 502, 409),
    new Error("Conexão encerrada"),
  ])("um erro comum não prova recusa prévia, mesmo com mensagem ou código iguais (%s)", async (erro) => {
    const observar: { video?: Linha; job?: Linha } = {};
    const db = criarDbPublicacao({ trackingEnabled: false, observar });
    mocks.publicarMidiaCanaisSociaisCrm.mockRejectedValueOnce(erro);
    expect(await publicarVideoDaFila(db, ORG_A, VIDEO_1)).toMatchObject({
      ok: false, status: "failed", error: CONFERIR_ENVIO,
    });
    expect(observar.video).toMatchObject({ last_error: CONFERIR_ENVIO, next_retry_at: null });
    expect(observar.job).toMatchObject({ status: "failed", error_message: CONFERIR_ENVIO });
    expect((await publicarVideoDaFila(db, ORG_A, VIDEO_1)).status).toBe("skipped");
    expect(mocks.publicarMidiaCanaisSociaisCrm).toHaveBeenCalledOnce();
  });

  it("a recusa sem confirmação de gravação mantém a conferência e não tenta outra vez", async () => {
    const observar: { video?: Linha; job?: Linha } = {};
    const db = criarDbPublicacao({ trackingEnabled: false, observar, falha: "recusa-sem-recibo" });
    mocks.publicarMidiaCanaisSociaisCrm.mockRejectedValueOnce(new RecusaDeContaAntesDoEnvio("Rede incorreta.", 422));
    expect(await publicarVideoDaFila(db, ORG_A, VIDEO_1)).toMatchObject({
      ok: false, status: "publishing", error: CONFERIR_ENVIO,
    });
    expect(observar.job?.status).toBe("submitting");
    expect(observar.video).toMatchObject({ last_error: CONFERIR_ENVIO, next_retry_at: null });
    expect((await publicarVideoDaFila(db, ORG_A, VIDEO_1)).status).toBe("skipped");
    expect(mocks.publicarMidiaCanaisSociaisCrm).toHaveBeenCalledOnce();
  });

  it.each([true, false])("só reage a uma recusa confirmada com nova tentativa (incerto=%s)", async (incerto) => {
    const observar: { video?: Record<string, unknown>; job?: Record<string, unknown> } = {};
    mocks.publicarMidiaCanaisSociaisCrm.mockResolvedValueOnce({
      ok: false,
      postId: "id-de-outro-lote",
      submittedAt: new Date().toISOString(),
      results: [{
        platform: "facebook", accountId: "fb_1", contentType: "reel", status: "failed",
        error: "Falhou", resultadoIncerto: incerto, postId: null, permalink: null,
      }],
    });
    const res = await publicarVideoDaFila(criarDbPublicacao({ trackingEnabled: false, observar }), ORG_A, VIDEO_1);
    expect(res.status).toBe("failed");
    expect(mocks.publicarMidiaCanaisSociaisCrm).toHaveBeenCalledOnce();
    expect(observar.job?.external_post_id).toBeNull();
    if (incerto) {
      expect(observar.video?.next_retry_at).toBeNull();
      expect(observar.video?.last_error).toContain("Confira a publicação");
    } else {
      expect(observar.video?.retry_count).toBe(1);
      expect(observar.video?.next_retry_at).toEqual(expect.any(String));
    }
  });

  it("omite link rastreável da legenda quando ad_tracking_links.enabled=false ou NEXT_PUBLIC_APP_URL é localhost", async () => {
    process.env.NEXT_PUBLIC_APP_URL = "https://app.helena.com.br";
    await publicarVideoDaFila(criarDbPublicacao({ trackingEnabled: false }), ORG_A, VIDEO_1);
    const captionDisabled = mocks.publicarMidiaCanaisSociaisCrm.mock.calls[0]?.[2]
      ?.captionsByPlatform?.facebook as string;
    expect(captionDisabled).toBe("Legenda base");
    expect(captionDisabled).not.toContain("/api/v1/rastreio/");

    mocks.publicarMidiaCanaisSociaisCrm.mockClear();
    process.env.NEXT_PUBLIC_APP_URL = "http://localhost:3000";
    await publicarVideoDaFila(criarDbPublicacao({ trackingEnabled: true }), ORG_A, VIDEO_1);
    const captionLocalhost = mocks.publicarMidiaCanaisSociaisCrm.mock.calls[0]?.[2]
      ?.captionsByPlatform?.facebook as string;
    expect(captionLocalhost).toBe("Legenda base");
    expect(captionLocalhost).not.toContain("localhost");
  });

  it("encerra deadlock de jobs submitted há >2h (external_post_id=null e erro persistente 404/5xx) e limpa storage", async () => {
    const tresHorasAtras = new Date(Date.now() - 3 * 60 * 60_000).toISOString();
    const removedPaths: string[] = [];
    const jobUpdates: Array<{ id: string; patch: Record<string, unknown> }> = [];
    const videoUpdates: Array<{ id: string; patch: Record<string, unknown> }> = [];

    mocks.consultarStatusPostCrm.mockRejectedValue(new Error("HTTP 404 Not Found"));

    let jobSelectStage = 0;
    const db = {
      storage: {
        from: () => ({
          remove: async (paths: string[]) => {
            removedPaths.push(...paths);
            return { error: null };
          },
        }),
      },
      from: (table: string) => {
        if (table === "social_video_queue") {
          return {
            select: (cols: string) => {
              if (cols === "id, organization_id, retry_count, updated_at, target_accounts") {
                return {
                  eq: () => ({
                    lte: () => ({
                      limit: () => ({
                        eq: async () => ({
                          data: [
                            {
                              id: VIDEO_1,
                              organization_id: ORG_A,
                              retry_count: 0,
                              updated_at: tresHorasAtras,
                            },
                          ],
                          error: null,
                        }),
                      }),
                    }),
                  }),
                };
              }
              if (cols === "retry_count, updated_at, status, target_accounts") {
                return {
                  eq: () => ({
                    eq: () => ({
                      maybeSingle: async () => ({ data: { retry_count: 1, status: "publishing", updated_at: tresHorasAtras }, error: null }),
                    }),
                  }),
                };
              }
              const chain: Record<string, unknown> = {};
              chain.in = () => chain;
              chain.eq = () => chain;
              chain.or = () => chain;
              chain.lt = () => chain;
              chain.lte = () => chain;
              chain.order = () => chain;
              chain.limit = () => chain;
              chain.then = (resolve: (v: unknown) => void) => resolve({ data: [], error: null });
              return chain;
            },
            update: (patch: Record<string, unknown>) => {
              let targetId = "";
              const chain: Record<string, unknown> = {};
              chain.eq = (col: string, val: string) => {
                if (col === "id") targetId = val;
                return chain;
              };
              chain.select = () => chain;
              chain.is = () => chain;
              chain.maybeSingle = async () => {
                videoUpdates.push({ id: targetId, patch });
                return { data: { id: targetId }, error: null };
              };
              return chain;
            },
          };
        }
        if (table === "social_publish_jobs") {
          return {
            select: (cols: string) => {
              jobSelectStage += 1;
              if (cols.includes("account_label, content_type") && jobSelectStage === 1) {
                // travado VIDEO_1 com external_post_id = null há 3h
                return {
                  eq: () => ({
                    eq: async () => ({
                      data: [
                        {
                          id: "job_null_post", organization_id: ORG_A, video_id: VIDEO_1,
                          account_id: "ig_1", platform: "instagram", content_type: "reel",
                          status: "submitted",
                          external_post_id: null,
                          submitted_at: tresHorasAtras,
                          updated_at: tresHorasAtras,
                        },
                      ],
                      error: null, count: 1,
                    }),
                  }),
                };
              }
              if (cols.includes("submitted_at, created_at, updated_at") && !cols.includes("platform")) {
                // queryJobsSemPostId
                const chain: Record<string, unknown> = {};
                chain.eq = () => chain;
                chain.is = () => chain;
                chain.lte = () => chain;
                chain.limit = () => chain;
                chain.then = (resolve: (v: unknown) => void) => resolve({ data: [], error: null });
                return chain;
              }
              if (cols.includes("external_post_id, permalink") && !cols.includes("account_label")) {
                // queryJobs com external_post_id travado em 404 há 3h (VIDEO_2)
                const chain: Record<string, unknown> = {};
                chain.eq = () => chain;
                chain.not = () => chain;
                chain.order = () => chain;
                chain.limit = () => chain;
                chain.then = (resolve: (v: unknown) => void) =>
                  resolve({
                    data: [
                      {
                        id: "job_404_post",
                        organization_id: ORG_A,
                        video_id: VIDEO_2,
                        platform: "instagram",
                        account_id: "ig_1",
                        content_type: "reel",
                        external_post_id: "post_missing",
                        permalink: null,
                        status: "submitted",
                        submitted_at: tresHorasAtras,
                        updated_at: tresHorasAtras,
                      },
                    ],
                    error: null,
                  });
                return chain;
              }
              // videosAfetados check para VIDEO_2
              return {
                eq: () => ({
                  eq: async () => ({
                    count: 1, data: [
                      {
                        id: "job_404_post", organization_id: ORG_A, video_id: VIDEO_2,
                        account_id: "ig_1", platform: "instagram", content_type: "reel",
                        status: "failed",
                        error_message: jobUpdates.find((u) => u.id === "job_404_post")?.patch.error_message,
                      },
                    ],
                    error: null,
                  }),
                }),
              };
            },
            update: (patch: Record<string, unknown>) => {
              let targetId = "";
              const chain: Record<string, unknown> = {};
              chain.eq = (col: string, val: string) => {
                if (col === "id") targetId = val;
                return chain;
              };
              chain.select = () => chain;
              chain.is = () => chain;
              chain.maybeSingle = async () => {
                jobUpdates.push({ id: targetId, patch });
                return { data: { id: targetId }, error: null };
              };
              return chain;
            },
          };
        }
        if (table === "social_drive_sources") {
          const chain: Record<string, unknown> = {};
          chain.select = () => chain;
          chain.gt = () => chain;
          chain.eq = () => chain;
          chain.then = (resolve: (v: unknown) => void) => resolve({ data: [], error: null });
          return chain;
        }
        throw new Error(`Unexpected table ${table}`);
      },
    } as never;

    const res = await processarPublicacoesPendentes(db, { orgId: ORG_A });

    expect(res.falhas).toBe(2);
    expect(res.statusAtualizados).toBe(2);
    expect(jobUpdates.map((u) => [u.id, u.patch.status])).toEqual([
      ["job_null_post", "failed"],
      ["job_404_post", "failed"],
    ]);
    expect(videoUpdates.map((u) => [u.id, u.patch.status])).toEqual([
      [VIDEO_1, "failed"],
      [VIDEO_2, "failed"],
    ]);
    for (const { patch } of videoUpdates) {
      expect(patch.next_retry_at).toBeNull();
      expect(patch.last_error).toContain("Confira a publicação");
    }
    // Ambos os arquivos temporários MP4 foram limpos do storage
    expect(removedPaths).toContain(`${ORG_A}/video-approval/${VIDEO_1}.mp4`);
    expect(removedPaths).toContain(`${ORG_A}/video-approval/${VIDEO_2}.mp4`);
  });

  it("exclui orgsParadas no SQL em queryVencidos, queryRetries, queryJobsSemPostId e queryJobs para evitar starvation global", async () => {
    const ORG_SUSPENDED = "99999999-9999-4999-8999-999999999991";
    mocks.idsDeOrgsParadas.mockResolvedValue([ORG_SUSPENDED]);

    const filtrosNotInAplicados: Array<{ tabela: string; valor: string }> = [];
    const videosVencidosBanco = [
      ...Array.from({ length: 5 }, (_, i) => ({
        id: `vid_susp_${i}`,
        organization_id: ORG_SUSPENDED,
      })),
      { id: VIDEO_1, organization_id: ORG_A },
    ];

    const conferiuReserva = vi.fn();
    const envio = criarDbPublicacao({
      trackingEnabled: false, conferirReserva: conferiuReserva,
      video: {
        status: "scheduled", publish_mode: "manual", scheduled_for: new Date(Date.now() - 60_000).toISOString(),
        tracking_link_id: null,
      },
    }) as unknown as SupabaseClient;
    const db = {
      storage: {
        getBucket: async () => ({ data: { id: "social-media" }, error: null }),
        from: () => ({
          upload: async () => ({ error: null }),
          createSignedUrl: async () => ({
            data: { signedUrl: "https://storage.example.com/signed.mp4" },
            error: null,
          }),
          remove: async () => ({ error: null }),
        }),
      },
      from: (table: string) => {
        if (table === "social_video_queue") {
          return {
            select: (cols: string) => {
              if (cols.includes("drive_file_id") || cols === "id" || cols === "id, approved_by") {
                return envio.from(table).select(cols);
              }
              let excludedIds = new Set<string>();
              let lim = 20;
              let isVencidos = false;
              let isRetries = false;
              const chain: Record<string, unknown> = {};
              chain.in = (col: string, vals: string[]) => {
                if (col === "status" && vals.includes("scheduled")) isVencidos = true;
                return chain;
              };
              chain.eq = (col: string, val: string) => {
                if (col === "status" && val === "failed") isRetries = true;
                return chain;
              };
              chain.or = () => chain;
              chain.lt = () => chain;
              chain.lte = () => chain;
              chain.order = () => chain;
              chain.limit = (n: number) => {
                lim = n;
                return chain;
              };
              chain.not = (col: string, op: string, val: string) => {
                if (col === "organization_id" && op === "in") {
                  filtrosNotInAplicados.push({
                    tabela: isRetries ? "social_video_queue:retries" : isVencidos ? "social_video_queue:vencidos" : "social_video_queue:travados",
                    valor: val,
                  });
                  excludedIds = new Set(val.replace(/^\(|\)$/g, "").split(",").filter(Boolean));
                }
                return chain;
              };
              chain.then = (resolve: (v: unknown) => void) => {
                if (isVencidos) {
                  const filtrados = videosVencidosBanco
                    .filter((v) => !excludedIds.has(v.organization_id))
                    .slice(0, lim);
                  resolve({ data: filtrados, error: null });
                  return;
                }
                resolve({ data: [], error: null });
              };
              return chain;
            },
            update: (patch: Linha) => envio.from(table).update(patch),
          };
        }
        if (table === "social_drive_sources") {
          const chain: Record<string, unknown> = {};
          chain.select = () => chain;
          chain.eq = () => ({
            maybeSingle: async () => ({
              data: {
                default_targets: [],
                character_targets: {},
                default_tiktok_options: {},
                default_cover_timestamp_ms: 1800,
                auto_append_tracking_link: false,
              },
              error: null,
            }),
          });
          chain.gt = () => chain;
          chain.not = () => chain;
          chain.then = (resolve: (v: unknown) => void) => resolve({ data: [], error: null });
          return chain;
        }
        if (table === "social_publish_jobs") {
          return {
            upsert: async () => ({ error: null }),
            select: (cols: string) => {
              if (cols.includes("external_post_id, permalink, error_message")) {
                return envio.from(table).select(cols);
              }
              const isOrfaos = cols.includes("submitted_at, created_at, updated_at") && !cols.includes("platform");
              const chain: Record<string, unknown> = {};
              chain.eq = () => chain;
              chain.is = () => chain;
              chain.lte = () => chain;
              chain.order = () => chain;
              chain.limit = () => chain;
              chain.not = (col: string, op: string, val: string) => {
                if (col === "organization_id" && op === "in") {
                  filtrosNotInAplicados.push({
                    tabela: isOrfaos ? "social_publish_jobs:sem_post_id" : "social_publish_jobs:polling",
                    valor: val,
                  });
                }
                return chain;
              };
              chain.then = (resolve: (v: unknown) => void) => resolve({ data: [], error: null });
              return chain;
            },
            update: (patch: Linha) => envio.from(table).update(patch),
          };
        }
        throw new Error(`Unexpected table ${table}`);
      },
    } as never;

    const resumo = await processarPublicacoesPendentes(db, { limite: 5 });

    // Org A NÃO sofreu starvation apesar de 5 vídeos vencidos da ORG_SUSPENDED
    expect(resumo.processados).toBe(1);
    expect(resumo.publicados).toBe(1);
    expect(conferiuReserva).toHaveBeenCalledTimes(1);
    expect(conferiuReserva).toHaveBeenCalledWith({
      id: VIDEO_1, organization_id: ORG_A, status: "publishing", updated_at: expect.any(String),
    });
    expect(mocks.publicarMidiaCanaisSociaisCrm).toHaveBeenCalledTimes(1);
    expect(mocks.publicarMidiaCanaisSociaisCrm.mock.calls[0]?.[1]).toBe(ORG_A);
    expect(filtrosNotInAplicados).toEqual([
      { tabela: "social_video_queue:travados", valor: `(${ORG_SUSPENDED})` },
      { tabela: "social_video_queue:vencidos", valor: `(${ORG_SUSPENDED})` },
      { tabela: "social_video_queue:retries", valor: `(${ORG_SUSPENDED})` },
      { tabela: "social_publish_jobs:sem_post_id", valor: `(${ORG_SUSPENDED})` },
      { tabela: "social_publish_jobs:polling", valor: `(${ORG_SUSPENDED})` },
    ]);
  });

  it("faz upload via streaming com duplex='half', limpa arquivo temporário em erro e serializa uploads pesados pelo semáforo", async () => {
    const tempFilesCriados: string[] = [];
    const corposUpload: unknown[] = [];
    const opcoesUpload: Array<Record<string, unknown>> = [];
    let uploadsAtivos = 0;
    let picoUploadsAtivos = 0;

    mocks.baixarArquivoDriveParaTemporario.mockImplementation(async () => {
      const filePath = path.join(
        os.tmpdir(),
        `helena-stream-test-${Date.now()}-${Math.random().toString(16).slice(2)}.tmp`,
      );
      await writeFile(filePath, Buffer.from("conteudo-stream-mp4"));
      tempFilesCriados.push(filePath);
      return {
        filePath,
        contentType: "video/mp4",
        sizeBytes: 19,
        md5: "2972b8a1316ac8ad2618ad58ab39c0ba",
        cleanup: async () => {
          await unlink(filePath).catch(() => undefined);
        },
      };
    });

    const criarDbUpload = (opts: { falharUpload?: boolean; atrasoMs?: number }) => {
      const base = criarDbPublicacao({ trackingEnabled: false, video: { drive_md5: "2972b8a1316ac8ad2618ad58ab39c0ba" } }) as unknown as {
        from: (t: string) => unknown;
        storage: Record<string, unknown>;
      };
      return {
        from: base.from,
        storage: {
          getBucket: async () => ({ data: { id: "social-media" }, error: null }),
          from: () => ({
            upload: async (_path: string, body: unknown, options?: Record<string, unknown>) => {
              uploadsAtivos += 1;
              picoUploadsAtivos = Math.max(picoUploadsAtivos, uploadsAtivos);
              corposUpload.push(body);
              opcoesUpload.push(options ?? {});
              if (opts.atrasoMs) {
                await new Promise((r) => setTimeout(r, opts.atrasoMs));
              }
              uploadsAtivos -= 1;
              if (opts.falharUpload) {
                return { error: { message: "storage falhou" } };
              }
              return { error: null };
            },
            createSignedUrl: async () => ({
              data: { signedUrl: "https://storage.example.com/signed.mp4" },
              error: null,
            }),
            remove: async () => ({ error: null }),
          }),
        },
      } as never;
    };

    // Duas publicações concorrentes no mesmo processo devem ser serializadas (pico === 1)
    const [r1, r2] = await Promise.all([
      publicarVideoDaFila(criarDbUpload({ atrasoMs: 30 }), ORG_A, VIDEO_1),
      publicarVideoDaFila(criarDbUpload({ atrasoMs: 30 }), ORG_A, VIDEO_1),
    ]);

    expect(r1.ok).toBe(true);
    expect(r2.ok).toBe(true);
    expect(picoUploadsAtivos).toBe(1);
    expect(corposUpload[0]).toBeInstanceOf(ReadableStream);
    expect(opcoesUpload[0]?.duplex).toBe("half");

    // Em falha no upload ao Storage, o arquivo temporário em disco DEVE ser apagado no finally
    const rFail = await publicarVideoDaFila(criarDbUpload({ falharUpload: true }), ORG_A, VIDEO_1);
    expect(rFail.ok).toBe(false);
    expect(tempFilesCriados).toHaveLength(3);
    for (const filePath of tempFilesCriados) {
      await expect(access(filePath)).rejects.toThrow();
    }
  });
});

describe("API Routes — proteção IDOR em trackingLinkId e limite diário incluindo publicados de hoje", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.useRealTimers();
    mocks.requireSupportWrite.mockResolvedValue(null);
    mocks.requireRole.mockResolvedValue({
      ok: true,
      user: { id: USER_ID, idioma: "pt-BR" },
      org: { orgId: ORG_A, role: "admin" },
    });
    mocks.audit.mockResolvedValue(undefined);
    mocks.validarContasPublicacaoDaOrg.mockResolvedValue(undefined);
    mocks.temDriveConectadoViaMaton.mockResolvedValue(false);
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("bloqueia IDOR cross-tenant (404) ao informar trackingLinkId de outra org em PATCH /videos/[id] e POST /videos/[id]/approve", async () => {
    const db = {
      from: (table: string) => {
        if (table === "ad_tracking_links") {
          return {
            select: () => ({
              eq: () => ({
                eq: () => ({
                  maybeSingle: async () => ({ data: null, error: null }),
                }),
              }),
            }),
          };
        }
        if (table === "social_video_queue") {
          return {
            select: () => ({
              eq: () => ({
                eq: () => ({
                  maybeSingle: async () => ({
                    data: {
                      id: VIDEO_1,
                      organization_id: ORG_A,
                      character_name: "Ana",
                      status: "pending_approval", drive_md5: "e".repeat(32),
                      target_accounts: [{ platform: "instagram", accountId: "ig_1" }],
                    },
                    error: null,
                  }),
                }),
              }),
            }),
          };
        }
        if (table === "social_drive_sources") {
          return {
            select: () => ({
              eq: () => ({
                maybeSingle: async () => ({
                  data: {
                    daily_limit: 4,
                    timezone: "America/Sao_Paulo",
                    publish_slots: ["09:00", "14:00"],
                    default_targets: [{ platform: "instagram", accountId: "ig_1" }],
                    character_targets: {},
                  },
                  error: null,
                }),
              }),
            }),
          };
        }
        throw new Error(`Unexpected table ${table}`);
      },
    };
    mocks.createAdminClient.mockReturnValue(db);

    const patchReq = new NextRequest(`https://app.helena.com.br/api/v1/videos/${VIDEO_1}`, {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ trackingLinkId: TRACKING_OTHER_ORG }),
    });
    const patchRes = await patchVideo(patchReq, { params: Promise.resolve({ id: VIDEO_1 }) });
    expect(patchRes.status).toBe(404);

    const approveReq = new NextRequest(
      `https://app.helena.com.br/api/v1/videos/${VIDEO_1}/approve`,
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ mode: "auto_grid", trackingLinkId: TRACKING_OTHER_ORG }),
      },
    );
    const approveRes = await approveVideo(approveReq, {
      params: Promise.resolve({ id: VIDEO_1 }),
    });
    expect(approveRes.status).toBe(404);
  });

  it("respeita daily_limit contando vídeos já publicados hoje em approve e bulk-approve (auto_grid)", async () => {
    // 2026-11-20 12:00 BRT = 15:00 UTC. daily_limit = 2, slots = 09:00, 11:30, 14:00, 16:30.
    // Hoje já há 2 vídeos publicados (09:00 BRT e 11:30 BRT): novo vídeo DEVE ir para amanhã (21/11 09:00 BRT = 12:00Z)!
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-11-20T15:00:00.000Z"));

    const publishedToday = [
      {
        id: "vid_pub_1",
        status: "published",
        scheduled_for: "2026-11-20T12:00:00.000Z",
        published_at: "2026-11-20T12:01:00.000Z",
      },
      {
        id: "vid_pub_2",
        status: "published",
        scheduled_for: "2026-11-20T14:30:00.000Z",
        published_at: "2026-11-20T14:31:00.000Z",
      },
    ];

    let savedScheduledForSingle = "";
    const savedScheduledForBulk: string[] = [];

    const db = {
      from: (table: string) => {
        if (table === "social_drive_sources") {
          return {
            select: () => ({
              eq: () => ({
                maybeSingle: async () => ({
                  data: {
                    daily_limit: 2,
                    timezone: "America/Sao_Paulo",
                    publish_slots: ["09:00", "11:30", "14:00", "16:30"],
                    interleave_characters: true,
                    default_targets: [{ platform: "instagram", accountId: "ig_1" }],
                    character_targets: {},
                  },
                  error: null,
                }),
              }),
            }),
          };
        }
        if (table === "social_video_queue") {
          return {
            select: (cols: string) => {
              if (cols === "*") {
                return {
                  eq: () => ({
                    eq: () => ({
                      maybeSingle: async () => ({
                        data: {
                          id: VIDEO_1,
                          organization_id: ORG_A,
                          title: "Vídeo 1",
                          character_name: "Ana",
                          status: "pending_approval", drive_md5: "e".repeat(32), updated_at: "2026-11-15T14:00:00Z",
                          target_accounts: [{ platform: "instagram", accountId: "ig_1" }],
                        },
                        error: null,
                      }),
                    }),
                    in: () => ({
                      in: () => ({
                        order: async () => ({
                          data: [
                            {
                              id: VIDEO_2,
                              organization_id: ORG_A,
                              title: "Vídeo 2",
                              character_name: "Ana",
                              status: "pending_approval", drive_md5: "e".repeat(32), updated_at: "2026-11-15T14:00:00Z",
                              target_accounts: [{ platform: "instagram", accountId: "ig_1" }],
                            },
                          ],
                          error: null,
                        }),
                      }),
                    }),
                  }),
                };
              }
              // Consulta da grade existente (tanto approve quanto bulk-approve)
              const chain: Record<string, unknown> = {};
              chain.eq = () => chain;
              chain.in = () => chain;
              chain.or = () => chain;
              chain.neq = () => chain;
              chain.then = (resolve: (v: unknown) => void) =>
                resolve({ data: publishedToday, error: null });
              return chain;
            },
            update: (patch: Record<string, unknown>) => {
              const filtros: Record<string, unknown> = {};
              const q = {
                eq(k: string, v: unknown) { filtros[k] = v; return q; },
                select: () => q,
                single: () => q.maybeSingle(),
                then: (resolve: (valor: unknown) => void) => q.maybeSingle().then(resolve),
                maybeSingle: async () => {
                  expect(patch.approved_by).toBe(USER_ID);
                  if (filtros.id === VIDEO_1) savedScheduledForSingle = String(patch.scheduled_for);
                  else savedScheduledForBulk.push(String(patch.scheduled_for));
                  return { data: { id: filtros.id, organization_id: ORG_A, ...patch }, error: null };
                },
              };
              return q;
            },
          };
        }
        throw new Error(`Unexpected table ${table}`);
      },
    };
    mocks.createAdminClient.mockReturnValue(db);

    const approveReq = new NextRequest(
      `https://app.helena.com.br/api/v1/videos/${VIDEO_1}/approve`,
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ mode: "auto_grid" }),
      },
    );
    const approveRes = await approveVideo(approveReq, {
      params: Promise.resolve({ id: VIDEO_1 }),
    });
    expect(approveRes.status).toBe(200);
    expect(savedScheduledForSingle).toBe("2026-11-21T12:00:00.000Z");

    const bulkReq = new NextRequest("https://app.helena.com.br/api/v1/videos/bulk-approve", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ videoIds: [VIDEO_2], mode: "auto_grid" }),
    });
    const bulkRes = await bulkApproveVideos(bulkReq);
    expect(bulkRes.status).toBe(200);
    expect(savedScheduledForBulk).toEqual(["2026-11-21T12:00:00.000Z"]);
  });

  it("bloqueia IDOR cross-tenant (403) em accountId nas 4 rotas de escrita (config, [id], approve, bulk-approve)", async () => {
    mocks.validarContasPublicacaoDaOrg.mockRejectedValue(
      new SocialError("Uma ou mais contas sociais informadas não pertencem a esta organização.", 403),
    );

    const escritasBanco: string[] = [];
    const db = {
      from: (table: string) => {
        if (table === "social_drive_sources") {
          return {
            select: () => ({
              eq: () => ({
                maybeSingle: async () => ({
                  data: {
                    daily_limit: 4,
                    timezone: "America/Sao_Paulo",
                    publish_slots: ["09:00"],
                    default_targets: [],
                    character_targets: {},
                  },
                  error: null,
                }),
              }),
            }),
            upsert: () => {
              escritasBanco.push("social_drive_sources:upsert");
              return { select: () => ({ single: async () => ({ data: { id: "s1" }, error: null }) }) };
            },
          };
        }
        if (table === "social_video_queue") {
          return {
            select: (cols: string) => {
              if (cols === "*") {
                return {
                  eq: () => ({
                    eq: () => ({
                      maybeSingle: async () => ({
                        data: {
                          id: VIDEO_1,
                          organization_id: ORG_A,
                          title: "Vídeo 1",
                          character_name: "Ana",
                          status: "pending_approval", drive_md5: "e".repeat(32),
                          target_accounts: [],
                        },
                        error: null,
                      }),
                    }),
                    in: () => ({
                      in: () => ({
                        order: async () => ({
                          data: [
                            {
                              id: VIDEO_1,
                              organization_id: ORG_A,
                              title: "Vídeo 1",
                              character_name: "Ana",
                              status: "pending_approval", drive_md5: "e".repeat(32),
                              target_accounts: [],
                            },
                          ],
                          error: null,
                        }),
                      }),
                    }),
                  }),
                };
              }
              const chain: Record<string, unknown> = {};
              chain.eq = () => chain;
              chain.in = () => chain;
              chain.or = () => chain;
              chain.neq = () => chain;
              chain.then = (resolve: (v: unknown) => void) => resolve({ data: [], error: null });
              return chain;
            },
            update: () => {
              escritasBanco.push("social_video_queue:update");
              return {
                eq: () => ({
                  eq: () => ({
                    select: () => ({
                      maybeSingle: async () => ({ data: { id: VIDEO_1 }, error: null }),
                      single: async () => ({ data: { id: VIDEO_1 }, error: null }),
                    }),
                    then: (resolve: (v: unknown) => void) => resolve({ error: null }),
                  }),
                }),
              };
            },
          };
        }
        throw new Error(`Unexpected table ${table}`);
      },
    };
    mocks.createAdminClient.mockReturnValue(db);

    const contaAlheia = [{ platform: "instagram", accountId: "acc_org_estrangeira" }];

    // 1. PUT /api/v1/videos/config (defaultTargets)
    const configRes = await putConfig(
      new NextRequest("https://app.helena.com.br/api/v1/videos/config", {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ defaultTargets: contaAlheia }),
      }),
    );
    expect(configRes.status).toBe(403);

    // 1b. PUT /api/v1/videos/config (characterTargets)
    const configCharRes = await putConfig(
      new NextRequest("https://app.helena.com.br/api/v1/videos/config", {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ characterTargets: { Ana: contaAlheia } }),
      }),
    );
    expect(configCharRes.status).toBe(403);

    // 2. PATCH /api/v1/videos/[id]
    const patchRes = await patchVideo(
      new NextRequest(`https://app.helena.com.br/api/v1/videos/${VIDEO_1}`, {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ targetAccounts: contaAlheia }),
      }),
      { params: Promise.resolve({ id: VIDEO_1 }) },
    );
    expect(patchRes.status).toBe(403);

    // 3. POST /api/v1/videos/[id]/approve
    const approveRes = await approveVideo(
      new NextRequest(`https://app.helena.com.br/api/v1/videos/${VIDEO_1}/approve`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ mode: "auto_grid", targetAccounts: contaAlheia }),
      }),
      { params: Promise.resolve({ id: VIDEO_1 }) },
    );
    expect(approveRes.status).toBe(403);

    // 4. POST /api/v1/videos/bulk-approve
    const bulkRes = await bulkApproveVideos(
      new NextRequest("https://app.helena.com.br/api/v1/videos/bulk-approve", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          videoIds: [VIDEO_1],
          mode: "auto_grid",
          targetAccounts: contaAlheia,
        }),
      }),
    );
    expect(bulkRes.status).toBe(403);

    // Nenhuma escrita no banco ou publicação ocorreu
    expect(escritasBanco).toEqual([]);
    expect(mocks.publicarMidiaCanaisSociaisCrm).not.toHaveBeenCalled();
  });

  it("bulk-approve reseta retry_count/next_retry_at ao reaprovar failed e grava cover_timestamp_ms quando informado", async () => {
    const patchesGravados: Array<Record<string, unknown>> = [];

    const db = {
      from: (table: string) => {
        if (table === "social_drive_sources") {
          return {
            select: () => ({
              eq: () => ({
                maybeSingle: async () => ({
                  data: {
                    daily_limit: 4,
                    timezone: "America/Sao_Paulo",
                    publish_slots: ["09:00", "14:00"],
                    interleave_characters: false,
                    default_targets: [{ platform: "instagram", accountId: "ig_1" }],
                    character_targets: {},
                  },
                  error: null,
                }),
              }),
            }),
          };
        }
        if (table === "social_publish_jobs") {
          return {
            select: () => ({ eq: () => ({ in: async () => ({ data: [], count: 0, error: null }) }) }),
          };
        }
        if (table === "social_video_queue") {
          return {
            select: (cols: string) => {
              if (cols === "*") {
                return {
                  eq: () => ({
                    in: () => ({
                      in: () => ({
                        order: async () => ({
                          data: [
                            {
                              id: VIDEO_1,
                              organization_id: ORG_A,
                              title: "Vídeo Failed",
                              character_name: "Ana",
                              status: "failed", drive_md5: "e".repeat(32), updated_at: "2026-11-15T14:00:00Z",
                              retry_count: 3,
                              next_retry_at: null,
                              target_accounts: [{ platform: "instagram", accountId: "ig_1" }],
                            },
                          ],
                          error: null,
                        }),
                      }),
                    }),
                  }),
                };
              }
              const chain: Record<string, unknown> = {};
              chain.eq = () => chain;
              chain.in = () => chain;
              chain.or = () => chain;
              chain.then = (resolve: (v: unknown) => void) => resolve({ data: [], error: null });
              return chain;
            },
            update: (patch: Record<string, unknown>) => {
              const q = {
                eq: () => q,
                select: () => q,
                then: (resolve: (valor: unknown) => void) => q.maybeSingle().then(resolve),
                maybeSingle: async () => {
                  patchesGravados.push(patch);
                  return { data: { id: VIDEO_1, organization_id: ORG_A, ...patch }, error: null };
                },
              };
              return q;
            },
          };
        }
        throw new Error(`Unexpected table ${table}`);
      },
    };
    mocks.createAdminClient.mockReturnValue(db);

    const resComCapa = await bulkApproveVideos(
      new NextRequest("https://app.helena.com.br/api/v1/videos/bulk-approve", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          videoIds: [VIDEO_1],
          mode: "auto_grid",
          coverTimestampMs: 4200,
        }),
      }),
    );
    expect(resComCapa.status).toBe(200);
    expect(patchesGravados[0]).toMatchObject({
      retry_count: 0,
      next_retry_at: null,
      cover_timestamp_ms: 4200,
    });

    const resSemCapa = await bulkApproveVideos(
      new NextRequest("https://app.helena.com.br/api/v1/videos/bulk-approve", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          videoIds: [VIDEO_1],
          mode: "auto_grid",
        }),
      }),
    );
    expect(resSemCapa.status).toBe(200);
    expect(patchesGravados[1]).toMatchObject({
      retry_count: 0,
      next_retry_at: null,
    });
    expect("cover_timestamp_ms" in (patchesGravados[1] ?? {})).toBe(false);
  });
});
