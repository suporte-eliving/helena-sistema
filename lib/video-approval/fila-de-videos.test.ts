import { beforeEach, describe, expect, it, vi } from "vitest";
import type { NextRequest } from "next/server";
import type { McpContext } from "@/lib/mcp/types";
import { GET as consultarRegras, POST as comentarios } from "@/app/api/v1/videos/comment-rules/route";
import { CONFERIR_ENVIO } from "@/lib/video-approval/confirmacao";
import { POST as aprovar } from "@/app/api/v1/videos/[id]/approve/route";
import { POST as aprovarLote } from "@/app/api/v1/videos/bulk-approve/route";
import { crmManageVideoApprovalQueue } from "@/lib/mcp/tools/maestro-crescimento-marketing";

const m = vi.hoisted(() => ({
  env: { MARKETING_PUBLICATION_FLOW: "off" },
  admin: vi.fn(),
  publicar: vi.fn(),
  validar: vi.fn(),
  obterDrive: vi.fn(),
  limpar: vi.fn(),
  gravar: vi.fn(),
  consultar: vi.fn(),
  conferir: vi.fn(),
  comentarios: vi.fn(),
  auditar: vi.fn(),
  autorizar: vi.fn(),
}));
vi.mock("@/lib/env", () => ({ env: m.env }));
vi.mock("@/lib/api/wrappers", () => ({
  fail: (code: string, message: string, status: number) =>
    Response.json({ error: { code, message } }, { status }),
  ok: (data: unknown) => Response.json({ data }),
}));
vi.mock("@/lib/auth/require-role", () => ({ requireRole: m.autorizar }));
vi.mock("@/lib/impersonate/support", () => ({ requireSupportWrite: async () => null }));
vi.mock("@/lib/audit", () => ({ audit: m.auditar }));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: m.admin }));
vi.mock("@/lib/channels/social/publicacao", () => ({
  validarContasPublicacaoDaOrg: m.validar,
  consultarStatusPostCrm: vi.fn(),
  listarContasPublicacaoCrm: vi.fn(),
}));
vi.mock("@/lib/video-approval/comment-automation", () => ({
  processarAutomacaoComentariosSociais: m.comentarios,
}));
vi.mock("@/lib/agenda/google/config", () => ({ origemLocalDosCabecalhos: () => undefined }));
vi.mock("@/lib/video-approval/google-drive", async (original) => ({
  ...await original<Record<string, unknown>>(),
  baixarArquivoDriveParaTemporario: m.obterDrive,
}));
vi.mock("@/lib/video-approval/publisher", () => ({
  publicarVideoDaFila: m.publicar,
  garantirBucketMidiaSocial: vi.fn(),
}));
vi.mock("@/lib/mcp/tools/marketing-hermes", () => ({
  TOOLS_HANDLER_MARKETING_HERMES: [],
  governarPublicacaoSocialDoEstudio: vi.fn(),
}));

const REVISAR_ARQUIVO = "O arquivo mudou ou está sem versão confirmada no Drive. Sincronize a pasta ou confira o arquivo na revisão individual antes de aprovar.";
const org = "11111111-1111-4111-8111-111111111111";
const usuario = "22222222-2222-4222-8222-222222222222";
const id = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const video = {
  id,
  status: "pending_approval",
  updated_at: "2026-02-01T12:00:00Z",
  organization_id: org,
  title: "Aprovação de teste",
  drive_file_id: "arquivo-do-ensaio", drive_md5: "e".repeat(32), published_at: null,
  character_name: "QA",
  target_accounts: [{ platform: "facebook", accountId: "fb_1" }],
};

const id2 = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const horario = "2032-12-15T14:30:00.000Z";
type Desvio = "estado" | "versao" | "erro" | "empresa" | "id" | "horario" | "modo" | "vazio" | "grade";
type Tentativa = "fila" | "submitted" | "submitting" | "recusada" | "parcial" | "sem leitura" | "definitiva";
type Drive = "antigo" | "parcial" | "revisado";
function bancada(conflito = false, desvio?: Desvio, dois = false, tentativa?: Tentativa, drive?: Drive) {
  const db = {
    from(table: string) {
      m.consultar(table);
      let rows: Record<string, unknown>[] = table === "social_video_queue"
        ? [{ ...video }, ...(dois ? [{ ...video, id: id2 }] : [])] : [];
      const jobs = table === "social_publish_jobs";
      const filtros: Record<string, unknown> = {};
      let exato = false;
      if (drive && table === "social_video_queue") {
        if (drive === "revisado") rows[0]!.last_error = REVISAR_ARQUIVO;
        else rows[0]!.drive_md5 = null;
      }
      if (jobs && drive === "parcial") {
        rows = [{ video_id: id, organization_id: org, status: "published", external_post_id: "outro-destino" }];
      }
      if (tentativa && table === "social_video_queue") {
        rows[0]!.status = "failed";
        rows[0]!.last_error = tentativa === "fila" ? CONFERIR_ENVIO : "Falha de validação";
      }
      if (jobs && tentativa) {
        rows = [
          { organization_id: org, video_id: id, error_message: tentativa === "recusada" ? CONFERIR_ENVIO : null,
            status: tentativa === "submitted" || tentativa === "submitting" ? tentativa : "failed" },
          { organization_id: usuario, video_id: id, status: "submitting", error_message: null },
          { organization_id: org, video_id: id2, status: "submitted", error_message: null },
        ];
      }
      let alteracao: Record<string, unknown> | undefined;
      let grade = false;
      const resultado = () => {
        const falha = (alteracao && rows[0]?.id === id && desvio === "erro") ||
          (grade && desvio === "grade");
        if (falha) return { data: [], error: { code: "42501", message: "Consulta recusada" } };
        if (alteracao && (conflito || (rows[0]?.id === id && desvio === "vazio"))) {
          return { data: [], error: null };
        }
        if (alteracao && rows.length) m.gravar(alteracao);
        const data = rows.map((row) => ({
          ...row, ...alteracao,
          ...(alteracao && desvio === "empresa" ? { organization_id: usuario } : {}),
          ...(alteracao && desvio === "id" ? { id: id2 } : {}),
          ...(alteracao && desvio === "horario" ? { scheduled_for: "2021-02-05T10:00:00Z" } : {}),
          ...(alteracao && desvio === "modo" ? { publish_mode: "immediate" } : {}),
        }));
        return { data, error: null };
      };
      const q = {
        eq(k: string, v: unknown) {
          filtros[k] = v;
          rows = rows.filter((row) => row[k] === v);
          return q;
        },
        in(k: string, vs: unknown[]) {
          rows = rows.filter((row) => vs.includes(row[k]));
          return q;
        },
        neq(k: string, v: unknown) {
          rows = rows.filter((row) => row[k] !== v);
          return q;
        },
        update(patch: Record<string, unknown>) {
          alteracao = patch;
          // Simula uma segunda sessão depois da leitura e antes dos filtros de UPDATE.
          if (desvio === "estado") rows[0]!.status = "publishing";
          if (desvio === "versao") rows[0]!.updated_at = "2027-01-01T12:00:00.000001Z";
          return q;
        },
        select: (cols: string, opcoes?: { count?: string }) => {
          exato = opcoes?.count === "exact";
          grade = cols === "scheduled_for";
          return q;
        },
        or: () => q,
        not: () => q,
        gte: () => q,
        order: () => q,
        limit: () => q,
        single: () => q.maybeSingle(),
        maybeSingle: async () => {
          const { data, error } = resultado();
          return { data: data[0] ?? null, error };
        },
        then(done: (v: unknown) => void) {
          if (!jobs) return done(resultado());
          m.conferir({ ...filtros, exato });
          done({
            data: rows, count: exato ? rows.length + (tentativa === "parcial" ? 1 : 0) : null,
            error: tentativa === "sem leitura" ? { code: "42501" } : null,
          });
        },
      };
      return q;
    },
  };
  m.admin.mockReturnValue(db);
  return {
    supabase: db,
    organizationId: org,
    role: "manager",
    actor: { type: "user", id: usuario },
    requestId: "teste-local",
  } as unknown as McpContext;
}

type Modo = "immediate" | "auto_grid" | "manual_schedule";
function requisicao(mode: Modo, lote = false) {
  return new Request("http://localhost/", {
    method: "POST",
    body: JSON.stringify({
      mode, ...(lote ? { videoIds: [id] } : {}),
      ...(mode === "manual_schedule" ? { scheduledFor: horario } : {}),
    }),
  }) as NextRequest;
}
function api(mode: Modo) {
  return aprovar(requisicao(mode), { params: Promise.resolve({ id }) });
}
function maestro(ctx: McpContext, publish_mode: Modo, lote = false) {
  return crmManageVideoApprovalQueue.handler({
    action: lote ? "bulk_approve" : "approve",
    video_id: id,
    video_ids: [id],
    ...(publish_mode === "manual_schedule" ? { scheduled_for: horario } : {}),
    publish_mode,
  }, ctx);
}

beforeEach(() => {
  vi.clearAllMocks();
  m.env.MARKETING_PUBLICATION_FLOW = "videos";
  m.obterDrive.mockResolvedValue({ md5: "d".repeat(32), sizeBytes: 17, cleanup: m.limpar });
  m.autorizar.mockResolvedValue({ ok: true, user: { id: usuario }, org: { orgId: org } });
  m.publicar.mockResolvedValue({ ok: true, status: "publishing", videoId: id });
});

function conferirDrive(corpo: object = { expectedUpdatedAt: video.updated_at }) {
  return aprovar(new Request("http://localhost/", {
    method: "POST", body: JSON.stringify({ mode: "review_drive", ...corpo }),
  }) as NextRequest, { params: Promise.resolve({ id }) });
}

describe("conferência de versões antigas e de arquivos substituídos", () => {
  it("guarda a versão conferida sem agendar e exige outra confirmação", async () => {
    bancada(false, undefined, false, undefined, "antigo");
    const resposta = await conferirDrive();
    expect(resposta.status).toBe(200);
    expect((await resposta.json()).data).toMatchObject({
      organizationId: org, id, reviewed: true, status: "pending_approval",
    });
    expect(m.obterDrive).toHaveBeenCalledWith(expect.anything(), org, "arquivo-do-ensaio");
    expect(m.limpar).toHaveBeenCalledTimes(1);
    expect(m.gravar).toHaveBeenCalledTimes(1);
    expect(m.gravar.mock.calls[0]?.[0]).toMatchObject({
      drive_md5: "d".repeat(32), status: "pending_approval", approved_by: null, approved_at: null,
      scheduled_for: null, next_retry_at: null, last_error: REVISAR_ARQUIVO,
    });
    expect(m.publicar).not.toHaveBeenCalled();
    expect(m.auditar.mock.calls.map(([r]) => r.action)).toEqual(["video_approval.drive_synced"]);
  });

  it.each(["antigo", "revisado"] as const)("impede nova aprovação coletiva ou desatualizada (%s)", async (drive) => {
    const ctx = bancada(false, undefined, true, undefined, drive);
    expect((await api("immediate")).status).toBe(409);
    expect((await aprovarLote(requisicao("auto_grid", true))).status).toBe(409);
    expect(await maestro(ctx, "auto_grid")).toMatchObject({ ok: false, code: "state_conflict" });
    expect(await maestro(ctx, "immediate", true)).toMatchObject({ ok: false, code: "state_conflict" });
    expect(m.publicar).not.toHaveBeenCalled();
    expect(m.gravar).not.toHaveBeenCalled();
    expect(m.obterDrive).not.toHaveBeenCalled();
  });

  it("depois da conferência admite apenas aprovação individual da versão atual", async () => {
    bancada(false, undefined, false, undefined, "revisado");
    const req = requisicao("immediate");
    const pedido = new Request(req.url, { method: "POST", body: JSON.stringify({
      mode: "immediate", expectedUpdatedAt: video.updated_at,
    }) });
    expect((await aprovar(pedido as NextRequest, { params: Promise.resolve({ id }) })).status).toBe(200);
    expect(m.publicar).toHaveBeenCalledTimes(1);
    expect(m.obterDrive).not.toHaveBeenCalled();
  });

  it("não toca em arquivo parcial, com versão vencida ou corpo misturado com uma aprovação", async () => {
    bancada(false, undefined, false, undefined, "parcial");
    expect((await conferirDrive({})).status).toBe(422);
    expect((await conferirDrive({ expectedUpdatedAt: video.updated_at, title: "Não gravar" })).status).toBe(422);
    expect((await conferirDrive({ expectedUpdatedAt: "2020-01-01T12:00:00Z" })).status).toBe(409);
    expect((await conferirDrive()).status).toBe(409);
    expect(m.obterDrive).not.toHaveBeenCalled();
    expect(m.gravar).not.toHaveBeenCalled();
    expect(m.publicar).not.toHaveBeenCalled();
  });

  it("não confirma alteração concorrente nem recibo com empresa trocada", async () => {
    for (const desvio of ["versao", "empresa"] as const) {
      bancada(false, desvio, false, undefined, "antigo");
      expect((await conferirDrive()).status).toBe(409);
    }
    expect(m.limpar).toHaveBeenCalledTimes(2);
    expect(m.publicar).not.toHaveBeenCalled();
    expect(m.auditar).not.toHaveBeenCalled();
  });

  it("arquivo vazio ou leitura interrompida não aprova, nem grava uma versão", async () => {
    bancada(false, undefined, false, undefined, "antigo");
    m.obterDrive.mockResolvedValueOnce({ md5: "d".repeat(32), sizeBytes: 0, cleanup: m.limpar });
    expect((await conferirDrive()).status).toBe(502);
    m.obterDrive.mockRejectedValueOnce(new Error("interrompido"));
    expect((await conferirDrive()).status).toBe(502);
    expect(m.limpar).toHaveBeenCalledTimes(1);
    expect(m.gravar).not.toHaveBeenCalled();
    expect(m.publicar).not.toHaveBeenCalled();
  });
});

describe("aprovação só na fila de vídeos ativa", () => {
  it.each(["editorial", "off", "invalido", ""])(
    "não acumula aprovações em %s para disparar depois de uma troca de modo",
    async (fluxo) => {
      const ctx = bancada();
      m.env.MARKETING_PUBLICATION_FLOW = fluxo;
      for (const mode of ["immediate", "auto_grid", "manual_schedule"] as const) {
        const res = await api(mode);
        expect(res.status).toBe(409);
        expect((await res.json()).error.message).toMatch(/pausada|editorial/);
        expect(await maestro(ctx, mode)).toMatchObject({ ok: false, code: "state_conflict" });
        expect(await maestro(ctx, mode, true)).toMatchObject({ ok: false, code: "state_conflict" });
        if (mode !== "manual_schedule") {
          expect((await aprovarLote(requisicao(mode, true))).status).toBe(409);
        }
      }
      m.env.MARKETING_PUBLICATION_FLOW = "videos";
      expect(m.consultar).not.toHaveBeenCalled();
      expect(m.validar).not.toHaveBeenCalled();
      expect(m.gravar).not.toHaveBeenCalled();
      expect(m.publicar).not.toHaveBeenCalled();
      expect(m.auditar).not.toHaveBeenCalled();
    },
  );

  it.each(["published", "publishing"])("separa aprovação de confirmação final (%s)", async (status) => {
    const ctx = bancada();
    m.publicar.mockResolvedValue({ ok: true, status, videoId: id });
    const res = await api("immediate");
    expect(res.status).toBe(200);
    expect((await res.json()).data.publishResult).toMatchObject({ status, videoId: id });
    expect(m.auditar.mock.calls.map(([r]) => r.action)).toEqual(
      status === "published" ? ["video_approval.approved", "video_approval.published"] : ["video_approval.approved"],
    );
    expect(await maestro(ctx, "immediate")).toMatchObject({
      action: status === "published" ? "published_immediate" : "publishing",
      results: [{ status, ok: true, video_id: id }],
    });
    expect(m.publicar).toHaveBeenCalledTimes(2);
  });

  it("não publica em caso de perda da atualização concorrente", async () => {
    const ctx = bancada(true);
    expect((await api("immediate")).status).toBe(409);
    expect(await maestro(ctx, "immediate")).toMatchObject({
      action: "not_confirmed",
      results: [{ ok: false, status: "skipped" }],
    });
    expect(m.gravar).not.toHaveBeenCalled();
    expect(m.auditar).not.toHaveBeenCalled();
    expect(m.publicar).not.toHaveBeenCalled();
  });

  it("a aprovação em lote grava a fila e não reporta publicação", async () => {
    bancada();
    const res = await aprovarLote(requisicao("immediate", true));
    expect(res.status).toBe(200);
    expect((await res.json()).data.aprovados).toBe(1);
    expect(m.gravar).toHaveBeenCalledWith(expect.objectContaining({ status: "approved" }));
    expect(m.publicar).not.toHaveBeenCalled();
    expect(m.auditar.mock.calls.map(([r]) => r.action)).toEqual(["video_approval.approved"]);
  });

  it("mantém a possibilidade de rejeitar o conteúdo com a fila pausada", async () => {
    const ctx = bancada();
    m.env.MARKETING_PUBLICATION_FLOW = "off";
    expect(await crmManageVideoApprovalQueue.handler({
      action: "reject", video_id: id, publish_mode: "auto_grid",
    }, ctx)).toMatchObject({ action: "rejected", video: { id, status: "rejected" } });
    expect(m.conferir).toHaveBeenCalledWith({ organization_id: org, video_id: id, exato: true });
    expect(m.gravar).toHaveBeenCalledWith(expect.objectContaining({ status: "rejected", scheduled_for: null }));
    expect(m.auditar).toHaveBeenCalledWith(expect.objectContaining({
      action: "video_approval.rejected", organizationId: org, resourceId: id,
    }));
    expect(m.publicar).not.toHaveBeenCalled();
  });

  it.each(["submitted", "parcial", "sem leitura"] as const)(
    "na pausa, não rejeita com tentativa em curso ou sem conferência (%s)", async (tentativa) => {
      const ctx = bancada(false, undefined, false, tentativa);
      m.env.MARKETING_PUBLICATION_FLOW = "off";
      expect(await crmManageVideoApprovalQueue.handler({
        action: "reject", video_id: id, publish_mode: "auto_grid",
      }, ctx)).toMatchObject({ ok: false, code: tentativa === "submitted" ? "state_conflict" : "internal_error" });
      expect(m.conferir).toHaveBeenCalledWith({ organization_id: org, video_id: id, exato: true });
      expect(m.gravar).not.toHaveBeenCalled();
      expect(m.auditar).not.toHaveBeenCalled();
      expect(m.publicar).not.toHaveBeenCalled();
    },
  );
});

describe("recibo de agendamento por vídeo", () => {
  it.each(["estado", "versao", "erro", "empresa", "id", "horario", "modo", "vazio"] as const)(
    "não contabiliza nem audita agendamento sem comprovação de gravação (%s)",
    async (desvio) => {
      const ctx = bancada(false, desvio);
      for (const mode of ["manual_schedule", "auto_grid"] as const) {
        expect((await api(mode)).status).toBe(desvio === "erro" ? 500 : 409);
        expect(await maestro(ctx, mode)).toMatchObject({
          ok: false, code: desvio === "erro" ? "internal_error" : "state_conflict",
        });
      }
      expect((await aprovarLote(requisicao("auto_grid", true))).status).toBe(desvio === "erro" ? 500 : 409);
      if (desvio === "estado" || desvio === "versao") {
        expect((await aprovarLote(requisicao("immediate", true))).status).toBe(409);
        expect(m.gravar).not.toHaveBeenCalled();
      }
      expect(m.publicar).not.toHaveBeenCalled();
      expect(m.auditar).not.toHaveBeenCalled();
    },
  );

  it.each(["erro", "versao", "estado", "vazio"] as const)("confirma apenas o segundo vídeo do lote (%s)", async (desvio) => {
    const ctx = bancada(false, desvio, true);
    const res = await aprovarLote(new Request("http://localhost/", {
      method: "POST",
      body: JSON.stringify({ mode: "auto_grid", videoIds: [id, id2] }),
    }) as NextRequest);
    expect(res.status).toBe(200);
    expect((await res.json()).data).toMatchObject({
      organizationId: org, aprovados: 1, solicitados: 2, parcial: true, agendamentos: [{ videoId: id2 }],
    });
    expect(await crmManageVideoApprovalQueue.handler({
      action: "bulk_approve", video_ids: [id, id2], publish_mode: "auto_grid",
    }, ctx)).toMatchObject({
      action: "partially_scheduled_in_grid", approved_count: 1, requested_count: 2, scheduled: [{ video_id: id2 }],
    });
    expect(m.auditar.mock.calls.map(([r]) => r.metadata.aprovados ?? r.metadata.approved_count)).toEqual([1, 1]);
    expect(m.gravar).toHaveBeenCalledTimes(2);
    expect(m.publicar).not.toHaveBeenCalled();
  });

  it.each(["manual_schedule", "auto_grid"] as const)("o Maestro não sobrescreve outra sessão (%s)", async (modo) => {
    const resposta = await maestro(bancada(false, "versao"), modo);
    expect(resposta).toMatchObject({ ok: false, code: "state_conflict" });
    expect(m.gravar).not.toHaveBeenCalled();
    expect(m.auditar).not.toHaveBeenCalled();
  });

  it("o Maestro distingue uma gravação parcial do lote de uma aprovação completa", async () => {
    const resposta = await crmManageVideoApprovalQueue.handler({
      action: "bulk_approve", video_ids: [id, id2], publish_mode: "auto_grid",
    }, bancada(false, "erro", true));
    expect(resposta).toMatchObject({
      action: "partially_scheduled_in_grid", requested_count: 2, approved_count: 1,
      scheduled: [{ video_id: id2 }],
    });
    expect(m.auditar.mock.calls[0]?.[0].metadata.approved_count).toBe(1);
  });

  it("mantém os dois formatos de agendamento confirmados por API e Maestro", async () => {
    const ctx = bancada();
    for (const mode of ["manual_schedule", "auto_grid"] as const) {
      const resposta = await api(mode);
      expect(resposta.status).toBe(200);
      expect((await resposta.json()).data.item).toMatchObject({
        id, organization_id: org, status: "scheduled", publish_mode: mode,
      });
    }
    expect(await maestro(ctx, "manual_schedule")).toMatchObject({
      action: "scheduled_manual", video_id: id, scheduled_for: horario,
    });
    expect(await maestro(ctx, "auto_grid")).toMatchObject({
      action: "scheduled_in_grid", approved_count: 1, scheduled: [{ video_id: id }],
    });
    expect(m.publicar).not.toHaveBeenCalled();
  });

  it("não escolhe horário sobre uma grade cuja leitura foi recusada", async () => {
    expect(await maestro(bancada(false, "grade"), "auto_grid")).toMatchObject({ ok: false, code: "internal_error" });
    expect(m.gravar).not.toHaveBeenCalled();
  });
});

describe("execução manual de comentários segue o modo do cron", () => {
  it.each(["editorial", "off", "invalido", "videos"])("%s no aplicativo e no Maestro", async (modo) => {
    const ctx = bancada();
    m.env.MARKETING_PUBLICATION_FLOW = modo;
    m.comentarios.mockResolvedValue({ dmsEnviadas: 1, respostasPublicasEnviadas: 0 });
    const leitura = await consultarRegras(new Request("http://localhost/") as NextRequest);
    expect(leitura.status).toBe(200);
    const resposta = await comentarios(new Request("http://localhost/", {
      method: "POST", body: JSON.stringify({ action: "run_now" }),
    }) as NextRequest);
    const acao = await crmManageVideoApprovalQueue.handler({
      action: "run_comment_automation", publish_mode: "auto_grid",
    }, ctx);
    if (modo === "videos") {
      expect(resposta.status).toBe(200);
      expect((await resposta.json()).data.summary.dmsEnviadas).toBe(1);
      expect(acao).toMatchObject({ action: "comments_automated", dmsEnviadas: 1 });
      expect(m.comentarios).toHaveBeenCalledTimes(2);
      expect(m.comentarios.mock.calls.every(([, op]) => op.orgId === org)).toBe(true);
    } else {
      expect(resposta.status).toBe(409);
      expect(acao).toMatchObject({ ok: false, code: "state_conflict" });
      expect(m.comentarios).not.toHaveBeenCalled();
      expect(m.auditar).not.toHaveBeenCalled();
    }
    expect((await leitura.json()).data.canRunNow).toBe(modo === "videos");
  });
});

describe("título e versão do vídeo que aparece na tela", () => {
  function aprovarCom(dados: Record<string, unknown>) {
    return aprovar(new Request("http://localhost/", {
      method: "POST",
      body: JSON.stringify({ mode: "manual_schedule", title: "Novo título", scheduledFor: horario,
        expectedUpdatedAt: video.updated_at, ...dados }),
    }) as NextRequest, { params: Promise.resolve({ id }) });
  }

  it("recusa erro de validação, modo pausado e edição prévia sem alterar o título", async () => {
    bancada();
    expect((await aprovarCom({ title: " " })).status).toBe(422);
    expect((await aprovarCom({ scheduledFor: "agora" })).status).toBe(422);
    m.env.MARKETING_PUBLICATION_FLOW = "off";
    expect((await aprovarCom({})).status).toBe(409);
    m.env.MARKETING_PUBLICATION_FLOW = "videos";
    expect((await aprovarCom({ expectedUpdatedAt: "2026-02-01T12:00:00.000001Z" })).status).toBe(409);
    bancada(false, "versao");
    expect((await aprovarCom({})).status).toBe(409);
    expect(m.gravar).not.toHaveBeenCalled();
    expect(m.auditar).not.toHaveBeenCalled();
  });

  it("grava título e agendamento em uma única alteração", async () => {
    bancada();
    expect((await aprovarCom({})).status).toBe(200);
    expect(m.gravar).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      title: "Novo título", scheduled_for: horario, status: "scheduled",
    }));
  });

  it("no lote descarta somente quem mudou antes da leitura do servidor", async () => {
    bancada(false, undefined, true);
    const res = await aprovarLote(new Request("http://localhost/", {
      method: "POST", body: JSON.stringify({ mode: "auto_grid", videoIds: [id, id2],
        expectedUpdates: { [id]: "2026-02-01T12:00:00.000001Z", [id2]: video.updated_at },
      }),
    }) as NextRequest);
    expect((await res.json()).data).toMatchObject({ aprovados: 1, parcial: true, agendamentos: [{ videoId: id2 }] });
    expect(m.gravar).toHaveBeenCalledOnce();
  });
});

describe("proteção de entregas com resultado incerto", () => {
  it.each(["fila", "submitted", "submitting", "recusada", "parcial", "sem leitura"] as const)(
    "não reaprova nem envia sem confirmação segura (%s)", async (motivo) => {
      const ctx = bancada(false, undefined, false, motivo);
      const falhouLeitura = motivo === "parcial" || motivo === "sem leitura";
      for (const modo of ["immediate", "manual_schedule", "auto_grid"] as const) {
        expect((await api(modo)).status).toBe(falhouLeitura ? 500 : 409);
        expect(await maestro(ctx, modo)).toMatchObject({
          ok: false, code: falhouLeitura ? "internal_error" : "state_conflict",
        });
      }
      for (const modo of ["immediate", "auto_grid"] as const) {
        expect((await aprovarLote(requisicao(modo, true))).status).toBe(falhouLeitura ? 500 : 409);
      }
      expect(m.gravar).not.toHaveBeenCalled();
      expect(m.publicar).not.toHaveBeenCalled();
      expect(m.auditar).not.toHaveBeenCalled();
    },
  );

  it("autoriza falha definitiva sem confundir os destinos de outro vídeo ou empresa", async () => {
    const ctx = bancada(false, undefined, false, "definitiva");
    expect((await api("manual_schedule")).status).toBe(200);
    expect((await aprovarLote(requisicao("auto_grid", true))).status).toBe(200);
    expect(await maestro(ctx, "auto_grid")).toMatchObject({ action: "scheduled_in_grid" });
    expect(m.gravar).toHaveBeenCalledTimes(3);
  });
});
