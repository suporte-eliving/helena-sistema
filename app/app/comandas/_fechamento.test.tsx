import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { showApiError } from "@/components/feedback/ApiErrorToast";
import { apiClient } from "@/lib/api/client";
import { ApiError } from "@/lib/api/types";

import { Comandas } from "./_client";

vi.mock("@/hooks/auth/AuthProvider", () => import("@/tests/helpers/identidade-aba"));
vi.mock("@/lib/api/client", () => ({
  apiClient: { get: vi.fn(), post: vi.fn(), patch: vi.fn(), delete: vi.fn() },
}));
vi.mock("@/components/feedback/ApiErrorToast", () => ({ showApiError: vi.fn() }));
vi.mock("@/hooks/i18n/useT", () => ({ useT: () => (s: string) => s }));

const url = "/api/v1/financeiro/comandas";
const venda = "11111111-1111-4111-8111-111111111111";
const forma = { id: "pix", name: "Pix local", account_id: "conta" };
const semConta = { id: "boleto", name: "Boleto", account_id: null };
const catalogo = ["financeiro", "catalogo", "formas_de_pagamento"];
const consulta = ["comandas", "pendentes"];
const primeira = {
  appointment_id: "a", title: "Corte", starts_at: "2026-12-01T13:00:00Z",
  contact_id: null, service_name: "Corte", suggested_price_cents: 1500,
};
const segunda = { ...primeira, appointment_id: "b", title: "Penteado", service_name: "Penteado" };
const lote = () => screen.getByTestId<HTMLButtonElement>("faturar-lote");
const fechar = () => screen.getByTestId<HTMLButtonElement>("finalizar-comanda");
const cancelar = () => screen.getByTestId<HTMLButtonElement>("cancelar-comanda");
const marcar = (id: string) => fireEvent.click(screen.getByTestId("pendente-" + id));
const selecionar = (origem: "avulsa" | "lote", id = "pix") => fireEvent.change(
  screen.getByTestId(origem === "avulsa" ? "forma-de-pagamento" : "forma-do-lote"),
  { target: { value: id } },
);

function tela(valor = 1500, itens = true, estorno = false) {
  const comanda = {
    id: venda, number: 11, status: estorno ? "finalized" : "open", currency: "BRL", contact_id: null,
    total_cents: valor, discount_cents: 1500 - valor, notes: null,
    sale_items: itens ? [{ id: "i", description: "Serviço", quantity: 1, total_cents: 1500 }] : [],
  };
  const estado = { comanda, formas: [forma, semConta], pendentes: [primeira, segunda] };
  vi.mocked(apiClient.get).mockImplementation(async (path: string) => {
    if (path === url) return { data: [estado.comanda] };
    if (path === url + "/" + venda) return { data: estado.comanda };
    if (path === url + "/pendentes") return { data: estado.pendentes };
    if (path.endsWith("/formas_de_pagamento")) return { data: estado.formas };
    return { data: [] };
  });
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } });
  render(
    <QueryClientProvider client={qc}>
      <Comandas podeLancar podeEstornar={estorno} moedaDaOrg="BRL" />
    </QueryClientProvider>,
  );
  return { qc, estado };
}

async function abrir(valor = 1500, itens = true) {
  const dados = tela(valor, itens);
  fireEvent.click(await screen.findByTestId("comanda-11"));
  await screen.findByTestId("forma-de-pagamento");
  selecionar("avulsa");
  return dados;
}

async function prepararLote() {
  const dados = tela();
  await screen.findByTestId("forma-do-lote");
  marcar("a");
  marcar("b");
  selecionar("lote");
  return dados;
}

beforeEach(() => { vi.resetAllMocks(); });

describe("Proteções do fechamento", () => {
  it.each([[0, false], [0, true], [1500, false], [-1, true]] as const)(
    "não finaliza total %i com presença de item %s, mas deixa cancelar",
    async (valor, itens) => {
      await abrir(valor, itens);
      expect(fechar().disabled).toBe(true);
      expect(screen.getByTestId("aviso-comanda-sem-valor").textContent).toMatch(/item|total/);
      fireEvent.click(fechar());
      expect(apiClient.post).not.toHaveBeenCalled();
      expect(cancelar().disabled).toBe(false);
      await act(async () => { fireEvent.click(cancelar()); });
      expect(apiClient.patch).toHaveBeenCalledWith(url + "/" + venda, { cancel: true });
    },
  );

  it("exige forma com conta e ainda presente na lista", async () => {
    const { qc } = await abrir();
    selecionar("avulsa", "boleto");
    expect(fechar().disabled).toBe(true);
    expect(screen.getByTestId("aviso-forma-sem-conta")).toBeTruthy();
    selecionar("avulsa");
    expect(fechar().disabled).toBe(false);
    qc.setQueryData(catalogo, [semConta]);
    await waitFor(() => expect(fechar().disabled).toBe(true));
    expect(cancelar().disabled).toBe(false);
    expect(apiClient.post).not.toHaveBeenCalled();
  });

  it("finaliza uma vez com a forma conta vinculada e o ID da venda selecionada", async () => {
    await abrir();
    vi.mocked(apiClient.post).mockResolvedValue({ data: { sale_id: venda, ja_finalizada: false, number: 11, entry_id: venda, total_cents: 1500 } });
    await act(async () => { fireEvent.click(fechar()); fireEvent.click(fechar()); });
    expect(apiClient.post).toHaveBeenCalledTimes(1);
    expect(apiClient.post).toHaveBeenCalledWith(url + "/" + venda + "/finalizar",
      { payment_method_id: "pix", loyalty_points: 0 }, expect.objectContaining({ retryOn503: false }));
  });

  it.each([
    { sale_id: venda },
    { sale_id: venda, number: 11, total_cents: 1500 },
    { sale_id: venda, number: 99, total_cents: 1500, entry_id: venda },
    { sale_id: venda, number: 11, total_cents: 1501, entry_id: venda },
    { sale_id: venda, number: 11, total_cents: 1500, entry_id: venda, currency: "USD" },
  ])("exige um comprovante completo e coerente com a venda %#", async (data) => {
    await abrir();
    vi.mocked(apiClient.post).mockResolvedValue({ data });
    fireEvent.click(fechar());
    expect(await screen.findByTestId("aviso-fechamento")).toBeTruthy();
    expect(fechar().disabled).toBe(true);
    expect(apiClient.post).toHaveBeenCalledTimes(1);
  });

  it("aceita recibo de uma venda já fechada sem exigir outro lançamento", async () => {
    const { estado } = await abrir();
    estado.comanda = { ...estado.comanda, status: "finalized" };
    vi.mocked(apiClient.post).mockResolvedValue({ data: { sale_id: venda, ja_finalizada: true } });
    fireEvent.click(fechar());
    await waitFor(() => expect(screen.queryByTestId("finalizar-comanda")).toBeNull());
    expect(showApiError).not.toHaveBeenCalled();
    expect(apiClient.post).toHaveBeenCalledTimes(1);
  });

  it.each(["recibo", "outra venda", "rede", "403", "confirmado", "já estornado"])(
    "estorno %s protege motivo, destino e repetição", async (caso) => {
      tela(1500, true, true);
      fireEvent.click(await screen.findByTestId("comanda-11"));
      const input = await screen.findByTestId<HTMLInputElement>("motivo-do-estorno");
      const botao = screen.getByTestId<HTMLButtonElement>("estornar-comanda");
      const post = vi.mocked(apiClient.post);
      if (caso === "403") post.mockRejectedValueOnce(new ApiError(403, "forbidden", undefined, "local"));
      else if (caso === "rede") post.mockRejectedValueOnce(new Error("sem rede"));
      else post.mockResolvedValueOnce({ data: {
        sale_id: caso === "outra venda" ? "outra" : venda,
        estornada: caso !== "recibo" && caso !== "já estornado",
        ja_estornada: caso === "já estornado",
      } });
      fireEvent.change(input, { target: { value: "Ajuste local" } });
      await act(async () => { fireEvent.submit(botao.form!); fireEvent.submit(botao.form!); });
      expect(post).toHaveBeenCalledTimes(1);
      expect(post).toHaveBeenCalledWith(url + "/" + venda + "/estornar",
        { reason: "Ajuste local" }, expect.objectContaining({ retryOn503: false }));
      if (caso === "confirmado" || caso === "já estornado") {
        await waitFor(() => expect(input.value).toBe(""));
        expect(screen.queryByTestId("aviso-estorno")).toBeNull();
      } else {
        expect(input.value).toBe("Ajuste local");
        if (caso === "403") {
          expect(showApiError).toHaveBeenCalledTimes(1);
          expect(botao.disabled).toBe(false);
        } else {
          expect(await screen.findByTestId("aviso-estorno")).toBeTruthy();
          expect(botao.disabled).toBe(true);
          fireEvent.submit(botao.form!);
          expect(post).toHaveBeenCalledTimes(1);
        }
      }
    },
  );

  it("reconsulta a mesma comanda após conflito na remoção", async () => {
    const { estado } = await abrir();
    estado.comanda = { ...estado.comanda, status: "finalized" };
    vi.mocked(apiClient.delete).mockRejectedValueOnce(new ApiError(409, "conflict", undefined, "local"));
    fireEvent.click(screen.getByRole("button", { name: "Remover item" }));
    await waitFor(() => expect(screen.queryByTestId("finalizar-comanda")).toBeNull());
    expect(screen.getByTestId("comanda-11").getAttribute("aria-pressed")).toBe("true");
  });

  it("apresenta serviço e data em campos de leitura distintos", async () => {
    await prepararLote();
    const linha = screen.getByTestId("pendente-a").closest("li");
    const data = linha?.querySelector("time");
    expect(data?.getAttribute("datetime")).toBe(primeira.starts_at);
    expect(data?.textContent).toBe(new Date(primeira.starts_at).toLocaleDateString());
  });

  it("orienta a correção da forma de pagamento em uma recusa definitiva", async () => {
    await abrir();
    const erro = new ApiError(422, "validation_failed", undefined, "local");
    vi.mocked(apiClient.post).mockRejectedValueOnce(erro);
    fireEvent.click(fechar());
    await waitFor(() => expect(showApiError).toHaveBeenCalledWith(erro));
    expect(screen.queryByTestId("aviso-fechamento")).toBeNull();
  });

  it.each([
    ["ja_aberta", "Comanda já aberta, sem cobrança confirmada"],
    ["appointment_human_confirmation_required", "Confirme o atendimento na agenda com sua conta antes de finalizar a comanda."],
    ["appointment_not_started", "O horário do atendimento ainda não chegou. Confira a agenda antes de finalizar a comanda."],
    ["erro_ao_abrir", "Não foi possível abrir a comanda"],
    ["erro_no_item", "Não foi possível incluir o item"],
    ["erro_ao_finalizar", "Não foi possível finalizar a comanda"],
    ["forma_invalida", "Forma de pagamento inválida"],
    ["ja_faturado", "Já faturado"],
  ])("distingue o retorno %s no lote", async (codigo, motivo) => {
    await prepararLote();
    vi.mocked(apiClient.post).mockResolvedValue({ data: {
      faturados: 1, numeros: [43], pulados: { [codigo]: 1 },
    } });
    fireEvent.click(lote());
    const resumo = await screen.findByTestId("resumo-faturamento-lote");
    expect(resumo.textContent).toContain(motivo);
    if (codigo.startsWith("appointment_")) {
      expect(resumo.textContent).toContain("1 atendimento. " + motivo);
      expect(resumo.textContent).not.toContain(".:");
    }
    expect(resumo.textContent).toContain("Números das comandas");
    expect(resumo.textContent).toContain("43");
    expect(apiClient.post).toHaveBeenCalledTimes(1);
  });

  it.each([
    ["appointment_human_confirmation_required", "Confirme os atendimentos na agenda com sua conta antes de finalizar as comandas."],
    ["appointment_not_started", "O horário dos atendimentos ainda não chegou. Confira a agenda antes de finalizar as comandas."],
  ])("concorda a orientação de agenda no plural em %s", async (codigo, motivo) => {
    await prepararLote();
    vi.mocked(apiClient.post).mockResolvedValue({ data: { faturados: 0, numeros: [], pulados: { [codigo]: 2 } } });
    fireEvent.click(lote());
    const resumo = await screen.findByTestId("resumo-faturamento-lote");
    expect(resumo.textContent).toContain("2 atendimentos. " + motivo);
    expect(resumo.textContent).not.toContain(".:");
    expect(apiClient.post).toHaveBeenCalledTimes(1);
  });

  it("não aceita recibo de outra comanda e exige conferir", async () => {
    await abrir();
    vi.mocked(apiClient.post).mockResolvedValue({ data: { sale_id: "outra" } });
    fireEvent.click(fechar());
    expect(await screen.findByTestId("aviso-fechamento")).toBeTruthy();
    expect(showApiError).not.toHaveBeenCalled();
    expect(fechar().disabled).toBe(true);
    expect(apiClient.post).toHaveBeenCalledTimes(1);
  });

  it("não cobra serviços gratuitos nem seleção ou forma desatualizadas", async () => {
    const { qc } = await prepararLote();
    selecionar("lote", "boleto");
    expect(lote().disabled).toBe(true);
    selecionar("lote");
    expect(lote().disabled).toBe(false);
    qc.setQueryData(catalogo, [semConta]);
    await waitFor(() => expect(lote().disabled).toBe(true));
    qc.setQueryData(catalogo, [forma]);
    await waitFor(() => expect(lote().disabled).toBe(false));
    qc.setQueryData(consulta, [{ ...primeira, suggested_price_cents: 1700 }, segunda]);
    await waitFor(() => expect(lote().disabled).toBe(true));
    qc.setQueryData(consulta, [primeira]);
    await waitFor(() => expect(screen.queryByTestId("pendente-b")).toBeNull());
    expect(lote().disabled).toBe(true);
    qc.setQueryData(consulta, [{ ...primeira, suggested_price_cents: 0 }, segunda]);
    await waitFor(() => expect(screen.getByTestId<HTMLInputElement>("pendente-a").disabled).toBe(true));
    fireEvent.click(lote());
    expect(apiClient.post).not.toHaveBeenCalled();
  });

  it.each([
    { faturados: 1, pulados: { indisponivel: 1 }, numeros: [43] },
    { faturados: 2, pulados: {}, numeros: [43, 44] },
  ])("resume o lote de $faturados mesmo quando a lista esvaziar", async (recibo) => {
    const { estado } = await prepararLote();
    estado.pendentes = [];
    vi.mocked(apiClient.post).mockResolvedValue({ data: recibo });
    await act(async () => { fireEvent.click(lote()); fireEvent.click(lote()); });
    expect(apiClient.post).toHaveBeenCalledTimes(1);
    expect(apiClient.post).toHaveBeenCalledWith(url + "/faturar-lote",
      { payment_method_id: forma.id, appointment_ids: ["a", "b"] }, expect.objectContaining({ retryOn503: false }));
    await waitFor(() => expect(screen.queryByTestId("pendente-a")).toBeNull());
    const resumo = screen.getByTestId("resumo-faturamento-lote").textContent;
    expect(resumo).toContain(String(recibo.faturados));
    expect(resumo).toContain(recibo.numeros.join(", "));
    if (recibo.faturados === 1) expect(resumo).toContain("indisponível");
  });

  it.each([
    null,
    { faturados: 1, pulados: {}, numeros: [10] },
    { faturados: 2, pulados: {}, numeros: [10, 10] },
    { faturados: 2, pulados: {}, numeros: [] },
    { faturados: 1, pulados: { sem_confirmacao: 1 }, numeros: [10] },
  ])("bloqueia repetição diante de recibo incompleto ou incerto %#", async (recibo) => {
    await prepararLote();
    vi.mocked(apiClient.post).mockResolvedValue({ data: recibo });
    fireEvent.click(lote());
    const aviso = await screen.findByTestId("aviso-faturamento-lote");
    expect(aviso.getAttribute("role")).toBe("alert");
    expect(showApiError).not.toHaveBeenCalled();
    expect(lote().disabled).toBe(true);
    fireEvent.click(lote());
    expect(apiClient.post).toHaveBeenCalledTimes(1);
  });
});
