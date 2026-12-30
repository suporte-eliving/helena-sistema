import { createHmac } from "node:crypto";
import type { SupabaseClient } from "@supabase/supabase-js";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { processMarketingProviderWebhook } from "./webhooks";

const marcar = vi.hoisted(() => vi.fn());
vi.mock("./publisher", () => ({ markDestinationPublishVerified: marcar }));
vi.mock("@/lib/audit", () => ({ audit: vi.fn() }));
vi.mock("@/lib/instalacao/config", () => ({ valorDaInstalacao: vi.fn() }));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: vi.fn() }));

type Linha = Record<string, unknown>;
function banco(rede = "instagram") {
  const entrega = {
    id: "entrega", organization_id: "empresa", post_id: "post", revision: 2, connection_id: "conexao",
    destination_id: "conta", provider: "zernio", platform: rede, status: "submitted",
    remote_id: "remoto", permalink: null, confirmed_at: null, updated_at: "2026-10-01T00:00:00Z",
  };
  const postagem = { id: "post", organization_id: "empresa", revision: 2, status: "processing", updated_at: "versao" };
  const tentativas: Linha[] = [];
  const eventos: Linha[] = [];
  const entregas: Linha[] = [entrega];
  const tabelas: Record<string, Linha[]> = {
    marketing_deliveries: entregas, marketing_posts: [postagem],
    marketing_delivery_attempts: tentativas, marketing_webhook_events: eventos,
  };
  const db = {
    from(tabela: string) {
      const linhas = tabelas[tabela];
      if (!linhas) throw new Error("Tabela fora da prova");
      let selecionadas = [...linhas];
      let mudanca: Linha | undefined;
      function resposta() {
        if (mudanca) for (const linha of selecionadas) Object.assign(linha, mudanca);
        return { data: selecionadas, count: selecionadas.length, error: null };
      }
      const q = {
        select() { return q; },
        eq(campo: string, valor: unknown) {
          selecionadas = selecionadas.filter((r) => r[campo] === valor);
          return q;
        },
        update(valor: Linha) { mudanca = valor; return q; },
        insert(valor: Linha) {
          if (linhas === eventos && eventos.some((e) => e.provider === valor.provider && e.event_id === valor.event_id)) {
            return { error: { code: "23505" } };
          }
          linhas.push(valor);
          return { error: null };
        },
        maybeSingle: async () => ({ data: resposta().data[0] ?? null, error: null }),
        then: (resolve: (valor: ReturnType<typeof resposta>) => unknown) => Promise.resolve(resposta()).then(resolve),
      };
      return q;
    },
  } as unknown as SupabaseClient;
  function notificar(campos: Linha, valida = true) {
    const rawBody = JSON.stringify({ event: "post.published", ...campos });
    const chave = "somente-dados-sinteticos";
    const assinatura = createHmac("sha256", chave).update(rawBody).digest("hex");
    return processMarketingProviderWebhook({
      db, rawBody, provider: "zernio", secretOverride: chave,
      headers: new Headers({ "x-zernio-signature": valida ? assinatura : "invalida" }),
    });
  }
  return { entrega, entregas, postagem, tentativas, eventos, notificar };
}

const instagram = "https://www.instagram.com/p/AbC/";
const conta = { platform: "instagram", accountId: "conta", status: "published" };
beforeEach(() => { vi.clearAllMocks(); });

describe("Identidade do recibo de publicação", () => {
  it.each(["postId", "remoteId"])("separa id do evento de %s e confirma uma única vez", async (campo) => {
    const b = banco();
    const dados = { ...conta, id: "evento", [campo]: "remoto", externalId: "entrega" };
    await expect(b.notificar(dados, false)).resolves.toMatchObject({ ok: false, httpStatus: 401 });
    expect(b.eventos).toHaveLength(0);
    await expect(b.notificar(dados)).resolves.toMatchObject({ ok: true, eventId: "evento", resolvedOrgId: "empresa" });
    expect(b.entrega).toMatchObject({ status: "published", remote_id: "remoto" });
    expect(b.postagem.status).toBe("published");
    await expect(b.notificar(dados)).resolves.toMatchObject({ ok: true, duplicate: true });
    await expect(b.notificar({ ...dados, [campo]: "outra" })).resolves.toMatchObject({ ok: false, httpStatus: 409 });
    expect(b.eventos).toHaveLength(1);
    expect(b.eventos[0]).toMatchObject({ event_id: "evento", delivery_id: "entrega", processed_status: "processed" });
    expect(b.tentativas).toHaveLength(1);
    expect(b.tentativas[0]).toMatchObject({ phase: "webhook", remote_id: "remoto", outcome: "published" });
    expect(marcar).toHaveBeenCalledTimes(1);
  });

  it("não entrega outra publicação do perfil quando id coincide com o post errado", async () => {
    const b = banco();
    const dados = { ...conta, id: "remoto", postId: "outra" };
    await b.notificar(dados);
    expect(b.eventos[0]).toMatchObject({ event_id: "remoto", processed_status: "unmatched_delivery" });
    expect(b.entrega).toMatchObject({ status: "submitted", confirmed_at: null });
    expect(b.postagem.status).toBe("processing");
    expect(b.tentativas).toHaveLength(0);
    expect(marcar).not.toHaveBeenCalled();
  });

  it.each([
    { eventId: "evento", id: "remoto", ...conta },
    { id: "evento", post: { id: "remoto", ...conta } },
    { id: "evento", post: { _id: "remoto", ...conta } },
  ])("mantém os formatos anteriores com ID próprio da publicação %#", async (dados) => {
    const b = banco();
    await expect(b.notificar(dados)).resolves.toMatchObject({ eventId: "evento", resolvedOrgId: "empresa" });
    expect(b.entrega.status).toBe("published");
  });
});

describe("Resultados por conta no recibo Zernio", () => {
  const post = { _id: "remoto", externalId: "entrega", platformPostUrl: instagram };

  it("reconhece a conta em results sem tomar o link geral de outra", async () => {
    const b = banco();
    const dados = { id: "evento", post, results: [{ ...conta, accountId: "segunda" }, conta] };
    await expect(b.notificar(dados)).resolves.toMatchObject({ ok: true, resolvedOrgId: "empresa" });
    expect(b.entrega).toMatchObject({ status: "published", permalink: null });
    expect(b.postagem.status).toBe("published");
    await expect(b.notificar(dados)).resolves.toMatchObject({ duplicate: true });
    expect(b.tentativas).toHaveLength(1);
    expect(marcar).toHaveBeenCalledTimes(1);
  });

  it("conserva apenas o permalink válido do destino certo", async () => {
    const b = banco();
    await b.notificar({
      id: "evento", post,
      results: [{ ...conta, permalink: "https://instagram.com/p/Destino/?ref=x" }, { ...conta, accountId: "segunda" }],
    });
    expect(b.entrega).toMatchObject({ status: "published", permalink: "https://instagram.com/p/Destino/" });
  });

  it.each([
    { rede: "facebook", results: [{ ...conta, platform: "facebook", accountId: "segunda" }] },
    { rede: "instagram", results: [{ ...conta, status: "pending" }] },
    { rede: "instagram", results: [conta, conta] },
    { rede: "instagram", results: [{ ...conta, platform: "facebook" }] },
    { rede: "facebook", results: [] },
    { rede: "instagram", results: null },
  ])("o sucesso geral não basta diante de resultado divergente ou inconclusivo %#", async ({ rede, results }) => {
    const b = banco(rede);
    await b.notificar({ id: "evento", post, accountId: "conta", platform: rede, results });
    expect(b.entrega).toMatchObject({ status: "submitted", permalink: null, confirmed_at: null });
    expect(b.postagem.status).toBe("processing");
    expect(b.tentativas).toHaveLength(0);
    expect(marcar).not.toHaveBeenCalled();
  });

  it("não contorna uma lista platforms já presente", async () => {
    const b = banco();
    await b.notificar({ id: "evento", post: { ...post, platforms: [] }, results: [conta] });
    expect(b.entrega.status).toBe("submitted");
    expect(b.tentativas).toHaveLength(0);
    expect(marcar).not.toHaveBeenCalled();
  });
});

describe("Instante por destino após uma falha de publicação", () => {
  it.each(["instagram", "facebook"])("data a confirmação de %s no sucesso e preserva o horário no replay", async (rede) => {
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      const b = banco(rede);
      const anterior = "2026-10-01T08:00:00.000Z";
      const falhou = "2026-10-01T09:00:00.000Z";
      const confirmou = "2026-10-01T10:00:00.000Z";
      const outra = {
        ...b.entrega, id: "outra", remote_id: "anterior", destination_id: "outra-conta",
        platform: rede === "instagram" ? "facebook" : "instagram",
        status: "published", confirmed_at: anterior,
      };
      b.entregas.push(outra);
      const alvo = { postId: "remoto", externalId: "entrega", platform: rede, accountId: "conta" };
      const falha = { ...alvo, eventId: "falha", event: "post.failed" };
      const sucesso = { ...alvo, eventId: "sucesso", event: "post.published" };

      vi.setSystemTime(new Date(falhou));
      await expect(b.notificar(falha)).resolves.toMatchObject({ ok: true, resolvedOrgId: "empresa" });
      expect(b.entrega).toMatchObject({ status: "failed", confirmed_at: falhou });
      expect(b.postagem.status).toBe("partial");

      vi.setSystemTime(new Date(confirmou));
      await expect(b.notificar(sucesso)).resolves.toMatchObject({ ok: true, resolvedOrgId: "empresa" });
      expect(b.postagem.status).toBe("published");
      expect(b.entrega).toMatchObject({ status: "published", confirmed_at: confirmou, last_checked_at: confirmou });

      vi.setSystemTime(new Date("2026-10-01T11:00:00.000Z"));
      await expect(b.notificar(sucesso)).resolves.toMatchObject({ ok: true, duplicate: true });
      await expect(b.notificar({ ...sucesso, eventId: "mesmo-resultado" }))
        .resolves.toMatchObject({ ok: true, ignoredOutOfOrder: true });
      await expect(b.notificar({ ...falha, eventId: "falha-tardia" }))
        .resolves.toMatchObject({ ok: true, ignoredOutOfOrder: true });
      expect(b.entrega).toMatchObject({ status: "published", confirmed_at: confirmou, last_checked_at: confirmou });
      expect(outra).toMatchObject({ status: "published", confirmed_at: anterior });
      expect(b.postagem.status).toBe("published");
      expect(b.tentativas.map((t) => t.outcome)).toEqual(["permanent_error", "published"]);
      expect(marcar).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });
});
