import { randomUUID } from "node:crypto";
import type { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { POST as lancar } from "@/app/api/v1/financeiro/lancamentos/route";
import { POST as abrir } from "@/app/api/v1/financeiro/comandas/route";
import { POST as incluir } from "@/app/api/v1/financeiro/comandas/[id]/itens/route";
import { POST as propor } from "@/app/api/v1/proposals/route";
import { POST as enviar } from "@/app/api/v1/estudio/enviar-whatsapp/route";

type Linha = Record<string, unknown>;
const teste = vi.hoisted(() => ({
  banco: {} as unknown,
  org: "", ator: "", negar: false, moedaAusente: false,
  sequencia: vi.fn(),
  env: { INTERNAL_SECRET: "segredo-somente-para-os-testes-locais" },
  auditoria: vi.fn(), aviso: vi.fn(), upload: vi.fn(), envio: vi.fn(),
}));
vi.mock("@/lib/env", () => ({ env: teste.env }));
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => teste.banco }));
vi.mock("@/lib/supabase/admin", () => ({
  createAdminClient: () => ({ storage: { from: () => ({ upload: teste.upload }) } }),
}));
vi.mock("@/lib/auth/require-role", () => ({
  requireRole: async () => teste.negar ? { ok: false, response: new Response(null, { status: 403 }) } :
    { ok: true, org: { orgId: teste.org }, user: { id: teste.ator, idioma: "pt" } },
}));
vi.mock("@/lib/audit", () => ({ audit: teste.auditoria }));
vi.mock("@/lib/logger", () => ({ logger: { warn: teste.aviso, error: vi.fn() } }));
vi.mock("@/lib/impersonate/support", () => ({ requireSupportWrite: async () => null }));
vi.mock("@/lib/instalacao/modulos", () => ({ moduloLigado: async () => true }));
vi.mock("@/lib/financeiro/conta-do-lancamento", () => ({ conferirContaDoLancamento: async () => null }));
vi.mock("@/lib/financeiro/comissao-do-item", () => ({ percentualDoItem: async () => 0 }));
vi.mock("@/lib/catalogo/moeda-da-org", () => ({ moedaConfirmadaDaOrganizacao: async () => teste.moedaAusente ? null : "BRL" }));
vi.mock("@/lib/i18n/dicionario", () => ({ traduzir: (s: string) => s }));
vi.mock("@/lib/propostas/porta", () => ({ sePropostasDesligadas: async () => null }));
vi.mock("@/lib/propostas/itens", () => ({
  resolverItensDaProposta: async () => ({ ok: true, totalCents: 0, itens: [], pricingStatus: "missing" }),
}));
vi.mock("@/lib/propostas/padroes-da-organizacao", () => ({ resolverPadroesDaProposta: () => ({}) }));
vi.mock("@/lib/propostas/data-no-fuso", () => ({ fusoDaOrganizacao: async () => "UTC", somarDiasNoFuso: () => null }));
vi.mock("@/lib/leads/activity-emitter", () => ({ emitLeadActivity: vi.fn() }));
vi.mock("@/lib/estudio/modulo", () => ({ seEstudioDesligado: async () => null }));
vi.mock("@/lib/estudio/supervisor", () => ({ garantirEstudioRodando: async () => ({ online: true }) }));
vi.mock("@/lib/estudio/assinatura-proxy", () => ({
  urlInternaDoEstudio: () => "https://estudio-ficticio.invalid", cabecalhosAssinadosDoEstudio: () => ({}),
}));
vi.mock("@/lib/branding/saida", () => ({ marcaDaSaida: async () => ({}) }));
vi.mock("@/lib/channels/archived", () => ({
  ARCHIVED_AT: "archived_at", queryTolerantToMissingArchived: (ler: () => unknown) => ler(),
}));
vi.mock("@/lib/channels/desativado", () => ({ canalDesativado: () => false }));
vi.mock("@/lib/channels/janela", () => ({ estadoDaJanela: () => ({ tipo: "aberta" }) }));
vi.mock("@/lib/channels/numero-do-atendente", () => ({
  quadroDoNumero: async () => ({ quadro: {} }), vereditoDoNumero: () => ({ ok: true }),
}));
vi.mock("@/lib/messaging/media/upload-validation", () => ({ validateOutboundMedia: () => ({ ok: true }) }));
vi.mock("@/lib/inbox/assumir-conversa-apos-envio", () => ({ assumirConversaAposEnvio: vi.fn() }));
vi.mock("@/app/api/v1/messages/_handler", () => ({ sendMessageHandler: teste.envio }));

const tabelas = new Map<string, Linha[]>();
function linhas(nome: string) {
  if (!tabelas.has(nome)) tabelas.set(nome, []);
  return tabelas.get(nome)!;
}
const chaves = "idempotency_keys";
let falha = "";
function consulta(nome: string) {
  const filtros: Linha = {};
  let novo: Linha | null = null;
  let mudanca: Linha | null = null;
  let colunas = "";
  const executar = async () => {
    const registros = linhas(nome);
    const chave = nome === chaves;
    if (chave && falha === (novo ? "reservar" : mudanca ? "confirmar" : "ler")) {
      return { data: null, error: { code: "indisponivel" } };
    }
    if (chave && ((novo && falha === "sem reserva") || (mudanca && falha === "sem recibo"))) {
      return { data: null, error: null };
    }
    let registro = registros.find((r) => Object.entries(filtros).every(([k, v]) => r[k] === v));
    if (novo) {
      const valores = novo;
      if (chave && registros.some((r) =>
        r.key === valores.key && r.endpoint === valores.endpoint && r.organization_id === valores.organization_id)) {
        return { data: null, error: { code: "23505" } };
      }
      registro = { id: randomUUID(), ...(nome === "sales" ? { status: "open" } : {}), ...novo };
      registros.push(registro);
      if (!chave && falha === "sem dados") return { data: null, error: null };
      if (!chave && falha === "apos efeito") throw new Error("resposta perdida");
    }
    if (registro && mudanca) Object.assign(registro, mudanca);
    if (nome === "conversations") return { data: registro ?? null, error: null };
    const linha = registro;
    return {
      data: linha ? Object.fromEntries(colunas.split(/,\s*/).map((k) => [k, linha[k]])) : null,
      error: null,
    };
  };
  const q = {
    select(s: string) { colunas = s; return q; },
    insert(r: Linha) { novo = r; return q; },
    update(r: Linha) { mudanca = r; return q; },
    eq(k: string, v: unknown) { filtros[k] = v; return q; },
    is(k: string, v: unknown) { filtros[k] = v; return q; },
    single: executar, maybeSingle: executar,
  };
  return q;
}

const comanda = randomUUID(), canal = randomUUID(), conversa = randomUUID(), negocio = randomUUID();
const caixa = { account_id: randomUUID(), direction: "in", amount_cents: 3600, description: "Serviço avulso", entry_date: "2026-11-04" };
const item = { description: "Item avulso", unit_price_cents: 600 };
const video = { conversation_id: conversa, asset_id: "arquivo-ficticio", caption: "Legenda particular" };
const proposta = { lead_id: negocio, titulo: "Proposta reservada", itens: [] };
function pedido(corpo: object, chave: string | null) {
  return new Request("https://teste.invalid", {
    method: "POST", body: JSON.stringify(corpo), headers: chave === null ? {} : { "Idempotency-Key": chave },
  }) as NextRequest;
}
const ctx = (id: string = comanda) => ({ params: Promise.resolve({ id }) });
beforeEach(() => {
  tabelas.clear();
  falha = "";
  vi.clearAllMocks();
  teste.org = randomUUID();
  teste.ator = randomUUID();
  teste.negar = false;
  teste.moedaAusente = false;
  teste.sequencia.mockResolvedValue({ data: 18, error: null });
  teste.env.INTERNAL_SECRET = "segredo-somente-para-os-testes-locais";
  teste.banco = {
    from: consulta,
    rpc: async (nome: string, args: { p_dados: Linha; p_org: string }) => {
      if (nome !== "fn_proposta_gravar_rascunho") return teste.sequencia(nome, args);
      const criada = {
        ...args.p_dados, id: randomUUID(), organization_id: args.p_org, revision: 1, status: "rascunho",
      };
      linhas("crm_proposals").push(criada);
      if (falha === "recibo proposta") return { data: null, error: null };
      if (falha === "rede proposta") throw new Error("resposta perdida");
      return { data: { proposal: criada, items: [] }, error: null };
    },
  };
  const organization_id = teste.org;
  linhas("sales").push({ organization_id, id: comanda, status: "open" });
  linhas("crm_leads").push({ organization_id, id: negocio, contact_id: randomUUID() });
  linhas("organizations").push({ id: organization_id, settings: {} });
  linhas("conversations").push({
    id: conversa, organization_id, status: "open", channel: "whatsapp", last_inbound_at: null,
    contacts: { organization_id, is_blocked: false, is_personal: false },
    channel_sessions: { id: canal, organization_id, provider: "exemplo", metadata: {} },
  });
  teste.upload.mockResolvedValue({ error: null });
  teste.envio.mockImplementation(async () => {
    const mensagem = { id: randomUUID(), conversation_id: conversa, status: "queued" };
    linhas("messages").push({
      ...mensagem, organization_id, channel_session_id: canal, sent_by_user_id: teste.ator, direction: "outbound", type: "video",
    });
    return mensagem;
  });
  vi.stubGlobal("fetch", vi.fn(async () => new Response(new Uint8Array([0, 0, 1]))));
});
afterEach(() => vi.unstubAllGlobals());

describe("repetição da mesma intenção depois de recarregar a página", () => {
  it.each([
    ["caixa", lancar, caixa, 200],
    ["comanda", abrir, {}, 200],
    ["item", (req: NextRequest) => incluir(req, ctx()), item, 200],
    ["proposta", propor, proposta, 201],
    ["vídeo", enviar, video, 200],
  ] as const)("%s volta ao mesmo recurso e audita só uma vez", async (tipo, executar, entrada, status) => {
    const chave = randomUUID();
    const primeira = await executar(pedido(entrada, chave));
    expect(primeira.status).toBe(status);
    const recibo = (await primeira.json()).data;
    expect(recibo.id).toBeTruthy();
    const outra = await executar(pedido(entrada, chave));
    expect(outra.status).toBe(status);
    expect((await outra.json()).data.id).toBe(recibo.id);
    expect(teste.auditoria).toHaveBeenCalledTimes(1);
    if (tipo === "caixa" || tipo === "comanda" || tipo === "item") {
      expect(teste.auditoria).toHaveBeenCalledWith(expect.objectContaining({
        organizationId: teste.org, actorUserId: teste.ator,
        action: { caixa: "financeiro.lancamento_criado", comanda: "comanda.aberta", item: "comanda.item_incluido" }[tipo],
      }));
      expect(JSON.stringify(teste.auditoria.mock.calls)).not.toContain(caixa.description);
      expect(JSON.stringify(teste.auditoria.mock.calls)).not.toContain(item.description);
    }
    expect(linhas(chaves)).toHaveLength(1);
    const resposta = linhas(chaves)[0]!.response_body as Linha;
    expect(Object.keys(resposta).sort()).toEqual(["assinatura", "id"]);
    expect(JSON.stringify(linhas(chaves))).not.toContain(chave);
    teste.negar = true;
    expect((await executar(pedido(entrada, chave))).status).toBe(403);
  });
  it.each([
    ["channel_disabled", null, true],
    ["channel_disabled", "id-externo", false],
    ["timeout", null, false],
  ] as const)("só relê o código se for recusa anterior ao canal (%s, %s)", async (error_code, external_id, antesDoCanal) => {
    const chave = randomUUID();
    const primeira = await enviar(pedido(video, chave));
    const { data } = await primeira.json();
    Object.assign(linhas("messages")[0]!, { status: "failed", error_code, external_id, body: video.caption });
    const segunda = await enviar(pedido(video, chave));
    expect((await segunda.json()).data).toEqual({
      id: data.id, conversation_id: conversa, status: "failed", ...(antesDoCanal ? { error_code } : {}),
    });
    expect(teste.envio).toHaveBeenCalledTimes(1);
    expect(teste.upload).toHaveBeenCalledTimes(1);
    expect(teste.auditoria).toHaveBeenCalledTimes(1);
  });
  it("não duplica o upload, relê o status e não expõe a legenda no recibo", async () => {
    const chave = randomUUID();
    await enviar(pedido(video, chave));
    linhas("messages")[0]!.status = "delivered";
    const segunda = await enviar(pedido(video, chave));
    expect((await segunda.json()).data.status).toBe("delivered");
    expect(teste.envio).toHaveBeenCalledTimes(1);
    expect(teste.upload).toHaveBeenCalledTimes(1);
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(linhas(chaves))).not.toContain(video.caption);
  });
  it.each(["recibo proposta", "rede proposta"])("protege a criação cuja resposta se perdeu (%s)", async (modo) => {
    const chave = randomUUID();
    falha = modo;
    const criar = () => propor(pedido(proposta, chave));
    if (modo === "rede proposta") await expect(criar()).rejects.toThrow("resposta perdida");
    else expect((await criar()).status).toBe(409);
    falha = "";
    const outra = await criar();
    expect(outra.status).toBe(409);
    expect((await outra.json()).error.code).toBe("idempotency_in_progress");
    expect(linhas("crm_proposals")).toHaveLength(1);
    expect(linhas(chaves)).toHaveLength(1);
    expect(linhas(chaves)[0]!.response_body).toBeNull();
    expect(teste.auditoria).not.toHaveBeenCalled();
  });
  it("distingue outra intenção do mesmo negócio e o replay após mudança de status", async () => {
    const chave = randomUUID();
    await propor(pedido(proposta, chave));
    expect((await propor(pedido(proposta, randomUUID()))).status).toBe(409);
    linhas("crm_proposals")[0]!.status = "enviada";
    expect((await propor(pedido(proposta, chave))).status).toBe(201);
    expect(linhas("crm_proposals")).toHaveLength(1);
  });
});

describe("reserva em caso de falha ou concorrência", () => {
  it("confere a mesma assinatura para a data ISO e o objeto Date do pg, sem perder milissegundos", async () => {
    const chave = randomUUID();
    const agora = vi.spyOn(Date, "now").mockReturnValue(Date.parse("2026-12-01T11:45:12.456Z"));
    try {
      expect((await lancar(pedido(caixa, chave))).status).toBe(200);
      const linha = linhas(chaves)[0]!;
      linha.expires_at = new Date(String(linha.expires_at));
      expect((await lancar(pedido(caixa, chave))).status).toBe(200);
      expect(linhas("financial_entries")).toHaveLength(1);
    } finally {
      agora.mockRestore();
    }
  });
  it("mantém o contrato sem chave e recusa valor inválido quando fornecido", async () => {
    expect((await lancar(pedido(caixa, null))).status).toBe(200);
    for (const chave of ["", "outra", "aaaaaaaa-aaaa-1aaa-aaaa-aaaaaaaaaaaa"]) {
      expect((await lancar(pedido(caixa, chave))).status).toBe(422);
    }
    expect(linhas(chaves)).toHaveLength(0);
    expect(linhas("financial_entries")).toHaveLength(1);
  });
  it("as duas tentativas simultâneas criam um só lançamento", async () => {
    const chave = randomUUID();
    const enviarUma = () => lancar(pedido(caixa, chave));
    const respostas = await Promise.all([enviarUma(), enviarUma()]);
    expect(respostas.map((r) => r.status)).toContain(200);
    expect(respostas.every((r) => r.status === 200 || r.status === 409)).toBe(true);
    expect(linhas("financial_entries")).toHaveLength(1);
    expect(teste.auditoria).toHaveBeenCalledTimes(1);
  });
  it.each(["ler", "reservar", "sem reserva"])("falha ao %s impede o efeito", async (modo) => {
    falha = modo;
    const r = await lancar(pedido(caixa, randomUUID()));
    expect(r.status).toBe(409);
    expect((await r.json()).error.code).toBe("idempotency_in_progress");
    expect(linhas("financial_entries")).toHaveLength(0);
    expect(teste.auditoria).not.toHaveBeenCalled();
  });
  it.each(["confirmar", "sem recibo"])("falha em %s preserva a reserva sem repetir a gravação", async (modo) => {
    const chave = randomUUID();
    falha = modo;
    expect((await lancar(pedido(caixa, chave))).status).toBe(200);
    expect(teste.aviso).toHaveBeenCalledOnce();
    falha = "";
    expect((await lancar(pedido(caixa, chave))).status).toBe(409);
    expect(linhas("financial_entries")).toHaveLength(1);
  });
  it("rede interrompida entre a gravação e o recibo mantém a reserva por 24 horas", async () => {
    const chave = randomUUID();
    const antes = Date.now();
    falha = "apos efeito";
    await expect(lancar(pedido(caixa, chave))).rejects.toThrow("resposta perdida");
    falha = "";
    expect(Date.parse(String(linhas(chaves)[0]!.expires_at)) - antes).toBeGreaterThanOrEqual(86_400_000);
    expect((await lancar(pedido(caixa, chave))).status).toBe(409);
    expect(linhas("financial_entries")).toHaveLength(1);
  });
  it.each(["id", "assinatura", "rotacao", "autor", "empresa", "recurso ausente"])(
    "recusa o replay sem prova de autoria ou acesso • %s", async (motivo) => {
      const chave = randomUUID();
      await lancar(pedido(caixa, chave));
      const recibo = linhas(chaves)[0]!.response_body as Linha;
      const registros = linhas("financial_entries");
      if (motivo === "id") {
        const outro = randomUUID();
        registros.push({ ...registros[0], id: outro });
        recibo.id = outro;
      }
      if (motivo === "assinatura") recibo.assinatura = "0".repeat(64);
      if (motivo === "rotacao") teste.env.INTERNAL_SECRET = "assinatura-ficticia-rotacionada";
      if (motivo === "autor") registros[0]!.created_by_user_id = randomUUID();
      if (motivo === "empresa") registros[0]!.organization_id = randomUUID();
      if (motivo === "recurso ausente") registros.splice(0);
      const quantidade = registros.length;
      const r = await lancar(pedido(caixa, chave));
      expect(r.status).toBe(409);
      expect((await r.json()).error.code).toBe("idempotency_in_progress");
      expect(registros).toHaveLength(quantidade);
      expect(teste.auditoria).toHaveBeenCalledTimes(1);
    },
  );
  it("corpo diferente com a mesma chave gera conflito", async () => {
    const chave = randomUUID();
    await lancar(pedido(caixa, chave));
    const r = await lancar(pedido({ ...caixa, amount_cents: 2000 }, chave));
    expect(r.status).toBe(409);
    expect((await r.json()).error.code).toBe("idempotency_conflict");
    expect(linhas("financial_entries")).toHaveLength(1);
  });
  it("uma reserva expirada é retomada com controle de concorrência", async () => {
    const chave = randomUUID();
    await lancar(pedido(caixa, chave));
    linhas(chaves)[0]!.expires_at = new Date(Date.now() - 1000).toISOString();
    const pedir = () => lancar(pedido(caixa, chave));
    const respostas = await Promise.all([pedir(), pedir()]);
    expect(respostas.map((r) => r.status)).toContain(200);
    expect(linhas(chaves)).toHaveLength(1);
    expect(linhas("financial_entries")).toHaveLength(2);
  });
  it("separa usuário, empresa, rota e comanda da intenção", async () => {
    const chave = randomUUID();
    expect((await abrir(pedido({}, chave))).status).toBe(200);
    const outra = String(linhas("sales")[1]!.id);
    for (const id of [comanda, outra]) {
      expect((await incluir(pedido(item, chave), ctx(id))).status).toBe(200);
    }
    expect((await lancar(pedido(caixa, chave))).status).toBe(200);
    teste.ator = randomUUID();
    expect((await lancar(pedido(caixa, chave))).status).toBe(200);
    teste.org = randomUUID();
    expect((await lancar(pedido(caixa, chave))).status).toBe(200);
    expect(linhas(chaves)).toHaveLength(6);
    expect(linhas("financial_entries")).toHaveLength(3);
    expect(linhas("sale_items")).toHaveLength(2);
  });
});

describe("falhas antes e depois da escrita", () => {
  it("sem moeda confirmada a abertura não consome o número nem reserva a chave", async () => {
    teste.moedaAusente = true;
    const chave = randomUUID();
    expect((await abrir(pedido({}, chave))).status).toBe(500);
    expect(teste.sequencia).not.toHaveBeenCalled();
    expect(linhas(chaves)).toHaveLength(0);
    teste.moedaAusente = false;
    expect((await abrir(pedido({}, chave))).status).toBe(200);
    expect(teste.sequencia).toHaveBeenCalledOnce();
  });
  it.each(["closed", "cancelled"])("item não é repetido em comanda %s", async (estado) => {
    const chave = randomUUID();
    const pedir = () => incluir(pedido(item, chave), ctx());
    expect((await pedir()).status).toBe(200);
    linhas("sales")[0]!.status = estado;
    expect((await pedir()).status).toBe(409);
    teste.negar = true;
    expect((await pedir()).status).toBe(403);
    expect(linhas("sale_items")).toHaveLength(1);
    expect(teste.auditoria).toHaveBeenCalledOnce();
  });
  it.each([
    ["caixa", lancar, caixa],
    ["comanda", abrir, {}],
    ["item", (req: NextRequest) => incluir(req, ctx()), item],
  ] as const)("%s não confirma sucesso sem linha devolvida", async (_, executar, entrada) => {
    const chave = randomUUID();
    falha = "sem dados";
    expect((await executar(pedido(entrada, chave))).status).toBe(409);
    falha = "";
    expect((await executar(pedido(entrada, chave))).status).toBe(409);
    expect(linhas(chaves)[0]!.status_code).toBeNull();
    expect(teste.auditoria).not.toHaveBeenCalled();
  });
});
