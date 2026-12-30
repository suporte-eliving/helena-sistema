import type { SupabaseClient } from "@supabase/supabase-js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({
  consultar: vi.fn(), publicar: vi.fn(), baixar: vi.fn(), alertar: vi.fn(),
  remover: vi.fn(), suspensas: vi.fn(),
}));

vi.mock("@/lib/channels/social/publicacao", () => ({
  consultarStatusPostCrm: m.consultar,
  publicarMidiaCanaisSociaisCrm: m.publicar,
}));
vi.mock("@/lib/organizacao/operante", () => ({ idsDeOrgsParadas: m.suspensas }));
vi.mock("@/lib/escalacao/alerta-operacional-equipe", () => ({ dispararAlertaOperacionalParaEquipe: m.alertar }));
vi.mock("@/lib/logger", () => ({ logger: { warn: vi.fn(), error: vi.fn() } }));
vi.mock("./google-drive", () => ({ baixarArquivoDriveParaTemporario: m.baixar }));
vi.mock("./comment-automation", () => ({}));

import { CONFERIR_ENVIO, REVER_CONTA } from "./confirmacao";
import { processarPublicacoesPendentes } from "./publisher";

const A = "11111111-1111-4111-8111-111111111111";
const B = "22222222-2222-4222-8222-222222222222";
const VIDEO = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const OUTRO = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const FILA = "social_video_queue";
const JOB = "social_publish_jobs";
const AGORA = Date.parse("2027-03-22T13:30:00.000Z");
const idade = (min: number) => new Date(AGORA - min * 60_000).toISOString();

type Linha = Record<string, unknown>;
type AntesDoUpdate = (tabela: string, alvo: Linha, dados: Linha) => "erro" | "zero" | void;
type Filtro = { campo: string; op: string; valor: unknown };
type Escrita = { tabela: string; filtros: Filtro[]; dados: Linha; antes: Linha };

function video(extra: Linha = {}): Linha {
  return {
    id: VIDEO, organization_id: A, status: "publishing", retry_count: 0, last_error: null,
    next_retry_at: null, published_at: null, updated_at: idade(4), created_at: idade(140),
    target_accounts: [{ platform: "instagram", accountId: "conta-a", contentType: "reel" }],
    ...extra,
  };
}

function job(extra: Linha = {}): Linha {
  return {
    id: "job-a", organization_id: A, video_id: VIDEO, account_id: "conta-a",
    platform: "instagram", content_type: "reel", status: "submitted", external_post_id: "post-a",
    error_message: null, permalink: null, submitted_at: idade(4), updated_at: idade(4),
    created_at: idade(140), published_at: null, attempts: 1, ...extra,
  };
}

function recibo(extra: Linha = {}) {
  return {
    platform: "instagram", accountId: "conta-a", contentType: "reels", postId: "post-a",
    status: "published", permalink: "https://social.example.test/ok", error: null, ...extra,
  };
}

function consulta(results: Linha[] = [recibo()], postId = "post-a") {
  return { status: "published", scheduledFor: null, publishedAt: idade(1), postId, results };
}

// Projeta só as colunas pedidas. O UPDATE reavalia o WHERE depois de
// simular a gravação rival e só devolve recibo quando houve SELECT.
function memoria(videos: Linha[], jobs: Linha[], intercalar?: AntesDoUpdate) {
  const tabelas: Record<string, Linha[]> = { [FILA]: videos, [JOB]: jobs, social_drive_sources: [] };
  const escritas: Escrita[] = [];
  const inesperado: string[] = [];
  const from = (tabela: string) => {
    const base = tabelas[tabela];
    if (!base) {
      inesperado.push(tabela);
      throw new Error("Tabela fora do ensaio: " + tabela);
    }
    const filtros: Filtro[] = [];
    let dados: Linha | undefined;
    let colunas: string | undefined;
    let limite = Infinity;
    const atende = (linha: Linha) => filtros.every(({ campo, op, valor }) => {
      const v = linha[campo];
      switch (op) {
        case "eq": case "is": return v === valor;
        case "in": return Array.isArray(valor) && valor.includes(v);
        case "not.is": return v !== valor;
        case "not.in": return !String(valor).slice(1, -1).split(",").includes(String(v));
        case "lt": return v != null && Number(v) < Number(valor);
        case "gt": return v != null && Number(v) > Number(valor);
        case "lte": return v != null && Date.parse(String(v)) <= Date.parse(String(valor));
        case "or": return linha.publish_mode === "immediate" ||
          Date.parse(String(linha.scheduled_for)) <= Date.parse(String(valor).split(".lte.")[1] ?? "");
        default: throw new Error("Operador não coberto: " + op);
      }
    });
    const executar = (unico: boolean) => {
      let registros = base.filter(atende).slice(0, limite);
      if (dados) {
        if (registros.length !== 1) inesperado.push("Faltou restringir UPDATE de " + tabela);
        const alvo = registros[0];
        if (alvo) {
          escritas.push({ tabela, filtros, dados, antes: { ...alvo } });
          const simular = intercalar?.(tabela, alvo, dados);
          if (simular === "erro") return { data: null, error: { message: "erro de gravação" } };
          registros = simular === "zero" ? [] : registros.filter(atende);
          for (const linha of registros) Object.assign(linha, dados);
        }
      }
      const campos = colunas?.split(",").map((c) => c.trim());
      const lidos = registros.map((r) =>
        !campos || campos.includes("*") ? { ...r } : Object.fromEntries(campos.map((c) => [c, r[c]])),
      );
      if (unico && lidos.length > 1) return { data: null, error: { message: "mais de uma linha" } };
      return { data: dados && !campos ? null : unico ? lidos[0] ?? null : lidos, error: null, count: lidos.length };
    };
    function filtrar(campo: string, op: string, valor: unknown): void {
      filtros.push({ campo, op, valor });
    }
    const q = {
      select(c: string) { colunas = c; return this; },
      update(mudancas: Linha) { dados = mudancas; return this; },
      eq(c: string, v: unknown) { filtrar(c, "eq", v); return this; },
      is(c: string, v: unknown) { filtrar(c, "is", v); return this; },
      in(c: string, v: unknown) { filtrar(c, "in", v); return this; },
      not(c: string, op: string, v: unknown) { filtrar(c, "not." + op, v); return this; },
      lt(c: string, v: unknown) { filtrar(c, "lt", v); return this; },
      gt(c: string, v: unknown) { filtrar(c, "gt", v); return this; },
      lte(c: string, v: unknown) { filtrar(c, "lte", v); return this; },
      or(v: string) { filtrar("", "or", v); return this; },
      order() { return this; },
      limit(n: number) { limite = n; return this; },
      maybeSingle() { return Promise.resolve(executar(true)); },
      single() { return Promise.resolve(executar(true)); },
      then(resolve: (res: unknown) => void) { resolve(executar(false)); },
    };
    return q;
  };
  const db = { from, storage: { from: () => ({ remove: m.remover }) } } as unknown as SupabaseClient;
  const processar = async (orgId: string | undefined = A) => {
    const resumo = await processarPublicacoesPendentes(db, { orgId });
    expect(inesperado).toEqual([]);
    for (const { tabela, antes, filtros } of escritas) {
      const campos = ["organization_id", "id", "status", "updated_at"];
      if (tabela === JOB) campos.push("video_id", "external_post_id");
      for (const campo of campos) {
        expect(filtros, tabela + " precisa proteger " + campo).toContainEqual({
          campo, op: antes[campo] === null ? "is" : "eq", valor: antes[campo],
        });
      }
    }
    return resumo;
  };
  return { processar, db, escritas };
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(AGORA);
  vi.resetAllMocks();
  m.suspensas.mockResolvedValue([]);
  m.remover.mockResolvedValue({ error: null });
  m.consultar.mockResolvedValue(consulta());
});

afterEach(() => {
  vi.useRealTimers();
  expect(m.publicar).not.toHaveBeenCalled();
  expect(m.baixar).not.toHaveBeenCalled();
  expect(m.alertar).not.toHaveBeenCalled();
});

describe("polling da publicação de vídeos", () => {
  it("só confirma o destino do recibo e mantém o vídeo pendente até chegar o segundo", async () => {
    const v = video();
    const reel = job();
    const story = job({ id: "job-story", content_type: "story" });
    const outro = job({ id: "job-b", organization_id: B, video_id: OUTRO });
    const { processar, db } = memoria([v, video({ id: OUTRO, organization_id: B })], [reel, story, outro]);
    expect(await processar()).toMatchObject({ publicados: 0, falhas: 0, statusAtualizados: 1 });
    expect(m.consultar).toHaveBeenCalledExactlyOnceWith(db, A, "post-a");
    expect(reel).toMatchObject({ status: "published", published_at: idade(1) });
    expect(story.status).toBe("submitted");
    expect(outro.status).toBe("submitted");
    expect(v.status).toBe("publishing");
    expect(m.remover).not.toHaveBeenCalled();

    m.consultar.mockResolvedValue(consulta([recibo({ contentType: "stories" })]));
    expect(await processar()).toMatchObject({ publicados: 1, falhas: 0, statusAtualizados: 1 });
    expect(story.status).toBe("published");
    expect(outro.status).toBe("submitted");
    expect(v.status).toBe("published");
    expect(m.remover).toHaveBeenCalledWith([A + "/video-approval/" + VIDEO + ".mp4"]);
    expect(await processar()).toMatchObject({ publicados: 0, falhas: 0, statusAtualizados: 0 });
    expect(m.consultar).toHaveBeenCalledTimes(2);
  });

  it.each([
    ["lista vazia", consulta([])],
    ["recibos duplicados", consulta([recibo(), recibo()])],
    ["conta divergente", consulta([recibo({ accountId: "conta-b" })])],
    ["rede divergente", consulta([recibo({ platform: "facebook" })])],
    ["formato divergente", consulta([recibo({ contentType: "story" })])],
    ["identificador de outro post", consulta([recibo()], "outro")],
  ] as const)("status global published não confirma %s", async (_, resposta) => {
    m.consultar.mockResolvedValue(resposta);
    const v = video();
    const j = job();
    const { processar } = memoria([v], [j]);
    expect(await processar()).toMatchObject({ publicados: 0, falhas: 0, statusAtualizados: 0 });
    expect(m.consultar).toHaveBeenCalledOnce();
    expect(j).toMatchObject({ status: "submitted", permalink: null, published_at: null });
    expect(v.status).toBe("publishing");
    expect(m.remover).not.toHaveBeenCalled();
  });

  it.each(["zero", "erro"] as const)("UPDATE do job com %s não contabiliza sucesso", async (modo) => {
    const v = video();
    const j = job();
    const { processar, escritas } = memoria([v], [j], (t) => t === JOB ? modo : undefined);
    expect(await processar()).toMatchObject({ publicados: 0, falhas: 0, statusAtualizados: 0 });
    expect(escritas.map((e) => e.tabela)).toEqual([JOB]);
    expect(j.status).toBe("submitted");
    expect(v.status).toBe("publishing");
    expect(m.remover).not.toHaveBeenCalled();
  });

  it.each(["zero", "erro"] as const)("recupera só o fecho do vídeo após %s no último UPDATE", async (modo) => {
    const v = video();
    const j = job();
    let falhar = true;
    const { processar } = memoria([v], [j], (t) => t === FILA && falhar ? modo : undefined);
    expect(await processar()).toMatchObject({ publicados: 0, falhas: 0, statusAtualizados: 1 });
    expect(j.status).toBe("published");
    expect(v.status).toBe("publishing");
    expect(m.remover).not.toHaveBeenCalled();
    falhar = false;
    vi.setSystemTime(AGORA + 6 * 60_000);
    expect(await processar()).toMatchObject({ publicados: 1, falhas: 0, statusAtualizados: 0 });
    expect(v).toMatchObject({ status: "published", retry_count: 0, next_retry_at: null });
    expect(m.remover).toHaveBeenCalledTimes(2);
    expect(m.consultar).toHaveBeenCalledOnce();
    expect(await processar()).toMatchObject({ publicados: 0, falhas: 0, statusAtualizados: 0 });
    expect(m.remover).toHaveBeenCalledTimes(2);
  });

  it.each(["recuperação", "consulta"] as const)(
    "mantém o histórico da conta substituída e conclui o destino vigente por %s", async (origem) => {
      const v = video({ updated_at: idade(15) });
      const anterior = job({
        id: "recusa-anterior", account_id: "conta-antiga", error_message: REVER_CONTA,
        status: "failed", external_post_id: null, submitted_at: null,
      });
      const original = { ...anterior };
      const atual = origem === "consulta" ? job() : job({ status: "published", published_at: idade(8) });
      const { processar } = memoria([v], [anterior, atual]);
      expect(await processar()).toMatchObject({ publicados: 1, falhas: 0, processados: 0 });
      expect(v).toMatchObject({ status: "published", last_error: null, next_retry_at: null });
      expect(atual.status).toBe("published");
      expect(anterior).toEqual(original);
      expect(m.consultar).toHaveBeenCalledTimes(origem === "consulta" ? 1 : 0);
      expect(await processar()).toMatchObject({ publicados: 0, falhas: 0, processados: 0 });
    },
  );

  it("o histórico publicado não substitui o recibo ausente de outro destino", async () => {
    const v = video({ updated_at: idade(12) });
    const anterior = job({ account_id: "outra-conta", status: "published", published_at: idade(11) });
    const { processar, escritas } = memoria([v], [anterior]);
    expect(await processar()).toMatchObject({ publicados: 0, processados: 0 });
    expect(v.status).toBe("publishing");
    expect(escritas).toEqual([]);
  });

  it.each(["fecho perdido", "outra conta em processamento", "confirmação pendente"] as const)(
    "a recusa anterior ao envio não produz uma nova tentativa na conciliação (%s)", async (caso) => {
      const v = video({
        updated_at: idade(15), retry_count: 1,
        target_accounts: ["conta-a", "conta-inativa"].map((accountId) =>
          ({ platform: "instagram", accountId, contentType: "reel" })),
      });
      const recusado = job({
        id: "job-recusa", account_id: "conta-inativa", status: "failed", external_post_id: null,
        error_message: REVER_CONTA, submitted_at: null,
      });
      const outro = caso === "outra conta em processamento" ? job() : caso === "confirmação pendente"
        ? job({ status: "failed", error_message: CONFERIR_ENVIO, external_post_id: null })
        : job({ status: "published", published_at: idade(13) });
      const { processar } = memoria([v], [recusado, outro]);
      expect(await processar()).toMatchObject({ publicados: 0, falhas: 1, processados: 0 });
      expect(v).toMatchObject({
        status: "failed", retry_count: 1, next_retry_at: null,
        last_error: caso === "confirmação pendente" ? CONFERIR_ENVIO : REVER_CONTA,
      });
      expect(recusado).toMatchObject({ status: "failed", error_message: REVER_CONTA });
      expect(outro.status).toBe(caso === "confirmação pendente" ? "failed" : "published");
      expect(m.consultar).toHaveBeenCalledTimes(caso === "outra conta em processamento" ? 1 : 0);
      vi.setSystemTime(AGORA + 86_400_000);
      expect(await processar()).toMatchObject({ processados: 0, publicados: 0, falhas: 0 });
    },
  );

  it.each([FILA, JOB])("a recuperação preserva a versão concorrente de %s", async (tabela) => {
    const v = video({ updated_at: idade(15) });
    const j = tabela === JOB ? job({ status: "submitting", external_post_id: null })
      : job({ status: "published", published_at: idade(12) });
    const { processar, escritas } = memoria([v], [j], (t, alvo) => {
      if (t === tabela) alvo.updated_at = idade(0);
    });
    expect(await processar()).toMatchObject({ publicados: 0, falhas: 0, statusAtualizados: 0 });
    expect(escritas.map((e) => e.tabela)).toEqual([tabela]);
    expect(v.status).toBe("publishing");
    expect(j.status).toBe(tabela === JOB ? "submitting" : "published");
    expect(m.remover).not.toHaveBeenCalled();
  });

  it.each(["sem id", "GET indisponível", "sem recibo"])("após 2 h mantém a conferência manual, %s", async (tipo) => {
    const v = video({ updated_at: idade(130) });
    const j = job({ submitted_at: idade(130), updated_at: idade(130),
      external_post_id: tipo === "sem id" ? null : "post-a" });
    if (tipo === "GET indisponível") m.consultar.mockRejectedValue(new Error("indisponível"));
    else m.consultar.mockResolvedValue(consulta([]));
    const { processar } = memoria([v], [j]);
    expect(await processar()).toMatchObject({ publicados: 0, falhas: 1, statusAtualizados: 1 });
    expect(j).toMatchObject({ status: "failed", error_message: CONFERIR_ENVIO });
    expect(v).toMatchObject({ status: "failed", last_error: CONFERIR_ENVIO, next_retry_at: null });
    expect(m.consultar).toHaveBeenCalledTimes(tipo === "sem id" ? 0 : 1);
    expect(await processar()).toMatchObject({ processados: 0, publicados: 0, falhas: 0, statusAtualizados: 0 });
  });

  it("mesmo após 2 h o recibo válido vence o timeout", async () => {
    const v = video({ updated_at: idade(122) });
    const j = job({ submitted_at: idade(122), updated_at: idade(122) });
    const { processar } = memoria([v], [j]);
    expect(await processar()).toMatchObject({ publicados: 1, falhas: 0, statusAtualizados: 1 });
    expect(v.status).toBe("published");
  });

  it("empresa suspensa conserva inclusive o vídeo travado e os temporários", async () => {
    m.suspensas.mockResolvedValue([A]);
    const v = video({ updated_at: idade(45) });
    const { processar, escritas } = memoria([v], [job({ status: "published" })]);
    expect(await processar()).toMatchObject({ publicados: 0, falhas: 0, statusAtualizados: 0 });
    expect(escritas).toEqual([]);
    expect(m.consultar).not.toHaveBeenCalled();
    expect(m.remover).not.toHaveBeenCalled();
  });
});
