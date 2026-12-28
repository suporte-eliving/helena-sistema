import { act, fireEvent, render, screen } from "@testing-library/react";
import { toast } from "sonner";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { showApiError } from "@/components/feedback/ApiErrorToast";
import { apiClient } from "@/lib/api/client";
import { ApiError } from "@/lib/api/types";
import { traduzir } from "@/lib/i18n/dicionario";
import { IdiomaProvider } from "@/lib/i18n/IdiomaProvider";

import { NewProposalClient } from "./_client";

vi.mock("@/hooks/auth/AuthProvider", () => import("@/tests/helpers/identidade-aba"));
vi.mock("@/lib/api/client", () => ({ apiClient: { post: vi.fn() } }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn() }) }));
vi.mock("sonner", () => ({ toast: { error: vi.fn(), warning: vi.fn(), info: vi.fn() } }));

const lead = { id: "venda", title: "Ensaio", contact_id: "contato", contact: null };
async function enviar(erro: unknown, idioma = "es") {
  vi.mocked(apiClient.post).mockRejectedValueOnce(erro);
  render(
    <IdiomaProvider locale={idioma}>
      <NewProposalClient
        inicial={{ leads: [lead], proximo: null }}
        preselectedLeadId={lead.id}
        solicitado
        carregarLoteAction={async () => null}
      />
    </IdiomaProvider>,
  );
  fireEvent.change(document.getElementById("titulo-input")!, { target: { value: "Título local" } });
  const enviar = screen.getByRole<HTMLButtonElement>("button", { name: /Criar e abrir|Crear y abrir/ });
  await act(async () => { fireEvent.click(enviar); });
  expect(apiClient.post).toHaveBeenCalledTimes(1);
  return enviar;
}

beforeEach(() => { vi.clearAllMocks(); });

describe("Mensagens de confirmação de uma criação", () => {
  it.each([
    ["pt-BR", "Os dados não correspondem à tentativa anterior. Confira o resultado antes de iniciar outra operação."],
    ["es", "Los datos no coinciden con el intento anterior. Revisa el resultado antes de iniciar otra operación."],
  ])("informa conflito em %s sem afirmar que já foi processado", async (idioma, mensagem) => {
    const acao = await enviar(new ApiError(409, "idempotency_conflict", undefined, "req-1"), idioma);
    expect(acao.disabled).toBe(true);
    expect(toast.warning).toHaveBeenCalledWith(mensagem, { description: "ID: req-1" });
    expect(toast.error).not.toHaveBeenCalled();
  });

  it.each([
    new ApiError(503, "internal_error", undefined, "req-2"),
    new ApiError(409, "idempotency_in_progress", undefined, "req-2"),
    new ApiError(409, "unknown_error", undefined, "req-2"),
    new ApiError(409, " ", undefined, "req-2"),
    Object.assign(new Error("sem rede"), { requestId: "req-2" }),
  ])("preserva o ID de suporte sem sugerir reenvio diante de dúvida %#", async (erro) => {
    const acao = await enviar(erro);
    expect(acao.disabled).toBe(true);
    expect(toast.warning).toHaveBeenCalledWith(
      "No se pudo confirmar la operación. Revisa el resultado antes de repetirla.",
      { description: "ID: req-2" },
    );
    expect(toast.error).not.toHaveBeenCalled();
  });

  it.each([409, 422])("mantém a recusa definitiva %i traduzida e o formulário liberado", async (status) => {
    const acao = await enviar(new ApiError(status, "validation_failed", undefined, "req-3",
      "Este negócio já tem um rascunho de proposta aberto."));
    expect(acao.disabled).toBe(false);
    expect(toast.error).toHaveBeenCalledWith(
      "Este negocio ya tiene un borrador de propuesta abierto.", { description: "ID: req-3" },
    );
  });

  it("preserva o tratamento de outros chamadores, inclusive callbacks com variáveis", () => {
    const antigo: (error: unknown, variables: unknown, context: unknown) => void = showApiError;
    antigo(new ApiError(409, "idempotency_conflict", undefined, "req-4"), { dados: "outro" }, {});
    expect(toast.warning).toHaveBeenCalledWith("Operação já processada.", { description: "ID: req-4" });
    showApiError(new Error("sem contexto"));
    expect(toast.error).toHaveBeenCalledWith("Erro inesperado. Tente novamente.");
  });

  it.each([
    "Escolha uma conta ativa na moeda do lançamento.",
    "A comanda precisa de um total maior que zero. Confira os itens e o desconto.",
    "A comanda já foi fechada e não aceita alterações nos itens.",
    "Confirme o atendimento na agenda com sua conta antes de finalizar a comanda.",
    "O horário do atendimento ainda não chegou. Confira a agenda antes de finalizar a comanda.",
    "Sem permissão para anonimizar este contato.",
    "Não foi possível confirmar a anonimização.",
    "Dados de envio inválidos.",
    "O preço do catálogo mudou. Confira os itens antes de criar a proposta.",
  ])("traduz o retorno da API em espanhol e mantém o original em português %s", (texto) => {
    expect(traduzir(texto, "pt-BR")).toBe(texto);
    expect(traduzir(texto, "es")).not.toBe(texto);
    expect(traduzir(texto, "es").trim().length).toBeGreaterThan(4);
  });
});
