import type { SupabaseClient } from "@supabase/supabase-js";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { runMarketingWorker } from "./worker";

const canal = vi.hoisted(() => ({ consulta: vi.fn(), envio: vi.fn(), marcar: vi.fn() }));
vi.mock("@/lib/audit", () => ({ audit: vi.fn() }));
vi.mock("./account-metrics", () => ({ syncDailyMarketingAccountMetrics: vi.fn() }));
vi.mock("@/lib/marketing/queries", () => ({ getMarketingAnalyticsReport: vi.fn() }));
vi.mock("@/lib/marketing/external-links", () => ({ generateExternalToken: vi.fn(), hashExternalToken: vi.fn() }));
vi.mock("@/lib/marketing/drive", () => ({ syncDueMarketingDriveSources: vi.fn() }));
vi.mock("@/lib/email/roteador", () => ({ sendEmail: vi.fn(), emailConfigurado: vi.fn() }));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: vi.fn() }));
vi.mock("@/lib/webhooks/secrets", () => ({ decryptWebhookSecret: async () => "simulado" }));
vi.mock("./media-inspector", () => ({ resolveMediaForDelivery: vi.fn(), MediaInspectionError: class extends Error {} }));
vi.mock("./publisher", () => ({
  dispatchDelivery: canal.envio, pollDelivery: canal.consulta, markDestinationPublishVerified: canal.marcar,
  recordSocialProviderOperationCost: vi.fn(), PublishError: class extends Error {},
}));

type Linha = Record<string, unknown>;

type Concorrencia = "data" | "cancelada" | "revisao" | "persistente" | "incompleto";

function banco(rede: string, permalink: string | null, concorrencia?: Concorrencia) {
  const conexao = "00000000-0000-4000-8000-000000000001";
  const destino = { connection_id: conexao, destination_id: "conta", platform: rede, provider: "zernio" };
  const entrega = {
    ...destino, id: "entrega", organization_id: "empresa", post_id: "post", revision: 4,
    status: "sending", scheduled_by: "gestor", updated_at: "2026-01-01T00:00:00Z",
    remote_id: "remoto", claimed_from_status: "submitted", permalink,
  };
  const linhas: Record<string, Linha> = {
    organizations: { status: "active" },
    marketing_posts: {
      id: "post", organization_id: "empresa", status: "processing",
      revision: 4, approved_revision: 4, updated_at: "2026-01-01T00:00:00Z",
    },
    marketing_versions: {
      payload: { title: "Teste", content: "Legenda sintética", targets: [destino],
        media_items: [{ type: "image", asset_id: "00000000-0000-4000-8000-000000000002" }] },
    },
    marketing_provider_connections: {
      id: conexao, provider: "zernio", enabled: true, connection_state: "account_connected",
      scope_mode: "all", credential_encrypted: "simulado",
    },
    marketing_destination_grants: {
      id: "grant", enabled: true, organization_id: "empresa", connection_id: conexao,
      destination_uuid: "destino", remote_destination_id: "conta", min_role: "manager",
    },
    user_organizations: { role: "manager" },
    marketing_remote_destinations: {
      id: "destino", connection_id: conexao, remote_destination_id: "conta",
      provider: "zernio", network: rede, remote_status: "ACTIVE",
    },
    marketing_deliveries: entrega,
  };
  const salvas: Linha[] = [];
  const tentativas: Linha[] = [];
  const post = linhas.marketing_posts!;
  const gravacoes: Linha[] = [];
  const db = {
    rpc: async () => ({ data: [entrega], error: null }),
    from(tabela: string) {
      const unica = async () => ({ data: linhas[tabela] ? { ...linhas[tabela] } : null, error: null });
      const filtros: Linha = {};
      let alteracao: Linha | undefined;
      const q = {
        eq(campo: string, valor: unknown) {
          filtros[campo] = valor;
          return q;
        },
        is: () => q, lt: () => q, maybeSingle: unica, single: unica,
        upsert: vi.fn(), error: null, data: [] as Linha[], count: null as number | null,
        select(campos: string, opcoes?: { count?: string }) {
          if (campos === "id") q.data = [{ id: entrega.id }];
          if (campos === "status" && tabela === "marketing_deliveries") {
            q.data = salvas;
            q.count = opcoes?.count === "exact" ? salvas.length : null;
          }
          if (tabela === "marketing_posts" && alteracao && campos === "id,organization_id,revision,status") {
            gravacoes.push(filtros);
            if (gravacoes.length === 1 || concorrencia === "persistente") {
              if (concorrencia === "cancelada") post.status = "cancelled";
              if (concorrencia === "revisao") Object.assign(post, { revision: 5, status: "draft" });
              if (concorrencia === "data" || concorrencia === "persistente") {
                post.updated_at = "2030-01-01T00:00:0" + gravacoes.length + "Z";
              }
            }
            if (Object.entries(filtros).every(([chave, valor]) => post[chave] === valor)) {
              Object.assign(post, alteracao);
              q.data = [concorrencia === "incompleto" ? { id: post.id } : { ...post }];
            }
          }
          return q;
        },
        insert(valor: Linha) {
          if (tabela === "marketing_delivery_attempts") tentativas.push(valor);
        },
        update(valor: Linha) {
          if (tabela === "marketing_posts") alteracao = valor;
          if (tabela === "marketing_deliveries" && valor.error_code !== "sending_interrupted") salvas.push(valor);
          return q;
        },
      };
      return q;
    },
  } as unknown as SupabaseClient;
  return { db, salvas, tentativas, post, gravacoes, entrega };
}

const ig = "https://www.instagram.com/p/Exemplo/";
const fb = "https://www.facebook.com/loja/posts/123";
const alheio = "https://exemplo.test/p/1";
beforeEach(() => { vi.clearAllMocks(); });

describe("Link opcional ao persistir a reconciliação", () => {
  it.each([
    { rede: "instagram", anterior: alheio, recebido: null, esperado: null },
    { rede: "facebook", anterior: ig, recebido: null, esperado: null },
    { rede: "instagram", anterior: ig + "?ref=antes", recebido: alheio, esperado: ig },
    { rede: "facebook", anterior: alheio, recebido: fb + "?ref=atual", esperado: fb },
    { rede: "linkedin", anterior: alheio, recebido: null, esperado: alheio },
  ])("mantém a confirmação, sem iniciar outro envio %#", async ({ rede, anterior, recebido, esperado }) => {
    const { db, salvas, tentativas } = banco(rede, anterior);
    canal.consulta.mockResolvedValueOnce({ status: "published", remote_id: "remoto", permalink: recebido });
    await expect(runMarketingWorker(db, { skipMaintenance: true })).resolves.toMatchObject({ failed: 0 });
    expect(canal.consulta).toHaveBeenCalledTimes(1);
    expect(canal.envio).not.toHaveBeenCalled();
    expect(canal.marcar).toHaveBeenCalledTimes(1);
    expect(salvas).toEqual([expect.objectContaining({
      status: "published", remote_id: "remoto", permalink: esperado, confirmed_at: expect.any(String),
    })]);
    expect(tentativas).toEqual([expect.objectContaining({ phase: "poll", outcome: "published", remote_id: "remoto" })]);
  });
});

describe("Resumo da postagem quando o próprio worker recebe a última confirmação", () => {
  it.each(["data", "cancelada", "revisao"] as const)(
    "confere novamente a postagem após disputa por %s sem repetir a consulta ao canal",
    async (concorrencia) => {
      const { db, post, gravacoes, tentativas } = banco("instagram", null, concorrencia);
      canal.consulta.mockResolvedValueOnce({ status: "published", remote_id: "remoto", permalink: null });
      await runMarketingWorker(db, { skipMaintenance: true });
      expect(gravacoes[0]).toEqual({
        id: "post", organization_id: "empresa", revision: 4,
        status: "processing", updated_at: "2026-01-01T00:00:00Z",
      });
      if (concorrencia === "data") {
        expect(gravacoes).toHaveLength(2);
        expect(gravacoes[1]?.updated_at).toBe("2030-01-01T00:00:01Z");
        expect(post.status).toBe("published");
      } else {
        expect(gravacoes).toHaveLength(1);
        expect(post.status).toBe(concorrencia === "cancelada" ? "cancelled" : "draft");
      }
      expect(canal.consulta).toHaveBeenCalledTimes(1);
      expect(canal.envio).not.toHaveBeenCalled();
      expect(tentativas).toHaveLength(1);
    },
  );

  it.each(["persistente", "incompleto"] as const)("sinaliza conflito ou recibo de resumo %s", async (modo) => {
    const { db, gravacoes, tentativas } = banco("facebook", null, modo);
    canal.consulta.mockResolvedValueOnce({ status: "published", remote_id: "remoto", permalink: null });
    await expect(runMarketingWorker(db, { skipMaintenance: true }))
      .rejects.toThrow("Não foi possível consolidar o resultado.");
    expect(gravacoes).toHaveLength(modo === "persistente" ? 3 : 1);
    expect(canal.consulta).toHaveBeenCalledTimes(1);
    expect(canal.envio).not.toHaveBeenCalled();
    expect(tentativas).toHaveLength(1);
  });
});

describe("Instante de confirmação na consulta ao canal", () => {
  it.each(["submitted", "awaiting_reconciliation"])(
    "confirma na resposta da consulta com origem %s e não repete o envio",
    async (origem) => {
      vi.useFakeTimers({ toFake: ["Date"] });
      try {
        const { db, salvas, tentativas, entrega, post } = banco("instagram", null);
        const submissao = "2026-10-01T08:00:00.000Z";
        const fim = "2026-10-01T10:00:05.000Z";
        // O comando de recuperação preserva confirmed_at da falha até haver resultado novo.
        Object.assign(entrega, {
          claimed_from_status: origem, submitted_at: submissao,
          confirmed_at: "2026-10-01T09:00:00.000Z",
        });
        vi.setSystemTime(new Date("2026-10-01T10:00:00.000Z"));
        canal.consulta.mockImplementationOnce(async () => {
          vi.setSystemTime(new Date(fim));
          return { status: "published", remote_id: "remoto", permalink: null };
        });
        await expect(runMarketingWorker(db, { skipMaintenance: true })).resolves.toMatchObject({ failed: 0 });
        expect(canal.consulta).toHaveBeenCalledTimes(1);
        expect(canal.envio).not.toHaveBeenCalled();
        expect(salvas).toEqual([expect.objectContaining({
          status: "published", confirmed_at: fim, last_checked_at: fim, submitted_at: submissao,
        })]);
        expect(tentativas).toEqual([expect.objectContaining({
          phase: origem === "submitted" ? "poll" : "reconcile", outcome: "published",
        })]);
        expect(canal.marcar).toHaveBeenCalledTimes(1);
        expect(canal.marcar).toHaveBeenCalledWith(db, expect.objectContaining({ verifiedAtIso: fim }));
        expect(post.status).toBe("published");
      } finally {
        vi.useRealTimers();
      }
    },
  );
});

// As leituras da consolidação vêm do estado persistido, não da intenção de gravar.
type FalhaDoLote = "sem linha" | "erro" | "exceção" | "resposta perdida" | "erro duplo";

function loteComFalha(falha: FalhaDoLote) {
  const base = banco("instagram", null);
  const posts: Linha[] = ["a", "b", "c"].map((id) => ({ ...base.post, id }));
  const entregas: Linha[] = posts.map(({ id }) => ({
    ...base.entrega, id: "entrega-" + id, post_id: id, remote_id: "remoto-" + id,
  }));
  const alteradas: Linha[] = [];
  const resumosLidos: Linha[] = [];
  const queda = new Error("A confirmação da gravação foi interrompida.");
  const db = {
    rpc: vi.fn(async () => ({ data: entregas.map((d) => ({ ...d })), error: null })),
    from(tabela: string) {
      if (tabela !== "marketing_posts" && tabela !== "marketing_deliveries") return base.db.from(tabela);
      const filtros: Linha = {};
      let selecao = "";
      let alteracao: Linha | undefined;
      let count = false;
      const origem = tabela === "marketing_posts" ? posts : entregas;
      const linhas = () => origem.filter((item) =>
        Object.entries(filtros).every(([k, v]) => item[k] === v));
      const unica = async () => {
        const resultado = linhas();
        return { data: resultado.length === 1 ? { ...resultado[0] } : null, error: null };
      };
      function concluir() {
        if (alteracao?.error_code === "sending_interrupted") return { data: [], error: null };
        const rows = linhas();
        if (tabela === "marketing_deliveries" && !alteracao && selecao === "status") {
          resumosLidos.push({ ...filtros, exata: count });
          return { data: rows.map((d) => ({ status: d.status })), count: count ? rows.length : null, error: null };
        }
        if (!alteracao || rows.length !== 1) return { data: [], error: null };
        if (tabela === "marketing_deliveries") {
          alteradas.push(filtros);
          if (filtros.id === "entrega-b") {
            if (falha === "sem linha") return { data: [], error: null };
            if (falha === "erro") return { data: null, error: { code: "40001" } };
            if (falha !== "exceção") Object.assign(rows[0]!, alteracao);
            throw queda;
          }
        } else if (filtros.id === "a" && falha === "erro duplo") {
          return { data: null, error: { code: "40001" } };
        }
        Object.assign(rows[0]!, alteracao);
        return { data: [{ ...rows[0] }], error: null };
      }
      const q = {
        eq(campo: string, valor: unknown) { filtros[campo] = valor; return q; },
        lt: () => q, maybeSingle: unica, single: unica,
        select(campos: string, opcoes?: { count?: string }) {
          selecao = campos;
          count = opcoes?.count === "exact";
          return q;
        },
        update(valor: Linha) { alteracao = valor; return q; },
        then(resolve: (r: unknown) => void, reject: (e: unknown) => void) {
          return Promise.resolve().then(concluir).then(resolve, reject);
        },
      };
      return q;
    },
  };
  return { db: db as unknown as SupabaseClient, posts, entregas, alteradas, resumosLidos, queda, rpc: db.rpc };
}

describe("Consolidação das reservas após erro de persistência em lote", () => {
  it.each(["sem linha", "erro", "exceção", "resposta perdida", "erro duplo"] as const)(
    "reconfere as entregas do lote sem repetir operações após %s",
    async (falha) => {
      const { db, posts, entregas, alteradas, resumosLidos, queda, rpc } = loteComFalha(falha);
      for (const nome of ["a", "b"]) {
        canal.consulta.mockResolvedValueOnce({ status: "published", remote_id: "remoto-" + nome, permalink: ig });
      }
      const execucao = runMarketingWorker(db, { skipMaintenance: true });
      if (falha === "sem linha" || falha === "erro") {
        await expect(execucao).rejects.toThrow("O resultado não pôde ser persistido. A publicação exige reconciliação.");
      } else {
        // Mesmo se o resumo da primeira entrega falhar, a exceção da segunda deve permanecer visível.
        await expect(execucao).rejects.toBe(queda);
      }
      expect(rpc).toHaveBeenCalledTimes(1);
      expect(canal.envio).not.toHaveBeenCalled();
      expect(canal.consulta.mock.calls.map((args) => args[1].id)).toEqual(["entrega-a", "entrega-b"]);
      expect(alteradas).toEqual(["a", "b"].map((id) => ({
        organization_id: "empresa", id: "entrega-" + id, status: "sending",
        revision: 4, updated_at: "2026-01-01T00:00:00Z",
      })));
      const bPersistiu = falha === "resposta perdida" || falha === "erro duplo";
      expect(entregas.map((d) => d.status)).toEqual(["published", bPersistiu ? "published" : "sending", "sending"]);
      expect(posts.map((d) => d.status)).toEqual([
        falha === "erro duplo" ? "processing" : "published", bPersistiu ? "published" : "processing", "processing",
      ]);
      expect(resumosLidos).toEqual(["a", "b"].map((id) => ({
        organization_id: "empresa", post_id: id, revision: 4, exata: true,
      })));
    },
  );
});
