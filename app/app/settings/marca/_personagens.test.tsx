import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { AbaPersonagensDaMarca } from "./_personagens";

const api = vi.hoisted(() => ({ get: vi.fn(), post: vi.fn(), patch: vi.fn(), delete: vi.fn() }));
vi.mock("@/lib/api/client", () => ({ apiClient: api }));
vi.mock("@/hooks/i18n/useT", () => ({ useT: () => (s: string) => s }));
vi.mock("sonner", () => ({ toast: { success: vi.fn() } }));
vi.mock("@/components/feedback/ApiErrorToast", () => ({ showApiError: vi.fn() }));

const existente = {
  id: "p1", code: "ALEX", name: "Meu especialista", pillar: "Equipe", role_title: "Atendimento",
  agent_id: "a1", is_active: false, catchphrases: ["Oi"], forbidden_terms: ["risco"], tone_voice: "Calmo",
};
const lista = { data: { items: [existente], agents: [{ id: "a1", name: "Atendente 1" }] } };

function montar() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(<QueryClientProvider client={client}><AbaPersonagensDaMarca orgId="empresa-A" /></QueryClientProvider>);
  return client;
}

beforeEach(() => {
  vi.resetAllMocks();
  api.get.mockResolvedValue(lista);
  api.post.mockResolvedValue({ data: { items: [] } });
  api.patch.mockResolvedValue({ data: existente });
});
afterEach(cleanup);

describe("Personagens da empresa", () => {
  it("separa a prévia da gravação e só pede os códigos ausentes", async () => {
    const client = montar();
    await screen.findByText("Meu especialista");
    expect(client.getQueryData(["marca", "personagens", "empresa-A"])).toEqual(lista.data);
    fireEvent.click(screen.getByTestId("btn-seed-dec023"));
    const dialog = await screen.findByRole("alertdialog");
    expect(within(dialog).getByText("Manter cadastro atual")).toBeTruthy();
    fireEvent.click(within(dialog).getByText("Cancelar"));
    expect(api.post).not.toHaveBeenCalled();
    fireEvent.click(screen.getByTestId("btn-seed-dec023"));
    fireEvent.click(await screen.findByText("Adicionar novos (3)"));
    await waitFor(() => expect(api.post).toHaveBeenCalledWith("/api/v1/marca/personagens",
      { seed_dec023: true, codes: ["SIRLENE", "DOUTOR_VITAL", "RAFAEL"] }));
    await waitFor(() => expect(api.get).toHaveBeenCalledTimes(2));
  });

  it("edita por ID sem reativar o personagem nem enviar outro vínculo", async () => {
    montar();
    fireEvent.click(await screen.findByText("Editar"));
    const nome = screen.getByLabelText("Nome do personagem");
    expect((nome as HTMLInputElement).value).toBe(existente.name);
    fireEvent.change(nome, { target: { value: "Nome revisado" } });
    fireEvent.click(screen.getByText("Salvar personagem"));
    await waitFor(() => expect(api.patch).toHaveBeenCalledTimes(1));
    const [url, dados] = api.patch.mock.calls[0]!;
    expect(url).toBe("/api/v1/marca/personagens/p1");
    expect(dados.name).toBe("Nome revisado");
    expect(dados).not.toHaveProperty("is_active");
    expect(dados).not.toHaveProperty("agent_id");
    expect(api.post).not.toHaveBeenCalled();
  });

  it("impede novo cadastro com o mesmo código e exige confirmar a remoção", async () => {
    montar();
    await screen.findByText("Meu especialista");
    fireEvent.change(screen.getByLabelText("Código único"), { target: { value: " alex " } });
    expect((screen.getByText("Salvar personagem") as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(screen.getByText("Remover"));
    fireEvent.click(within(await screen.findByRole("alertdialog")).getByText("Cancelar"));
    expect(api.delete).not.toHaveBeenCalled();
  });

  it("altera somente o estado de pausa", async () => {
    montar();
    fireEvent.click(await screen.findByText("Ativar personagem"));
    await waitFor(() => expect(api.patch).toHaveBeenCalledWith("/api/v1/marca/personagens/p1", { is_active: true }));
  });

  it("bloqueia o exemplo se a consulta falha e permite tentar novamente", async () => {
    api.get.mockRejectedValueOnce(new Error("sem rede"));
    montar();
    await screen.findByRole("alert");
    expect((screen.getByTestId("btn-seed-dec023") as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(screen.getByText("Tentar novamente"));
    expect(await screen.findByText("Meu especialista")).toBeTruthy();
    expect(api.post).not.toHaveBeenCalled();
  });
});
