import { describe, expect, it, vi } from "vitest";

import type { ChannelGroupParticipant } from "@/lib/channels";
import {
  criarDepsDeExtracaoDeGrupos,
  extrairContatosDosGrupos,
  extrairTelefoneDoParticipante,
  ORIGEM_GRUPO_WHATSAPP,
  tagParaGrupo,
  TETO_IMPORTACAO_POR_LOTE,
  type ContatoExistenteNoCrm,
  type DepsDeExtracaoDeGrupos,
} from "./extrair-contatos";

const ORG = "11111111-1111-4111-8111-111111111111";
const USER = "22222222-2222-4222-8222-222222222222";

function criarDeps(opts: {
  participantesPorGrupo: Record<string, ChannelGroupParticipant[]>;
  existentes?: ContatoExistenteNoCrm[];
  apagadosLgpd?: string[];
}) {
  const mapaExistentes = new Map<string, ContatoExistenteNoCrm>();
  for (const c of opts.existentes ?? []) {
    if (c.phoneNumber) mapaExistentes.set(c.phoneNumber, { ...c, tags: [...c.tags] });
  }
  const apagados = new Set(opts.apagadosLgpd ?? []);
  const criados: Array<{ id: string; telefone: string; chatId: string }> = [];
  const tagsAtualizadas: Array<{ contactId: string; tags: string[] }> = [];
  const origensMarcadas: string[] = [];
  const eventosEmitidos: string[] = [];
  const auditorias: unknown[] = [];

  const deps: DepsDeExtracaoDeGrupos = {
    listGroupParticipants: vi.fn(async (id) => opts.participantesPorGrupo[id] ?? []),
    buscarContatosPorTelefones: vi.fn(async (_org, variantes) => {
      const out = new Map<string, ContatoExistenteNoCrm>();
      for (const v of variantes) {
        const achado = mapaExistentes.get(v);
        if (achado) out.set(v, achado);
      }
      return out;
    }),
    titularApagadoAPedido: vi.fn(async (_org, tel) => apagados.has(tel)),
    gravarContato: vi.fn(async ({ candidato }) => {
      const { telefone, chatId, tags } = candidato;
      const existente = mapaExistentes.get(telefone);
      if (existente) {
        const uniao = [...new Set([...existente.tags, ...tags])];
        if (uniao.length === existente.tags.length) return "existente" as const;
        tagsAtualizadas.push({ contactId: existente.id, tags: uniao });
        return "etiquetado" as const;
      }
      const id = `ct-${criados.length + 1}`;
      criados.push({ id, telefone, chatId });
      origensMarcadas.push(id);
      tagsAtualizadas.push({ contactId: id, tags });
      eventosEmitidos.push(id);
      return "criado" as const;
    }),
    audit: vi.fn(async (entry) => {
      auditorias.push(entry);
    }),
  };

  return { deps, criados, tagsAtualizadas, origensMarcadas, eventosEmitidos, auditorias };
}

describe("extrairTelefoneDoParticipante e tagParaGrupo", () => {
  it("normaliza telefone BR do phoneNumber e ignora participante só @lid sem telefone", () => {
    expect(
      extrairTelefoneDoParticipante({
        id: "123456@lid",
        phoneNumber: "5511987654321@s.whatsapp.net",
        isAdmin: false,
      }),
    ).toEqual({ telefone: "+5511987654321", chatId: "5511987654321@c.us" });

    expect(
      extrairTelefoneDoParticipante({
        id: "999888777@lid",
        phoneNumber: null,
        isAdmin: false,
      }),
    ).toBeNull();
  });

  it("gera etiqueta normalizada do grupo ou respeita a personalizada", () => {
    expect(tagParaGrupo("Agentes N8N (Fluxos) #2")).toBe("grupo-agentes-n8n-fluxos-2");
    expect(tagParaGrupo("Qualquer", "  Campanha VIP  ")).toBe("campanha vip");
    expect(tagParaGrupo(null)).toBe("grupo-whatsapp");
  });
});

describe("extrairContatosDosGrupos", () => {
  it("importa novos contatos, etiqueta existentes sem duplicar, ignora próprio número, @lid sem telefone e LGPD", async () => {
    const h = criarDeps({
      participantesPorGrupo: {
        "1@g.us": [
          { id: "a@lid", phoneNumber: "5511989000650@s.whatsapp.net", isAdmin: true }, // próprio número
          { id: "b@lid", phoneNumber: null, isAdmin: false }, // @lid sem telefone
          { id: "c@lid", phoneNumber: "5511911112222@s.whatsapp.net", isAdmin: false }, // novo
          { id: "d@lid", phoneNumber: "5511922223333@s.whatsapp.net", isAdmin: false }, // já existe
          { id: "e@lid", phoneNumber: "5511933334444@s.whatsapp.net", isAdmin: false }, // apagado LGPD
        ],
        "2@g.us": [
          { id: "c2@lid", phoneNumber: "5511911112222@s.whatsapp.net", isAdmin: true }, // repetido no 2º grupo
        ],
      },
      existentes: [
        {
          id: "ct-existente",
          phoneNumber: "+5511922223333",
          name: "Maria Silva",
          displayName: "Maria",
          tags: ["vip"],
        },
      ],
      apagadosLgpd: ["+5511933334444"],
    });

    const res = await extrairContatosDosGrupos(h.deps, {
      organizationId: ORG,
      actorUserId: USER,
      requestId: "req-1",
      sessionPhone: "5511989000650",
      grupos: [
        { chatId: "1@g.us", subject: "Domingou" },
        { chatId: "2@g.us", subject: "VIPs" },
      ],
      modo: "importar",
    });

    expect(res.modo).toBe("importar");
    expect(res.resumo).toMatchObject({
      grupos_processados: 2,
      total_participantes: 6,
      com_telefone: 3,
      sem_telefone: 1,
      proprio_numero: 1,
      duplicados_no_lote: 1,
      importados: 1,
      ja_existentes: 1,
      atualizados_com_tag: 1,
      ignorados_lgpd: 1,
      erros: 0,
      truncado: false,
      proximo_offset: null,
    });
    expect(h.criados).toEqual([{ id: "ct-1", telefone: "+5511911112222", chatId: "5511911112222@c.us" }]);
    expect(h.origensMarcadas).toEqual(["ct-1"]);
    expect(h.eventosEmitidos).toEqual(["ct-1"]);
    // Novo contato ganha tags dos dois grupos; existente preserva "vip" e ganha "grupo-domingou"
    expect(h.tagsAtualizadas).toContainEqual({ contactId: "ct-1", tags: ["grupo-domingou", "grupo-vips"] });
    expect(h.tagsAtualizadas).toContainEqual({ contactId: "ct-existente", tags: ["vip", "grupo-domingou"] });
    expect(h.auditorias).toHaveLength(1);
    expect(h.auditorias[0]).toMatchObject({
      action: "contacts.imported",
      organizationId: ORG,
      metadata: expect.objectContaining({ origem: ORIGEM_GRUPO_WHATSAPP, importados: 1 }),
    });
  });

  it("gera CSV compatível com Excel (BOM UTF-8) enriquecendo nome de contato já existente no CRM", async () => {
    const h = criarDeps({
      participantesPorGrupo: {
        "1@g.us": [
          { id: "a@lid", phoneNumber: "5511911112222@s.whatsapp.net", isAdmin: true },
          { id: "b@lid", phoneNumber: "5511922223333@s.whatsapp.net", isAdmin: false },
        ],
      },
      existentes: [
        {
          id: "ct-1",
          phoneNumber: "+5511911112222",
          name: "João Souza",
          displayName: "João",
          tags: [],
        },
      ],
    });

    const res = await extrairContatosDosGrupos(h.deps, {
      organizationId: ORG,
      actorUserId: USER,
      requestId: "req-2",
      sessionPhone: null,
      grupos: [{ chatId: "1@g.us", subject: "Grupo Teste" }],
      modo: "csv",
    });

    expect(res.modo).toBe("csv");
    expect(res.filename).toMatch(/^contatos-grupo-teste-\d{4}-\d{2}-\d{2}\.csv$/);
    expect(res.csv?.startsWith("\uFEFFname,display_name,email,phone_number,cpf,birthdate,tags\n")).toBe(true);
    expect(res.csv).toContain("João Souza,João,,+5511911112222,,,grupo-grupo-teste;admin-grupo");
    expect(res.csv).toContain(",,,+5511922223333,,,grupo-grupo-teste");
    expect(h.criados).toHaveLength(0);
    expect(h.auditorias).toHaveLength(0);
  });

  it("pagina automaticamente acima do teto por lote devolvendo truncado e proximo_offset", async () => {
    const muitos: ChannelGroupParticipant[] = Array.from({ length: TETO_IMPORTACAO_POR_LOTE + 15 }, (_, i) => ({
      id: `p${i}@lid`,
      phoneNumber: `55119${String(10000000 + i)}@s.whatsapp.net`,
      isAdmin: false,
    }));
    const h = criarDeps({ participantesPorGrupo: { "1@g.us": muitos } });

    const lote1 = await extrairContatosDosGrupos(h.deps, {
      organizationId: ORG,
      actorUserId: USER,
      requestId: "req-3",
      sessionPhone: null,
      grupos: [{ chatId: "1@g.us", subject: "Grande" }],
      modo: "importar",
      offset: 0,
    });

    expect(lote1.resumo.importados).toBe(TETO_IMPORTACAO_POR_LOTE);
    expect(lote1.resumo.truncado).toBe(true);
    expect(lote1.resumo.proximo_offset).toBe(TETO_IMPORTACAO_POR_LOTE);

    const lote2 = await extrairContatosDosGrupos(h.deps, {
      organizationId: ORG,
      actorUserId: USER,
      requestId: "req-4",
      sessionPhone: null,
      grupos: [{ chatId: "1@g.us", subject: "Grande" }],
      modo: "importar",
      offset: lote1.resumo.proximo_offset!,
    });

    expect(lote2.resumo.importados).toBe(15);
    expect(lote2.resumo.truncado).toBe(false);
    expect(lote2.resumo.proximo_offset).toBeNull();
  });
});

describe("privacidade e gravação de grupos", () => {
  const participante = { id: "999888777@lid", phoneNumber: "5511911112222@c.us", isAdmin: false };
  const cadastro = {
    id: "ct-1", phoneNumber: "+5511911112222", name: "=1+1", displayName: "@teste", tags: ["vip"],
  };
  const entrada = {
    organizationId: ORG, actorUserId: USER, requestId: "req-seguro", sessionPhone: null,
    grupos: [{ chatId: "1@g.us", subject: "Revisão" }],
  };
  const cenario = () => criarDeps({
    participantesPorGrupo: { "1@g.us": [participante] }, existentes: [cadastro],
  });

  it("não interpreta o LID devolvido como telefone", () => {
    expect(extrairTelefoneDoParticipante({ ...participante, phoneNumber: participante.id })).toBeNull();
  });

  it.each(["importar", "csv"] as const)("filtra o titular revogado pelo LID antes da consulta em %s", async (modo) => {
    const h = cenario();
    h.deps.titularApagadoAPedido = vi.fn(async (_org: string, _tel: string, lid?: string | null) => lid === participante.id);
    const r = await extrairContatosDosGrupos(h.deps, { ...entrada, modo });
    expect(r.resumo).toMatchObject({ ignorados_lgpd: 1, ja_existentes: 0, atualizados_com_tag: 0 });
    expect(h.deps.buscarContatosPorTelefones).not.toHaveBeenCalled();
    expect(h.tagsAtualizadas).toEqual([]);
    expect(h.criados).toEqual([]);
    expect(r.csv ?? "").not.toContain(cadastro.phoneNumber);
    expect(r.csv ?? "").not.toContain(cadastro.name);
  });

  it.each(["importar", "csv"] as const)("bloqueia %s com RPC de apagamento indisponível ou sem resposta", async (modo) => {
    for (const resposta of [{ data: null, error: { message: "falha" } }, { data: null, error: null }]) {
      const h = cenario();
      const api = criarDepsDeExtracaoDeGrupos({ rpc: vi.fn(async () => resposta) } as never, h.deps.listGroupParticipants);
      h.deps.titularApagadoAPedido = api.titularApagadoAPedido;
      await expect(extrairContatosDosGrupos(h.deps, { ...entrada, modo })).rejects.toThrow();
      expect(h.deps.buscarContatosPorTelefones).not.toHaveBeenCalled();
      expect(h.tagsAtualizadas).toEqual([]);
      expect(h.eventosEmitidos).toEqual([]);
    }
  });

  it("um COMMIT sem recibo interrompe a importação sem contar sucesso nem sugerir outro lote", async () => {
    const h = cenario();
    h.deps.listGroupParticipants = vi.fn(async () => [participante, { ...participante, id: "novo@lid", phoneNumber: "5511922223333@c.us" }]);
    h.deps.gravarContato = vi.fn().mockRejectedValueOnce(new Error("resposta perdida"));
    const r = await extrairContatosDosGrupos(h.deps, { ...entrada, modo: "importar" });
    expect(r.resumo).toMatchObject({ erros: 1, importados: 0, ja_existentes: 0, proximo_offset: null, truncado: false });
    expect(h.deps.gravarContato).toHaveBeenCalledTimes(1);
    expect(h.auditorias).toHaveLength(1);
  });

  it("neutraliza fórmulas de nome, apelido e etiqueta e preserva o telefone internacional", async () => {
    const h = cenario();
    const r = await extrairContatosDosGrupos(h.deps, { ...entrada, modo: "csv", tagPersonalizada: "-1+1" });
    expect(r.csv).toContain("'=1+1,'@teste,,+5511911112222,,,'-1+1");
    expect(h.eventosEmitidos).toEqual([]);
  });
});
