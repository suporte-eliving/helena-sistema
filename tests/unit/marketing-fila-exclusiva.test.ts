import { beforeEach, describe, expect, it, vi } from "vitest";
import type { NextRequest } from "next/server";

import * as editorial from "@/app/api/v1/cron/marketing-publish/route";
import * as videos from "@/app/api/v1/cron/social-publish/route";
import * as drive from "@/app/api/v1/cron/social-drive-sync/route";
import * as comentarios from "@/app/api/v1/cron/social-comments-automation/route";
import * as metricas from "@/app/api/v1/cron/social-metrics-sync/route";

const m = vi.hoisted(() => ({
  env: { MARKETING_PUBLICATION_FLOW: "off" },
  acesso: vi.fn(), admin: vi.fn(), publicarPosts: vi.fn(), publicarVideos: vi.fn(),
}));
vi.mock("@/lib/env", () => ({ env: m.env }));
vi.mock("@/lib/auth/cron-auth", () => ({ autorizaCron: m.acesso }));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: m.admin }));
vi.mock("@/lib/channels/marketing/worker", () => ({ runMarketingWorker: m.publicarPosts }));
vi.mock("@/lib/video-approval/publisher", () => ({ processarPublicacoesPendentes: m.publicarVideos }));
vi.mock("@/lib/video-approval/google-drive", () => ({ sincronizarPastaDrive: vi.fn(), temDriveConectadoViaMaton: vi.fn() }));
vi.mock("@/lib/video-approval/metrics", () => ({ sincronizarMetricasVideosTodasOrgs: vi.fn() }));
vi.mock("@/lib/video-approval/comment-automation", () => ({ processarAutomacaoComentariosSociais: vi.fn() }));
vi.mock("@/lib/organizacao/operante", () => ({ idsDeOrgsParadas: vi.fn() }));
vi.mock("@/lib/audit", () => ({ audit: vi.fn() }));
vi.mock("@/lib/logger", () => ({ logger: { error: vi.fn() } }));
vi.mock("@/lib/api/wrappers", () => ({
  fail: (_code: string, _msg: string, status: number) => Response.json({}, { status }),
  ok: (data: unknown) => Response.json({ data }),
}));

const req = new Request("http://localhost/") as NextRequest;
const sociais = [videos, drive, comentarios, metricas];
const rotas = [editorial, ...sociais];

beforeEach(() => {
  vi.resetAllMocks();
  m.env.MARKETING_PUBLICATION_FLOW = "off";
  m.acesso.mockReturnValue(true);
  m.admin.mockReturnValue({});
  m.publicarPosts.mockResolvedValue({ total: 0 });
  m.publicarVideos.mockResolvedValue({ publicados: 0, statusAtualizados: 0, falhas: 0 });
});

describe("o agendador usa somente a fila selecionada", () => {
  it.each(["GET", "POST"] as const)("exige autenticação mesmo em pausa para %s", async (metodo) => {
    m.acesso.mockReturnValue(false);
    for (const rota of rotas) {
      expect([401, 403]).toContain((await rota[metodo](req)).status);
    }
    expect(m.admin).not.toHaveBeenCalled();
    expect(m.publicarPosts).not.toHaveBeenCalled();
  });
  it.each(["off", "invalido", ""])("deixa as cinco rotinas sem acesso ao banco quando pausadas (%s)", async (modo) => {
    m.env.MARKETING_PUBLICATION_FLOW = modo;
    for (const rota of rotas) {
      for (const metodo of ["GET", "POST"] as const) {
        expect(await (await rota[metodo](req)).json()).toMatchObject({ data: { skipped: true } });
      }
    }
    expect(m.admin).not.toHaveBeenCalled();
    expect(m.publicarVideos).not.toHaveBeenCalled();
    expect(m.publicarPosts).not.toHaveBeenCalled();
  });
  it("processa a fila editorial sem iniciar a segunda publicação", async () => {
    m.env.MARKETING_PUBLICATION_FLOW = "editorial";
    for (const rota of rotas) expect((await rota.GET(req)).status).toBe(200);
    expect(m.publicarPosts).toHaveBeenCalledOnce();
    expect(m.admin).not.toHaveBeenCalled();
    expect(m.publicarVideos).not.toHaveBeenCalled();
  });
  it("ao escolher vídeos somente a fila de vídeos recebe a solicitação", async () => {
    m.env.MARKETING_PUBLICATION_FLOW = "videos";
    expect((await videos.POST(req)).status).toBe(200);
    expect(await (await editorial.POST(req)).json()).toMatchObject({ data: { skipped: true } });
    expect(m.publicarPosts).not.toHaveBeenCalled();
    expect(m.publicarVideos).toHaveBeenCalledOnce();
  });
});
