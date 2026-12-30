import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { EdicaoDoProduto } from "@/app/app/products/_edicao";
import { HEADER_ORG_DA_ABA, definirOrgDaAba, orgDaAba } from "@/lib/auth/org-da-aba";
import type { Produto } from "@/lib/schemas/produtos";

const d = vi.hoisted(() => ({
  patch: vi.fn(), fechar: vi.fn(), atualizar: vi.fn(),
  sucesso: vi.fn(), erro: vi.fn(), erroApi: vi.fn(),
}));
vi.mock("@/lib/api/client", () => ({ apiClient: { patch: d.patch } }));
vi.mock("@/components/feedback/ApiErrorToast", () => ({ showApiError: d.erroApi }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: d.atualizar }) }));
vi.mock("sonner", () => ({ toast: { success: d.sucesso, error: d.erro } }));
vi.mock("@/hooks/i18n/useT", () => ({ useT: () => (texto: string) => texto }));

const empresa = "92420000-0000-4000-8000-000000000001";
const outra = "92420000-0000-4000-8000-000000000002";
const versao = "2026-12-28T10:00:00.123456+00:00";
const novaVersao = "2026-12-28T10:00:00.123457+00:00";
const original: Produto = {
  id: "92420000-0000-4000-8000-000000000003",
  codigo: "P1", nome: "Produto de teste", descricao: null, marca: null, categoria: null,
  preco_cents: 3745, custo_cents: null, moeda: "BRL", controla_estoque: true, quantidade: 5,
  origem: "manual", ativo: true, imagem_url: null, fotos: [], updated_at: versao,
};

let contextoAnterior: ReturnType<typeof orgDaAba>;
beforeEach(() => {
  vi.clearAllMocks();
  d.patch.mockReset().mockResolvedValue({ data: original });
  contextoAnterior = orgDaAba();
  definirOrgDaAba({ orgId: empresa, nome: null, idioma: null });
});
afterEach(() => {
  cleanup();
  definirOrgDaAba(contextoAnterior);
});

function editor(produto: Produto) {
  return <EdicaoDoProduto produto={produto} aoFechar={d.fechar} />;
}

function abrir() {
  const vista = render(editor(original));
  fireEvent.change(screen.getByTestId("edicao-nome"), { target: { value: "Novo nome" } });
  return vista;
}

function conferirBloqueio() {
  expect(screen.getByRole("alert")).toHaveTextContent(/reabra o produto/i);
  expect(screen.queryByTestId("salvar-edicao")).toBeNull();
  expect(screen.queryByTestId("edicao-nome")).toBeNull();
  expect(d.patch).not.toHaveBeenCalled();
  expect(d.sucesso).not.toHaveBeenCalled();
}

describe("Edição do produto após atualização do catálogo", () => {
  it("não restaura as cinco unidades antigas ao salvar apenas o nome depois de uma venda", () => {
    const { rerender } = abrir();
    expect(screen.getByTestId("edicao-quantidade")).toHaveValue("5");
    rerender(editor({ ...original, quantidade: 3, updated_at: novaVersao }));
    conferirBloqueio();
    rerender(editor(original));
    conferirBloqueio();
    fireEvent.click(screen.getByTestId("fechar-edicao"));
    expect(d.fechar).toHaveBeenCalledTimes(1);
  });

  it.each([
    { quantidade: 3 },
    { controla_estoque: false },
    { updated_at: novaVersao },
    { id: "92420000-0000-4000-8000-000000000004" },
    { origem: "planilha" },
    { origem: "nuvemshop" },
  ])("invalida a edição do saldo com mudança de %j", (mudanca) => {
    const { rerender } = abrir();
    fireEvent.change(screen.getByTestId("edicao-quantidade"), { target: { value: "7" } });
    rerender(editor({ ...original, ...mudanca }));
    conferirBloqueio();
  });

  it("oculta o rascunho ao trocar de empresa e não o reativa ao voltar", () => {
    const { rerender } = abrir();
    definirOrgDaAba({ orgId: outra, nome: null, idioma: null });
    rerender(editor({ ...original }));
    conferirBloqueio();
    definirOrgDaAba({ orgId: empresa, nome: null, idioma: null });
    rerender(editor(original));
    conferirBloqueio();
  });

  it("confere a empresa no clique mesmo sem nova renderização", () => {
    abrir();
    definirOrgDaAba({ orgId: outra, nome: null, idioma: null });
    fireEvent.click(screen.getByTestId("salvar-edicao"));
    conferirBloqueio();
  });

  it("recusa uma edição que perdeu a empresa de abertura", () => {
    abrir();
    definirOrgDaAba(null);
    fireEvent.click(screen.getByTestId("salvar-edicao"));
    conferirBloqueio();
  });

  it("usa a versão de abertura no diff, sem reverter campos não editados da prop mais nova", async () => {
    const { rerender } = abrir();
    rerender(editor({ ...original, preco_cents: 3800 }));
    fireEvent.click(screen.getByTestId("salvar-edicao"));
    await waitFor(() => expect(d.fechar).toHaveBeenCalledTimes(1));
    expect(d.patch).toHaveBeenCalledWith(
      `/api/v1/products/${original.id}`,
      { nome: "Novo nome" },
      { headers: { [HEADER_ORG_DA_ABA]: empresa } },
    );
    expect(d.sucesso).toHaveBeenCalledTimes(1);
  });

  it("envia a precondição original quando a pessoa realmente muda o saldo", async () => {
    const { rerender } = render(editor(original));
    fireEvent.change(screen.getByTestId("edicao-quantidade"), { target: { value: "0" } });
    rerender(editor({ ...original }));
    d.patch.mockResolvedValueOnce({ data: { ...original, quantidade: 0 } });
    fireEvent.click(screen.getByTestId("salvar-edicao"));
    await waitFor(() => expect(d.fechar).toHaveBeenCalledTimes(1));
    expect(d.patch).toHaveBeenCalledTimes(1);
    expect(d.patch).toHaveBeenCalledWith(
      `/api/v1/products/${original.id}`,
      { quantidade: 0, estoque_esperado: { quantidade: 5, controla_estoque: true, updated_at: versao } },
      { headers: { [HEADER_ORG_DA_ABA]: empresa } },
    );
  });

  it("não anuncia sucesso nem fecha outro editor se a empresa mudou durante o envio", async () => {
    let concluir!: () => void;
    const pendente = new Promise<void>((resolve) => { concluir = resolve; });
    d.patch.mockReturnValueOnce(pendente);
    abrir();
    fireEvent.click(screen.getByTestId("salvar-edicao"));
    expect(d.patch).toHaveBeenCalledTimes(1);
    definirOrgDaAba({ orgId: outra, nome: null, idioma: null });
    await act(async () => {
      concluir();
      await pendente;
    });
    expect(screen.getByRole("alert")).toHaveTextContent(/reabra o produto/i);
    expect(d.fechar).not.toHaveBeenCalled();
    expect(d.atualizar).not.toHaveBeenCalled();
    expect(d.sucesso).not.toHaveBeenCalled();
  });
});
