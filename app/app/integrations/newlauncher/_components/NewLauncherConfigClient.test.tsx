import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { traduzir } from "@/lib/i18n/dicionario";
import { NewLauncherConfigClient } from "./NewLauncherConfigClient";

const mocks = vi.hoisted(() => ({ post: vi.fn(), put: vi.fn(), success: vi.fn(), error: vi.fn(), info: vi.fn() }));
vi.mock("sonner", () => ({ toast: mocks }));
vi.mock("@/lib/api/client", () => ({ apiClient: { post: mocks.post, put: mocks.put } }));
vi.mock("@/hooks/i18n/useT", () => ({ useT: () => (s: string) => traduzir(s, "es") }));
vi.mock("@/hooks/i18n/useLocaleDeData", () => ({ useTagDeIdioma: () => "es-ES" }));

function abrir(isAdmin = true, erro: string | null = null) {
  render(<NewLauncherConfigClient
    isAdmin={isAdmin} initialWebhookUrl={null} pipelines={[]} organizationName="Empresa A"
    initialConfig={{
      enabled: true, base_url: "https://example.invalid", tenant_slug: "exemplo",
      pipeline_id: null, sync_inbound: true, sync_outbound: true, auto_move_stage: false,
      complete_tasks_on_paid: false, lock_tv_on_cancel: false, webhook_path_token: null,
      has_shared_secret: true, shared_secret_last4: null, last_sync_at: null,
      last_sync_status: erro ? "error" : null, last_sync_error: erro, last_sync_direction: null, updated_at: null,
    }}
  />);
  const rotulo = traduzir("Sincronizar funil agora", "es");
  expect(rotulo).not.toBe("Sincronizar funil agora");
  return screen.getByRole("button", { name: rotulo });
}

beforeEach(() => vi.clearAllMocks());
afterEach(cleanup);

describe("Confirmação de lotes do NewLauncher em espanhol", () => {
  it("envia a versão exibida e identifica conflito sem confirmar gravação", async () => {
    const erro = Object.assign(new Error("conflito"), { code: "newlauncher_config_conflict" });
    mocks.put.mockRejectedValueOnce(erro);
    abrir();
    expect(document.getElementById("nl-webhook-url")).toBeInTheDocument();
    expect(document.getElementById("nl-shared-secret")).toBeInTheDocument();
    const salvar = screen.getByRole("button", { name: traduzir("Salvar configurações", "es") });
    fireEvent.click(salvar);
    await waitFor(() => expect(mocks.error).toHaveBeenCalledWith(
      traduzir("A configuração mudou. Recarregue a página e tente novamente.", "es"),
    ));
    expect(mocks.put).toHaveBeenCalledWith("/api/v1/integrations/newlauncher", expect.objectContaining({
      enabled: true, expected_updated_at: null,
    }));
    expect(mocks.success).not.toHaveBeenCalled();
    expect(salvar.hasAttribute("disabled")).toBe(false);
  });

  it("mantém bloqueado o envio para quem não é administrador", () => {
    const botao = abrir(false);
    expect(document.getElementById("nl-webhook-url")).toBeNull();
    expect(document.getElementById("nl-shared-secret")).toBeNull();
    fireEvent.click(botao);
    expect(mocks.post).not.toHaveBeenCalled();
  });

  it("traduz o alerta de resultado incerto e não dispara nova sincronização", () => {
    const aviso = "O CRM não conseguiu confirmar a sincronização. Confira o resultado antes de reenviar.";
    abrir(true, aviso);
    expect(traduzir(aviso, "es")).not.toBe(aviso);
    expect(screen.getByText((_, elemento) =>
      elemento?.tagName === "SPAN" && (elemento.textContent ?? "").includes(traduzir(aviso, "es")),
    )).toBeInTheDocument();
    expect(mocks.post).not.toHaveBeenCalled();
  });

  it("evita repetição de lote em 503 e pede conferência da tentativa interrompida", async () => {
    mocks.post.mockRejectedValueOnce(Object.assign(new Error("HTTP 503"), { status: 503 }));
    fireEvent.click(abrir());
    await waitFor(() => expect(mocks.error).toHaveBeenCalledTimes(1));
    expect(mocks.post).toHaveBeenCalledTimes(1);
    expect(mocks.error.mock.calls[0]?.[0]).toContain(
      traduzir("O CRM não conseguiu confirmar a sincronização. Confira o resultado antes de reenviar.", "es"),
    );
    expect(mocks.success).not.toHaveBeenCalled();
  });

  it.each([true, false])("confere todos os recibos antes de anunciar sucesso (%s)", async (completo) => {
    mocks.post.mockResolvedValueOnce({ data: {
      mode: "only_linked", ok: true, errors: [], batches: 1, failed: 0, selected: 2,
      total_in_pipeline: 9, synced: completo ? 2 : 1, reconciliation_failed: false,
    } });
    fireEvent.click(abrir());
    const mensagem = completo ? mocks.success : mocks.error;
    await waitFor(() => expect(mensagem).toHaveBeenCalledTimes(1));
    expect(mocks.post).toHaveBeenCalledWith("/api/v1/integrations/newlauncher/sync", { mode: "only_linked" }, { retryOn503: false });
    expect(mensagem.mock.calls[0]?.[0]).not.toMatch(/\{[^}]+\}/);
    if (!completo) expect(mocks.success).not.toHaveBeenCalled();
  });
});
