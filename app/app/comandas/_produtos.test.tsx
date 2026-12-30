import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { apiClient } from "@/lib/api/client";
import { HEADER_ORG_DA_ABA } from "@/lib/auth/org-da-aba";
import { contexto } from "@/tests/helpers/identidade-aba";

import { Comandas } from "./_client";

vi.mock("@/hooks/auth/AuthProvider", () => import("@/tests/helpers/identidade-aba"));
vi.mock("@/lib/api/client", () => ({
  apiClient: { get: vi.fn(), post: vi.fn(), patch: vi.fn(), delete: vi.fn() },
}));
vi.mock("@/components/feedback/ApiErrorToast", () => ({ showApiError: vi.fn() }));
vi.mock("@/hooks/i18n/useT", () => ({ useT: () => (s: string) => s }));

const url = "/api/v1/financeiro/comandas";
const id = "11111111-1111-4111-8111-111111111111";
const itemId = "22222222-1111-4111-8111-111111111111";
const produto = {
  id: "33333333-1111-4111-8111-111111111111", nome: "Material local", codigo: "MAT", ativo: true,
  origem: "manual", controla_estoque: true, quantidade: 2, preco_cents: 900, moeda: "BRL",
};
const corpo = {
  product_id: produto.id, description: produto.nome, product_controls_stock: true, quantity: 2, unit_price_cents: 900,
};
const mudar = (campo: string, value: string) => fireEvent.change(screen.getByTestId(campo), { target: { value } });
const botao = (campo: string) => screen.getByTestId<HTMLButtonElement>(campo);
const post = vi.mocked(apiClient.post);
const org = () => "11111111-1111-4111-8111-" + String(contexto.empresa).padStart(12, "0");
const header = () => ({ [HEADER_ORG_DA_ABA]: org() });

beforeEach(() => { vi.resetAllMocks(); });

async function abrir(status = "open", temProduto = false, gestor = true, moeda = "BRL") {
  const comanda = {
    id, number: 4, status, currency: moeda, contact_id: null, discount_cents: 0, total_cents: temProduto ? 1800 : 0,
    sale_items: temProduto ? [{ ...corpo, id: itemId, total_cents: 1800 }] : [],
  };
  vi.mocked(apiClient.get).mockImplementation(async (path: string) => {
    if (path === url) return { data: [comanda] };
    if (path === url + "/" + id) return { data: comanda };
    if (path.endsWith("/formas_de_pagamento")) return { data: [{ id: "pix", name: "Pix", account_id: "local" }] };
    if (path.startsWith("/api/v1/products?")) return { data: [
      { ...produto, moeda }, { ...produto, id: "externo", moeda, origem: "erp" },
      { ...produto, id: "inativo", moeda, ativo: false },
      { ...produto, id: "divergente", moeda: moeda === "BRL" ? "USD" : "BRL" },
    ] };
    return { data: [] };
  });
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } });
  render(
    <QueryClientProvider client={qc}>
      <Comandas podeLancar podeEstornar={gestor} moedaDaOrg="BRL" orgIdDaAba={org()} podeVenderProduto={gestor} />
    </QueryClientProvider>,
  );
  fireEvent.click(await screen.findByTestId("comanda-4"));
  await screen.findByTestId("total-da-comanda");
}

describe("Venda de produto no balcão", () => {
  it.each(["BRL", "USD"])("exige escolha explícita e quantidade disponível, preserva a empresa em %s", async moeda => {
    await abrir("open", false, true, moeda);
    fireEvent.click(botao("alternar-produto"));
    mudar("busca-item-produto", "MAT");
    fireEvent.keyDown(screen.getByTestId("busca-item-produto"), { key: "Enter" });
    const select = await screen.findByTestId<HTMLSelectElement>("item-produto");
    expect(apiClient.get).toHaveBeenCalledWith("/api/v1/products?pagina=1&busca=MAT", { headers: header() });
    expect(Array.from(select.options, o => o.value)).toEqual(["", produto.id]);
    expect(select.value).toBe("");
    const incluir = botao("incluir-produto");
    expect(incluir.disabled).toBe(true);
    mudar("item-produto", produto.id);
    for (const n of ["0", "1.5", "3"]) {
      mudar("item-produto-quantidade", n);
      expect(incluir.disabled).toBe(true);
    }
    expect(post).not.toHaveBeenCalled();
    mudar("item-produto-quantidade", "2");
    post.mockResolvedValueOnce({ data: { id: itemId, ...corpo } });
    await act(async () => { fireEvent.submit(incluir.form!); fireEvent.submit(incluir.form!); });
    expect(post).toHaveBeenCalledOnce();
    expect(post).toHaveBeenCalledWith(url + "/" + id + "/itens", corpo, expect.objectContaining({
      headers: header(), retryOn503: false, idempotencyKey: expect.any(String),
    }));
    await waitFor(() => expect(screen.queryByTestId("item-produto")).toBeNull());
  });

  it("o operador não vê o seletor e ainda pode incluir um serviço numa comanda livre", async () => {
    await abrir("open", false, false);
    expect(screen.queryByTestId("alternar-produto")).toBeNull();
    expect(screen.getByTestId("item-descricao")).toBeTruthy();
  });

  it("uma comanda com produto fica em consulta para o operador", async () => {
    await abrir("open", true, false);
    expect(screen.queryByTestId("finalizar-comanda")).toBeNull();
    expect(screen.queryByTestId("incluir-item")).toBeNull();
    expect(screen.getByText(/Entre como gestor/)).toBeTruthy();
  });

  it("o caixa não trata como baixa um recibo financeiro sem unidades", async () => {
    await abrir("open", true);
    mudar("forma-de-pagamento", "pix");
    post.mockResolvedValueOnce({ data: { sale_id: id, number: 4, entry_id: itemId, total_cents: 1800 } });
    fireEvent.click(botao("finalizar-comanda"));
    await screen.findByTestId("aviso-fechamento");
    expect(botao("finalizar-comanda").disabled).toBe(true);
    expect(post).toHaveBeenCalledOnce();
  });

  it.each([false, true])("a devolução física exige declaração explícita (%s)", async repor => {
    await abrir("finalized", true);
    const opcao = screen.getByTestId<HTMLInputElement>("repor-estoque");
    expect(opcao.checked).toBe(false);
    if (repor) fireEvent.click(opcao);
    const reason = "Teste local";
    mudar("motivo-do-estorno", reason);
    post.mockResolvedValueOnce({ data: { sale_id: id, estornada: true,
      ...(repor ? { stock_returned: true, stock_units_returned: 2 } : {}) } });
    const b = botao("estornar-comanda");
    await act(async () => { fireEvent.submit(b.form!); fireEvent.submit(b.form!); });
    expect(post).toHaveBeenCalledOnce();
    expect(post).toHaveBeenCalledWith(url + "/" + id + "/estornar",
      repor ? { reason, return_stock: true } : { reason }, { retryOn503: false, headers: header() });
    expect(screen.queryByTestId("aviso-estorno")).toBeNull();
  });

  it("exige conferência quando o recibo informa outra quantidade", async () => {
    await abrir("finalized", true);
    fireEvent.click(screen.getByTestId("repor-estoque"));
    mudar("motivo-do-estorno", "Teste local");
    post.mockResolvedValueOnce({ data: {
      sale_id: id, estornada: true, stock_returned: true, stock_units_returned: 1,
    } });
    fireEvent.click(botao("estornar-comanda"));
    await screen.findByTestId("aviso-estorno");
    expect(botao("estornar-comanda").disabled).toBe(true);
    expect(post).toHaveBeenCalledOnce();
  });
});
