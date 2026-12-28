import { describe, expect, it, vi } from "vitest";

import { chaveNaAba, IntencoesDaAba } from "./intencao-de-criacao";

const chave = chaveNaAba("operador", "empresa", "video", "conversa privada");
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
function armazenamento(): Storage {
  const mapa = new Map<string, string>();
  return {
    get length() { return mapa.size; },
    clear() { mapa.clear(); },
    key: (i) => [...mapa.keys()][i] ?? null,
    removeItem: (id) => { mapa.delete(id); },
    setItem: (id, valor) => { mapa.set(id, valor); },
    getItem: (id) => mapa.get(id) ?? null,
  };
}

describe("reserva antes da criação na aba", () => {
  it("separa usuário, empresa, ação e destino sem texto do negócio na chave", () => {
    const chaves = [
      chave,
      chaveNaAba("outro", "empresa", "video", "conversa privada"),
      chaveNaAba("operador", "outra", "video", "conversa privada"),
      chaveNaAba("operador", "empresa", "item", "conversa privada"),
      chaveNaAba("operador", "empresa", "video", "outra conversa"),
    ];
    expect(new Set(chaves).size).toBe(5);
    for (const k of chaves) expect(k).toMatch(/^helena:intencao:1:[0-9a-f]+$/);
  });

  it.each(["em_curso", "incerta"] as const)("exige conferência após F5 em %s e reaproveita a chave", (estado) => {
    const local = armazenamento();
    const antes = new IntencoesDaAba(() => local);
    const envio = antes.iniciar(chave, null)!;
    expect(envio.id).toMatch(uuid);
    expect(JSON.parse(local.getItem(chave)!)).toEqual({
      id: envio.id, criada: expect.any(Number), estado: "em_curso",
    });
    expect(antes.iniciar(chave, null)).toBeNull();
    expect(antes.iniciar(chave, antes.ler(chave))).toBeNull();
    if (estado === "incerta") envio.concluir(estado);
    const depois = new IntencoesDaAba(() => local);
    expect(depois.iniciar(chave, null)).toBeNull();
    const registro = depois.ler(chave);
    expect(registro?.estado).toBe("incerta");
    const retomada = depois.iniciar(chave, registro)!;
    expect(retomada.id).toBe(envio.id);
    expect(depois.iniciar(chave, registro)).toBeNull();
    retomada.concluir("liberar");
    expect(local.length).toBe(0);
    const proxima = depois.iniciar(chave, null)!;
    expect(proxima.id).not.toBe(envio.id);
    retomada.concluir("incerta");
    expect(depois.ler(chave)?.id).toBe(proxima.id);
  });

  it.each(["conflito", "fila", "vencida"] as const)("só uma operação explicitamente nova após %s", (estado) => {
    const local = armazenamento();
    const aba = new IntencoesDaAba(() => local);
    const pedido = aba.iniciar(chave, null)!;
    pedido.concluir(estado === "vencida" ? "incerta" : estado);
    if (estado === "vencida") {
      const r = aba.ler(chave)!;
      local.setItem(chave, JSON.stringify({ ...r, criada: Date.now() - 86_400_000 }));
    }
    const outra = new IntencoesDaAba(() => local);
    expect(outra.iniciar(chave, null)).toBeNull();
    expect(outra.iniciar(chave, outra.ler(chave))).toBeNull();
    outra.descartar(chave, outra.ler(chave)!);
    const novo = outra.iniciar(chave, null)!;
    expect(novo.id).toMatch(uuid);
    expect(novo.id).not.toBe(pedido.id);
  });

  it("só uma recusa inicial dispensa conferência, e a confirmação posterior libera uma nova chave", () => {
    const local = armazenamento();
    const aba = new IntencoesDaAba(() => local);
    const primeiro = aba.iniciar(chave, null)!;
    primeiro.concluir("recusa");
    expect(aba.ler(chave)).toBeNull();
    const segundo = aba.iniciar(chave, null)!;
    expect(segundo.id).not.toBe(primeiro.id);
    segundo.concluir("incerta");
    const repeticao = aba.iniciar(chave, aba.ler(chave))!;
    repeticao.concluir("recusa");
    expect(aba.ler(chave)).toMatchObject({ estado: "incerta", id: segundo.id });
    expect(aba.iniciar(chave, null)).toBeNull();
    const recarregada = new IntencoesDaAba(() => local);
    const retomada = recarregada.iniciar(chave, recarregada.ler(chave))!;
    expect(retomada.id).toBe(segundo.id);
    retomada.concluir("liberar");
    expect(recarregada.iniciar(chave, null)?.id).not.toBe(segundo.id);
  });

  it("não repete automaticamente se o registro estiver corrompido", () => {
    const local = armazenamento();
    local.setItem(chave, "{");
    const aba = new IntencoesDaAba(() => local);
    expect(aba.ler(chave)?.estado).toBe("conflito");
    expect(aba.iniciar(chave, null)).toBeNull();
  });

  it.each(["acesso", "escrita"])("mantém a trava em memória sem %s ao armazenamento", (falha) => {
    const local = armazenamento();
    const negar = () => { throw new Error("Storage indisponível"); };
    if (falha === "escrita") local.setItem = negar;
    const aba = new IntencoesDaAba(falha === "acesso" ? negar : () => local);
    const envio = aba.iniciar(chave, null)!;
    expect(aba.semArmazenamento(chave)).toBe(true);
    expect(envio.id).toMatch(uuid);
    envio.concluir("incerta");
    expect(aba.iniciar(chave, null)).toBeNull();
    expect(aba.iniciar(chave, aba.ler(chave))?.id).toBe(envio.id);
  });

  it("se a limpeza falhar, uma nova operação recebe outra chave", () => {
    const local = armazenamento();
    const negar = vi.fn(() => { throw new Error("Negado"); });
    local.removeItem = negar;
    const aba = new IntencoesDaAba(() => local);
    const envio = aba.iniciar(chave, null)!;
    envio.concluir("liberar");
    expect(negar).toHaveBeenCalledTimes(1);
    expect(new IntencoesDaAba(() => local).ler(chave)).toBeNull();
    const novo = aba.iniciar(chave, null)!;
    expect(novo.id).not.toBe(envio.id);
    local.setItem = negar;
    novo.concluir("liberar");
    expect(aba.semArmazenamento(chave)).toBe(true);
    expect(aba.iniciar(chave, null)?.id).not.toBe(novo.id);
  });
});
