import { beforeEach, describe, expect, it, vi } from "vitest";

import { copiaDoTitular, partesDoArquivoDoTitular } from "@/lib/lgpd/copia-do-titular";
import { collectExportData, type ExportPayload } from "@/lib/lgpd/export-collector";

const admin = vi.hoisted(() => vi.fn());
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: admin }));
vi.mock("@/lib/logger", () => ({ logger: { warn: vi.fn(), info: vi.fn(), error: vi.fn() } }));

const datas = { created_at: "2026-02-03T10:20:30.000Z", updated_at: "2026-02-03T10:20:30+00:00" };
const esperado = {
  erp_suppliers: [{ is_active: true, ...datas }],
  erp_contracts: [{
    contract_type: "cliente", start_date: "2026-01-01", end_date: null, auto_renew: true,
    billing_cycle: "anual", status: "ativo", ...datas,
  }],
  erp_deliveries: [{ status: "entregue", priority: "normal", due_date: null, delivered_at: datas.created_at, ...datas }],
};
const privado = {
  legal_name: "privado", email: "privado", phone: "privado", tax_id: "privado", pix_key: "privado",
  bank_info: { valor: "privado" }, notes: "privado", title: "privado", counterparty_name: "privado",
  document_url: "privado", responsible_name: "privado", tracking_code: "privado", amount_cents: 123456,
  supplier_id: "privado", lead_id: "privado", campo_novo: { terceiro: "privado" },
};
const tabelas = Object.keys(esperado) as (keyof typeof esperado)[];
const filtros = new Map<string, Record<string, string>>();
const campos = new Map<string, string[]>();
const ramo = { empresa: "empresa-a", pessoa: "pessoa-a" };
let cenario = "";

function consultar(tabela: string) {
  const eq: Record<string, string> = {};
  const executar = async () => {
    if (tabela === "modulos_instalados") {
      if (cenario === "catálogo indisponível") return { data: [], error: { code: "42501" }, count: null };
      const data = cenario === "ausente" ? [] : [{ modulo: "erp_operacoes", estado: "suspenso" }];
      return { data, error: null, count: data.length };
    }
    if (!Object.hasOwn(esperado, tabela)) return { data: [], error: null, count: 0 };
    filtros.set(tabela, eq);
    if (cenario === "ausente" || cenario === "tabela ausente" || cenario === "catálogo indisponível") {
      return { data: [], error: { code: tabela === "erp_contracts" ? "PGRST205" : "42P01" }, count: null };
    }
    if (cenario === "indisponível") throw new Error("erro simulado na consulta");
    if (cenario === "sem acesso") return { data: [], error: { code: "42501" }, count: null };
    const linha = { ...esperado[tabela as keyof typeof esperado][0]!, ...privado };
    const primeira = { ...linha, organization_id: ramo.empresa, contact_id: ramo.pessoa };
    const linhas = [
      primeira, { ...primeira, organization_id: "empresa-b", created_at: "2026-10-30T00:00:00Z" },
      { ...primeira, contact_id: "pessoa-b", created_at: "2026-11-30T00:00:00Z" },
    ];
    const data = cenario === "resposta indevida" ? linhas : linhas.filter((l) =>
      l.organization_id === eq.organization_id && l.contact_id === eq.contact_id,
    );
    if (cenario === "dado inválido") data[0]!.created_at = "texto não permitido";
    return { data, error: null, count: cenario === "cortada" ? 900 : cenario === "sem contagem" ? null : data.length };
  };
  const consulta: unknown = new Proxy({}, {
    get(_, prop) {
      if (prop === "then") return (ok: (v: unknown) => unknown, erro: (e: unknown) => unknown) => executar().then(ok, erro);
      if (prop === "maybeSingle" || prop === "single") {
        return async () => {
          const r = await executar();
          return { ...r, data: r.data[0] ?? null };
        };
      }
      if (prop === "select") return (s: string) => { campos.set(tabela, s?.split(/,\s*/)); return consulta; };
      if (prop === "eq") return (k: string, v: string) => { eq[k] = v; return consulta; };
      return () => consulta;
    },
  });
  return consulta;
}
beforeEach(() => {
  filtros.clear();
  campos.clear();
  cenario = "";
  admin.mockReturnValue({ from: consultar, rpc: async () => ({ data: null, error: null }) });
});
const coletar = (contactId: string | null = ramo.pessoa) => collectExportData({
  requestId: "pedido", organizationId: ramo.empresa, contactId, externalCustomerId: null, pais: "BR",
});

describe("resumos do ERP no arquivo de acesso do titular", () => {
  it("busca só o contato da empresa e retira os identificadores e quaisquer campos adicionais", async () => {
    const dados = await coletar();
    for (const tabela of tabelas) {
      expect(filtros.get(tabela)).toEqual({ organization_id: ramo.empresa, contact_id: ramo.pessoa });
      expect(campos.get(tabela)?.sort()).toEqual(["organization_id", "contact_id", ...Object.keys(esperado[tabela][0]!)].sort());
      expect(dados[tabela]).toEqual(esperado[tabela]);
    }
    expect(dados.secoes_no_limite).toEqual([]);
  });
  it.each(["BR", "PT"])("%s aplica a lista positiva de novo na saída em memória e no arquivo em partes", (pais) => {
    const bruto = Object.fromEntries(tabelas.map((t) => [t, [{ ...esperado[t][0], ...privado }, "privado"]]));
    const dados = { ...bruto, erp_fora_do_escopo: [privado] } as unknown as ExportPayload;
    expect(copiaDoTitular(dados, pais)).toEqual(esperado);
    expect(JSON.parse(Array.from(partesDoArquivoDoTitular(dados, pais)).join(""))).toEqual(esperado);
  });
  it("não busca dados sem vínculo nem acrescenta seções vazias ao formato antigo", async () => {
    const dados = await coletar(null);
    expect(filtros.size).toBe(0);
    for (const tabela of tabelas) expect(dados).not.toHaveProperty(tabela);
  });
  it("não confunde ausência confirmada de módulo com interrupção de leitura", async () => {
    cenario = "ausente";
    const dados = await coletar();
    expect(dados.secoes_no_limite).toEqual([]);
    for (const tabela of tabelas) expect(dados).not.toHaveProperty(tabela);
  });
  it.each(["tabela ausente", "catálogo indisponível", "indisponível", "sem acesso", "dado inválido", "cortada", "sem contagem", "resposta indevida"])(
    "registra a seção incompleta quando há %s", async (modo) => {
      cenario = modo;
      const dados = await coletar();
      expect(dados.secoes_no_limite).toEqual(tabelas);
      for (const tabela of tabelas) {
        if (["cortada", "sem contagem", "resposta indevida"].includes(modo)) {
          expect(dados[tabela]).toEqual(esperado[tabela]);
        } else {
          expect(dados).not.toHaveProperty(tabela);
        }
      }
    },
  );
});
