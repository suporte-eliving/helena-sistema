import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { contexto } from "@/tests/helpers/identidade-aba";

import { showApiError } from "@/components/feedback/ApiErrorToast";
import { apiClient } from "@/lib/api/client";
import { ApiError } from "@/lib/api/types";

import { Comandas } from "./_client";

vi.mock("@/hooks/auth/AuthProvider", () => import("@/tests/helpers/identidade-aba"));

vi.mock("@/lib/api/client", () => ({
  apiClient: { get: vi.fn(), post: vi.fn(), patch: vi.fn(), delete: vi.fn() },
}));
vi.mock("@/components/feedback/ApiErrorToast", () => ({ showApiError: vi.fn() }));
vi.mock("@/hooks/i18n/useT", () => ({ useT: () => (texto: string) => texto }));

const url = "/api/v1/financeiro/comandas";
const venda = "11111111-0000-4000-9000-000000000001";
const item = "22222222-0000-4000-9000-000000000002";
const servico = "33333333-0000-4000-9000-000000000003";
const abertura = { id: venda, number: 11, status: "open" };
const paraIncluir = { description: "Serviço local", unit_price_cents: 12550, quantity: 1, event_type_id: servico };

beforeEach(() => { vi.resetAllMocks(); });

function tela(moeda = "BRL", permite = true) {
  const comanda = {
    ...abertura, currency: moeda, sale_items: [], contact_id: null,
    discount_cents: 0, total_cents: 0, notes: null, finalized_at: null, reversed_at: null,
  };
  vi.mocked(apiClient.get).mockImplementation(async (caminho: string) => {
    if (caminho === url) return { data: [comanda] };
    if (caminho === url + "/" + venda) return { data: comanda };
    if (caminho === "/api/v1/agenda/tipos") {
      return { data: [{ id: servico, name: paraIncluir.description, default_price_cents: 12550 }] };
    }
    return { data: [] };
  });
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={qc}>
      <Comandas podeLancar={permite} podeEstornar={false} moedaDaOrg="BRL" />
    </QueryClientProvider>,
  );
}

const nova = () => screen.getByRole<HTMLButtonElement>("button", { name: "Nova comanda" });
const incluir = () => screen.getByTestId<HTMLButtonElement>("incluir-item");
const descricao = () => screen.getByTestId<HTMLInputElement>("item-descricao");
const preco = () => screen.getByTestId<HTMLInputElement>("item-valor");
const seletor = () => screen.getByTestId<HTMLSelectElement>("item-servico");

async function preparar(moeda = "BRL") {
  tela(moeda);
  fireEvent.click(await screen.findByTestId("comanda-11"));
  await screen.findByRole("option", { name: "Serviço local" });
  fireEvent.change(seletor(), { target: { value: servico } });
  fireEvent.change(preco(), { target: { value: moeda === "USD" ? "125.50" : "125,50" } });
  expect(descricao().value).toBe(paraIncluir.description);
}

describe("Comandas no PC", () => {
  it("mantém a leitura e a seleção até a empresa ficar disponível", async () => {
    contexto.empresa = 0;
    tela();
    const linha = await screen.findByTestId<HTMLButtonElement>("comanda-11");
    fireEvent.click(linha);
    await screen.findByTestId("total-da-comanda");
    expect(linha.disabled).toBe(false);
    expect(nova().disabled).toBe(true);
    expect(incluir().disabled).toBe(true);
    expect(apiClient.post).not.toHaveBeenCalled();
  });

  it("mantém a consulta para quem não pode lançar", async () => {
    tela("BRL", false);
    fireEvent.click(await screen.findByTestId("comanda-11"));
    await screen.findByTestId("total-da-comanda");
    expect(screen.queryByText("Nova comanda")).toBeNull();
    expect(screen.queryByTestId("incluir-item")).toBeNull();
    expect(apiClient.post).not.toHaveBeenCalled();
  });

  it("abre apenas uma comanda e mostra o detalhe do recibo", async () => {
    tela();
    vi.mocked(apiClient.post).mockResolvedValue({ data: abertura });
    await act(async () => {
      fireEvent.click(nova());
      fireEvent.click(nova());
    });
    expect(await screen.findByTestId("incluir-item")).toBeTruthy();
    expect(apiClient.post).toHaveBeenCalledTimes(1);
    expect(apiClient.post).toHaveBeenCalledWith(url, {}, expect.objectContaining({ retryOn503: false, idempotencyKey: expect.stringMatching(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i) }));
  });

  it.each(["503", "sem id"])("pede conferência antes de abrir novamente em %s", async (caso) => {
    const user = userEvent.setup();
    tela();
    if (caso === "503") vi.mocked(apiClient.post).mockRejectedValueOnce(new ApiError(503, "indisponivel", undefined, "local"));
    else vi.mocked(apiClient.post).mockResolvedValueOnce({ data: { status: "open" } });
    nova().focus();
    await user.keyboard("{Enter}");
    expect((await screen.findByRole("alert")).textContent).toContain("Confira a lista de comandas");
    expect(nova().disabled).toBe(true);
    expect(screen.queryByTestId("incluir-item")).toBeNull();
    await waitFor(() => expect(screen.getByRole<HTMLButtonElement>("button", { name: "Conferi a lista" }).disabled).toBe(false));
    expect(document.activeElement).toBe(screen.getByRole("alert"));
    await user.tab();
    expect(document.activeElement).toBe(screen.getByText("Conferi a lista"));
    await user.keyboard("{Enter}");
    expect(nova().disabled).toBe(false);
    expect(document.activeElement).toBe(nova());
    expect(apiClient.post).toHaveBeenCalledTimes(1);
  });

  it.each(["BRL", "USD"])("inclui somente uma vez na moeda da comanda em %s", async (moeda) => {
    await preparar(moeda);
    let concluir: ((value: unknown) => void) | undefined;
    vi.mocked(apiClient.post).mockImplementation(() => new Promise((resolve) => { concluir = resolve; }));
    await act(async () => {
      fireEvent.submit(incluir().form!);
      fireEvent.submit(incluir().form!);
    });
    await waitFor(() => expect(apiClient.post).toHaveBeenCalledTimes(1));
    expect(apiClient.post).toHaveBeenCalledWith(url + "/" + venda + "/itens",
      paraIncluir, expect.objectContaining({ retryOn503: false, idempotencyKey: expect.stringMatching(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i) }));
    expect(descricao().value).toBe(paraIncluir.description);
    expect(incluir().disabled).toBe(true);
    expect(nova().disabled).toBe(true);
    await act(async () => { concluir?.({ data: { ...paraIncluir, id: item } }); });
    await waitFor(() => expect(descricao().value).toBe(""));
    expect(preco().value).toBe("");
    expect(seletor().value).toBe("");
  });

  it.each(["422", "503", "sem id", "valor errado"])("mantém preço, serviço e descrição no caso %s", async (caso) => {
    const user = userEvent.setup();
    await preparar();
    const post = vi.mocked(apiClient.post);
    if (caso === "422" || caso === "503") post.mockRejectedValueOnce(new ApiError(Number(caso), "falha", undefined, "local"));
    else if (caso === "sem id") post.mockResolvedValueOnce({ data: paraIncluir });
    else post.mockResolvedValueOnce({ data: { ...paraIncluir, id: item, unit_price_cents: 50 } });
    incluir().focus();
    await user.keyboard("{Enter}");
    await waitFor(() => expect(showApiError).toHaveBeenCalledTimes(1));
    expect(descricao().value).toBe(paraIncluir.description);
    expect(preco().value).toBe("125,50");
    expect(seletor().value).toBe(servico);
    if (caso !== "422") {
      expect((await screen.findByRole("alert")).textContent).toContain("Confira os itens da comanda");
      expect(incluir().disabled).toBe(true);
      await waitFor(() => expect(screen.getByRole<HTMLButtonElement>("button", { name: "Conferi a lista" }).disabled).toBe(false));
      expect(document.activeElement).toBe(screen.getByRole("alert"));
      await user.tab();
      expect(document.activeElement).toBe(screen.getByText("Conferi a lista"));
      await user.keyboard("{Enter}");
      expect(document.activeElement).toBe(incluir());
    }
    expect(incluir().disabled).toBe(false);
    expect(post).toHaveBeenCalledTimes(1);
    post.mockResolvedValueOnce({ data: { ...paraIncluir, id: item } });
    incluir().focus();
    await user.keyboard("{Enter}");
    await waitFor(() => expect(descricao().value).toBe(""));
    expect(post).toHaveBeenCalledTimes(2);
  });
});
