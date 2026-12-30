// @vitest-environment node
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it, vi } from "vitest";
import { runWithEstudioContext } from "../../estudio/apps/web/src/operations/request-context.mjs";
import {
  pollPendingSocialPublications,
  getPicsartSocialStatus,
  invalidatePicsartSocialCache,
  pruneSocialPublicationsHistory,
  publishPicsartSocial,
  refreshPicsartSocialPostStatus,
} from "../../estudio/apps/web/src/operations/picsart-social.mjs";

const orgId = "11111111-2222-4333-8444-555555555555";
const postId = "11111111-2222-4333-8444-aaaaaaaaaaaa";
const destino = { accountId: "canal", platform: "instagram", provider: "crm_social", instagram: { contentType: "story" } };
const review = { ok: true, action: "review", status: "review", queued: false, postId, post_id: postId };

function executar(resposta, overrides = {}) {
  const workspace = {
    assets: [{ id: "export-1", kind: "export", file: fileURLToPath(import.meta.url), mimeType: "video/mp4" }],
    socialPublications: [],
  };
  const requests = [];
  const fetchImpl = vi.fn(async (url, init) => {
    if (!url.endsWith("/api/v1/estudio/social")) throw new Error("Proibido fora do CRM de teste");
    if (init.method === "GET") return Response.json({ data: { accounts: [] } });
    requests.push(JSON.parse(init.body));
    if (typeof resposta === "function") return resposta();
    return Response.json({ data: resposta });
  });
  const deps = {
    orgId, env: {}, binding: { orgId, status: "unbound" },
    fetchImpl, now: () => Date.parse("2026-01-01T00:00:00.000Z"),
    readWorkspaceImpl: () => workspace,
    readSettingsImpl: () => ({}),
    changeWorkspaceImpl: fn => fn(workspace),
    uploadImpl: vi.fn().mockResolvedValue({ url: "https://outro.invalid/midia" }),
    spawnImpl: vi.fn(() => { throw new Error("Motor externo não autorizado"); }),
    ...overrides,
  };
  const enviar = (extra = {}) => publishPicsartSocial({ assetId: "export-1", caption: "Legenda", targets: [destino], ...extra }, deps);
  return { workspace, requests, deps, enviar };
}

describe("Estúdio e Marketing com aprovação humana", () => {
  it("atualiza as concessões do CRM por operador e não volta ao snapshot do Estúdio", async () => {
    invalidatePicsartSocialCache(orgId);
    let revogado = false;
    const fetchImpl = vi.fn(async (url, init) => {
      if (!url.endsWith("/api/v1/estudio/social?accounts=1")) throw new Error("Snapshot recursivo");
      const conta = init.headers["x-estudio-user-id"] === postId ? "conta-A" : "conta-B";
      const accounts = revogado ? [] : [{ accountId: conta, platform: "instagram", username: conta, canPost: true }];
      return Response.json({ data: { accounts, canOpenMarketing: conta === "conta-A", configured: true } });
    });
    const consultar = userId => runWithEstudioContext({ orgId, userId, role: "agent" },
      () => getPicsartSocialStatus({
        orgId, env: {}, fetchImpl, now: () => 100, binding: { orgId, status: "unbound" },
      }));
    const [a, b] = await Promise.all([consultar(postId), consultar(orgId)]);
    expect(a.accounts.map(c => c.accountId)).toEqual(["conta-A"]);
    expect(b.accounts.map(c => c.accountId)).toEqual(["conta-B"]);
    expect(a.canOpenMarketing).toBe(true);
    expect(b.canOpenMarketing).toBe(false);
    revogado = true;
    expect((await consultar(postId)).accounts).toEqual([]);
    expect(fetchImpl).toHaveBeenCalledTimes(3);
    invalidatePicsartSocialCache(orgId);
  });

  it.each([null, "2027-01-03T12:00:00.000Z"])("registra a revisão sem publicar ou programar, inclusive com sugestão de horário %s", async (scheduledFor) => {
    const { enviar, requests, workspace, deps } = executar(review);
    const res = await enviar({ scheduledFor });
    expect(res.ok).toBe(true);
    expect(requests).toHaveLength(1);
    expect(requests[0]).toMatchObject({
      action: "publish", asset_id: "export-1", content: "Legenda",
      targets: [expect.objectContaining({ accountId: destino.accountId, instagram: { contentType: "story" } })],
    });
    if (scheduledFor) expect(requests[0].scheduledFor).toBe(scheduledFor);
    expect(requests[0]).not.toHaveProperty("mediaItems");
    expect(deps.uploadImpl).not.toHaveBeenCalled();
    expect(deps.spawnImpl).not.toHaveBeenCalled();
    expect(res.publication).toMatchObject({
      status: "review", marketingPostId: postId, scheduledFor,
      targets: [expect.objectContaining({ status: "review", provider: "crm_social" })],
    });
    expect(res.publication.postId).toBeFalsy();
    expect(workspace.socialPublications).toHaveLength(1);
    expect(pruneSocialPublicationsHistory(workspace.socialPublications, 0)).toHaveLength(1);
    await refreshPicsartSocialPostStatus({ publicationId: res.publication.id }, deps);
    await pollPendingSocialPublications({ ...deps, now: () => Date.parse("2027-01-04T12:00:00.000Z") });
    expect(requests).toHaveLength(1);
    expect(workspace.socialPublications[0].status).toBe("review");
  });

  it.each([
    ["rascunho", { ...review, action: "draft", status: "draft", ok: false }, "draft"],
    ["sem recibo", null, "unconfirmed"],
    ["ID divergente", { ...review, post_id: orgId }, "unconfirmed"],
    ["recibo de publicação imediata", { ok: true, postId, status: "published" }, "unconfirmed"],
    ["desconexão", () => { throw new Error("timeout"); }, "unconfirmed"],
    ["servidor indisponível", () => Response.json({ error: { message: "indisponível" } }, { status: 503 }), "unconfirmed"],
  ])("conserva o histórico local sem falso sucesso em %s", async (_motivo, resposta, status) => {
    const { enviar, requests, workspace, deps } = executar(resposta);
    const res = await enviar();
    expect(res.ok).toBe(false);
    expect(res.publication).toMatchObject({ status, assetId: "export-1", caption: "Legenda" });
    if (status === "draft") expect(res.publication.marketingPostId).toBe(postId);
    expect(res.publication.error).toContain("Marketing");
    expect(pruneSocialPublicationsHistory(workspace.socialPublications, 0)).toHaveLength(1);
    await pollPendingSocialPublications(deps);
    await refreshPicsartSocialPostStatus({ publicationId: res.publication.id }, deps);
    expect(requests).toHaveLength(1);
    expect(deps.uploadImpl).not.toHaveBeenCalled();
  });

  it("expõe a recusa do Drive sem oferecer outro motor", async () => {
    const { enviar, requests, deps } = executar(() => Response.json(
      { error: { code: "validation_failed", message: "Aprove no Google Drive." } }, { status: 422 },
    ));
    await expect(enviar()).resolves.toMatchObject({
      ok: false, publication: { status: "failed", error: "Aprove no Google Drive." },
    });
    expect(requests).toHaveLength(1);
    expect(deps.uploadImpl).not.toHaveBeenCalled();
  });

  it("separa pedidos de revisão de destinos com envio direto", async () => {
    const { enviar, requests, deps } = executar(review);
    await expect(enviar({ targets: [destino, { provider: "whatsapp", platform: "whatsapp", accountId: "conversa" }] }))
      .rejects.toThrow(/separad/);
    expect(requests).toHaveLength(0);
    expect(deps.uploadImpl).not.toHaveBeenCalled();
  });

  it("impede o envio sob organização divergente da sessão", async () => {
    const { enviar, requests } = executar(review, { binding: { status: "unbound", orgId: postId } });
    await expect(enviar()).rejects.toThrow(/organização/i);
    expect(requests).toHaveLength(0);
  });

  it("mantém consulta de status dos IDs de provedor do histórico anterior", async () => {
    const { workspace, requests, deps } = executar({ status: "published", postId: "legado" });
    workspace.socialPublications.push({
      id: "pub-antiga", assetId: "export-1", status: "publishing", postId: "legado",
      targets: [{ ...destino, postId: "legado", status: "publishing" }],
    });
    await refreshPicsartSocialPostStatus({ publicationId: "pub-antiga" }, deps);
    expect(requests).toEqual([{ action: "post_status", postId: "legado", post_id: "legado" }]);
    expect(workspace.socialPublications[0].status).toBe("published");
  });

  it("oferece destino de conferência no Marketing e não mostra recibo de publicação para a revisão", () => {
    const pasta = "../../estudio/apps/web/src/operations/";
    const ler = nome => readFileSync(new URL(pasta + nome, import.meta.url), "utf8");
    const tela = ler("social-publish-composer.tsx");
    expect(tela).toContain("Solicitar revisão no Marketing");
    expect(tela).toContain("/app/marketing/postagens");
    expect(tela.indexOf("if (avisoMarketing)")).toBeGreaterThan(0);
    expect(tela.indexOf("if (avisoMarketing)")).toBeLessThan(tela.indexOf("setPublishedResult(res.publication)"));
    expect(ler("shell.tsx")).toContain("Em revisão no Marketing");
    expect(ler("pages.tsx")).toContain("/app/marketing/postagens");
    expect(tela).toContain("socialSnapshot.canOpenMarketing ?");
    expect(ler("pages.tsx")).toContain("canOpenMarketing ?");
    expect(tela).toContain("Peça a um gestor");
    expect(ler("pages.tsx")).toContain("Peça a um gestor");
  });
});
