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
function banco(rede: string, anterior: string | null) {
  const entrega = {
    id: "entrega", organization_id: "empresa", post_id: "post", revision: 2, connection_id: "conexao",
    destination_id: "conta", provider: "zernio", platform: rede, status: "submitted",
    remote_id: "remoto", permalink: anterior, confirmed_at: null, updated_at: "2026-10-01T00:00:00Z",
  };
  const postagem = { id: "post", organization_id: "empresa", revision: 2, status: "processing", updated_at: "versao" };
  const tentativas: Linha[] = [];
  const eventos: Linha[] = [];
  const tabelas: Record<string, Linha[]> = {
    marketing_deliveries: [entrega], marketing_posts: [postagem],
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
    const rawBody = JSON.stringify({
      event: "post.published", eventId: "evento", post: { _id: "remoto", externalId: "entrega", ...campos },
    });
    const chave = "somente-dados-sinteticos";
    const assinatura = createHmac("sha256", chave).update(rawBody).digest("hex");
    return processMarketingProviderWebhook({
      db, rawBody, provider: "zernio", secretOverride: chave,
      headers: new Headers({ "x-zernio-signature": valida ? assinatura : "invalida" }),
    });
  }
  return { entrega, postagem, tentativas, eventos, notificar };
}

const instagram = "https://www.instagram.com/p/AbC/";
const facebook = "https://www.facebook.com/loja/posts/123";
const outro = "https://exemplo.test/p/invalido";
const conta = { platform: "instagram", accountId: "conta", status: "published" };

beforeEach(() => { vi.clearAllMocks(); });

describe("Links de publicação nos recibos assinados", () => {
  it.each([
    { rede: "instagram", recebido: outro, anterior: null, esperado: null },
    { rede: "instagram", recebido: undefined, anterior: outro, esperado: null },
    { rede: "instagram", recebido: facebook, anterior: instagram + "?ref=antes", esperado: instagram },
    { rede: "instagram", recebido: instagram + "?ref=antes#r", anterior: outro, esperado: instagram },
    { rede: "facebook", recebido: instagram, anterior: facebook, esperado: facebook },
    { rede: "facebook", recebido: facebook + "?ref=teste", anterior: null, esperado: facebook },
  ])("preserva a confirmação e deduplica mesmo com link ausente ou indevido %#", async (cenario) => {
    const { rede, anterior, recebido, esperado } = cenario;
    const b = banco(rede, anterior);
    const post = { platforms: [{ ...conta, platform: rede, platformPostUrl: recebido }] };
    await expect(b.notificar(post)).resolves.toMatchObject({ ok: true, httpStatus: 200, resolvedOrgId: "empresa" });
    expect(b.entrega).toMatchObject({ status: "published", remote_id: "remoto", permalink: esperado });
    expect(b.entrega.confirmed_at).toBeTruthy();
    expect(b.postagem.status).toBe("published");
    await expect(b.notificar(post)).resolves.toMatchObject({ ok: true, duplicate: true });
    expect(b.eventos).toHaveLength(1);
    expect(b.eventos[0]?.processed_status).toBe("processed");
    expect(b.tentativas).toHaveLength(1);
    expect(b.tentativas[0]).toMatchObject({ phase: "webhook", outcome: "published", remote_id: "remoto" });
    expect(marcar).toHaveBeenCalledTimes(1);
  });

  it("não copia o link geral de outro perfil quando o post tem vários destinos", async () => {
    const b = banco("instagram", null);
    await b.notificar({
      platforms: [conta, { ...conta, accountId: "segunda", platformPostUrl: instagram }],
      platformPostUrl: instagram,
    });
    expect(b.entrega).toMatchObject({ status: "published", permalink: null });
  });

  it("preserva os parâmetros essenciais de uma postagem de Página sem matriz de destinos", async () => {
    const b = banco("facebook", null);
    await b.notificar({ accountId: "conta", platform: "facebook-page",
      platformPostUrl: "https://facebook.com/permalink.php?id=123&story_fbid=456&ref=amostra" });
    expect(b.entrega).toMatchObject({ status: "published",
      permalink: "https://facebook.com/permalink.php?story_fbid=456&id=123" });
  });

  it("não atribui sucesso pela aparência do link quando a assinatura ou a conta divergem", async () => {
    const b = banco("instagram", null);
    const post = { platforms: [{ ...conta, platformPostUrl: instagram }] };
    await expect(b.notificar(post, false)).resolves.toMatchObject({ ok: false });
    expect(b.eventos).toHaveLength(0);
    await b.notificar({ platforms: [{ ...conta, accountId: "segunda", platformPostUrl: instagram }] });
    expect(b.entrega).toMatchObject({ status: "submitted", permalink: null });
    expect(b.tentativas).toHaveLength(0);
    expect(marcar).not.toHaveBeenCalled();
  });
});
