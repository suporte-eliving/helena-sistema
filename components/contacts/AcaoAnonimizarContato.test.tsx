// @vitest-environment jsdom
import type { ComponentProps } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AcaoAnonimizarContato } from "./AcaoAnonimizarContato";

const h = vi.hoisted(() => ({
  post: vi.fn(),
  apiError: vi.fn(),
  toast: { info: vi.fn(), success: vi.fn(), warning: vi.fn(), error: vi.fn() },
}));
vi.mock("@/hooks/i18n/useT", () => ({ useT: () => (texto: string) => texto }));
vi.mock("@/lib/api/client", () => ({ apiClient: { post: h.post } }));
vi.mock("@/components/feedback/ApiErrorToast", () => ({ showApiError: h.apiError }));
vi.mock("sonner", () => ({ toast: h.toast }));

const ORG = "11111111-1111-4111-8111-111111111111";
const OUTRA = "22222222-2222-4222-8222-222222222222";
const USER = "33333333-3333-4333-8333-333333333333";
const CONTATO = "44444444-4444-4444-8444-444444444444";
const OUTRO = "55555555-5555-4555-8555-555555555555";
const JUSTIFICATIVA = "Solicitação formal do titular";
type Props = ComponentProps<typeof AcaoAnonimizarContato>;
const ficha: Props = {
  contactId: CONTATO,
  contact: { id: CONTATO, organization_id: ORG, is_anonymized: true },
  user: { id: USER, is_platform_admin: false, support: null },
  activeOrg: { orgId: ORG, role: "admin" },
};
const apoio: NonNullable<Props["user"]["support"]> = {
  id: "66666666-6666-4666-8666-666666666666",
  auth_session_id: "77777777-7777-4777-8777-777777777777",
  actor_user_id: USER, organization_id: ORG, previous_organization_id: null,
  status: "active", access_mode: "full", name: "Empresa de teste", locale: null,
  expires_at: "2099-01-01T00:00:00.000Z",
};

function montar(props: Props = ficha) {
  const cliente = new QueryClient({ defaultOptions: { mutations: { retry: false } } });
  const arvore = (p: Props) => (
    <QueryClientProvider client={cliente}>
      <AcaoAnonimizarContato {...p} />
    </QueryClientProvider>
  );
  const tela = render(arvore(props));
  return (novas: Props) => tela.rerender(arvore(novas));
}

const botao = (name: string) => screen.getByRole("button", { name });
function avancar(acao = "Retomar anonimização") {
  fireEvent.click(botao(acao));
  const campo = screen.getByLabelText(/Justificativa/);
  fireEvent.change(campo, { target: { value: "   curto       " } });
  expect(botao("Continuar").hasAttribute("disabled")).toBe(true);
  fireEvent.change(campo, { target: { value: "  " + JUSTIFICATIVA + "  " } });
  fireEvent.click(botao("Continuar"));
  fireEvent.change(screen.getByLabelText("Confirmação"), { target: { value: "ANONIMIZAR" } });
}

beforeEach(() => {
  vi.clearAllMocks();
  h.post.mockReset().mockResolvedValue({
    data: {
      contact_id: CONTATO,
      action: "already_anonymized",
      anonymized_at: "2026-11-20T10:00:00.000Z",
      social_interactions: "not_reported_by_rpc",
      redaction_partial: false,
    },
  });
});
afterEach(cleanup);

describe("Ação LGPD da ficha", () => {
  const recusas: Array<[string, Partial<Props>]> = [
    ["sem organização", { activeOrg: null }],
    ["contato de outra empresa", { activeOrg: { orgId: OUTRA, role: "admin" } }],
    ["contato trocado", { contactId: OUTRO }],
    ["gerente", { activeOrg: { orgId: ORG, role: "manager" } }],
    ["plataforma somente leitura e papel local insuficiente", {
      user: { ...ficha.user, is_platform_admin: true, platform_admin_scope: "support_readonly" },
      activeOrg: { orgId: ORG, role: "viewer" },
    }],
    ["apoio de leitura", { user: { ...ficha.user, support: { ...apoio, access_mode: "support_readonly" } } }],
    ["apoio vencido", { user: { ...ficha.user, support: { ...apoio, status: "expired" } } }],
    ["apoio de outra empresa", { user: { ...ficha.user, support: { ...apoio, organization_id: OUTRA } } }],
  ];
  it.each(recusas)("não oferece ação para %s", (_caso, diferenca) => {
    montar({ ...ficha, ...diferenca });
    expect(screen.queryByRole("button")).toBeNull();
    expect(h.post).not.toHaveBeenCalled();
  });

  it("o poder de plataforma exige escopo full fora do acompanhamento", () => {
    const mudar = montar({
      ...ficha,
      activeOrg: { orgId: ORG, role: "viewer" },
      user: { ...ficha.user, is_platform_admin: true, platform_admin_scope: "full" },
    });
    expect(botao("Retomar anonimização")).toBeTruthy();
    mudar({ ...ficha, user: { ...ficha.user, support: apoio } });
    expect(botao("Retomar anonimização")).toBeTruthy();
    expect(h.post).not.toHaveBeenCalled();
  });

  it("requer justificativa e confirmação exata para retomar e informa o limite da RPC", async () => {
    montar();
    avancar();
    expect(screen.getByText(/interações do Instagram/)).toBeTruthy();
    const campo = screen.getByLabelText("Confirmação");
    fireEvent.change(campo, { target: { value: "anonimizar" } });
    expect(botao("Confirmar retomada").hasAttribute("disabled")).toBe(true);
    expect(h.post).not.toHaveBeenCalled();
    fireEvent.change(campo, { target: { value: "ANONIMIZAR" } });
    fireEvent.click(botao("Confirmar retomada"));
    await waitFor(() => expect(h.toast.info).toHaveBeenCalledTimes(1));
    expect(h.post).toHaveBeenCalledTimes(1);
    expect(h.post).toHaveBeenCalledWith("/api/v1/lgpd/anonymize", {
      contact_id: CONTATO, expected_organization_id: ORG,
      expected_anonymized: true, justification: JUSTIFICATIVA,
    });
    expect(h.toast.info).toHaveBeenCalledWith(
      "O pedido foi reprocessado. A data original foi mantida.",
      { description: expect.stringContaining("não informa se houve alterações nas interações do Instagram") },
    );
    expect(h.toast.success).not.toHaveBeenCalled();
  });

  it("trocar contato, empresa ou papel descarta a confirmação anterior", () => {
    const mudar = montar();
    avancar();
    mudar({ ...ficha, contactId: OUTRO, contact: { ...ficha.contact, id: OUTRO } });
    expect(screen.queryByRole("dialog")).toBeNull();
    fireEvent.click(botao("Retomar anonimização"));
    expect((screen.getByLabelText(/Justificativa/) as HTMLTextAreaElement).value).toBe("");
    mudar({
      ...ficha,
      contactId: OUTRO,
      contact: { ...ficha.contact, id: OUTRO, organization_id: OUTRA },
      activeOrg: { orgId: OUTRA, role: "admin" },
    });
    expect(screen.queryByRole("dialog")).toBeNull();
    avancar();
    mudar({ ...ficha, activeOrg: { orgId: ORG, role: "viewer" } });
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(h.post).not.toHaveBeenCalled();
  });

  it("mantém a primeira execução e sinaliza falha complementar sem prometer sucesso total", async () => {
    h.post.mockResolvedValueOnce({ data: {
      contact_id: CONTATO, action: "anonymized", redaction_partial: true,
      social_interactions: "not_reported_by_rpc",
    } });
    montar({ ...ficha, contact: { ...ficha.contact, is_anonymized: false } });
    avancar("Anonimizar contato");
    fireEvent.click(botao("Anonimizar permanentemente"));
    await waitFor(() => expect(h.toast.warning).toHaveBeenCalledTimes(1));
    expect(h.post).toHaveBeenCalledWith("/api/v1/lgpd/anonymize", expect.objectContaining({
      expected_anonymized: false, expected_organization_id: ORG,
    }));
    expect(h.toast.success).not.toHaveBeenCalled();
  });

  it("recusa da API mantém o diálogo e não produz confirmação de sucesso", async () => {
    h.post.mockRejectedValueOnce(new Error("Acesso recusado"));
    montar();
    avancar();
    fireEvent.click(botao("Confirmar retomada"));
    await waitFor(() => expect(h.apiError).toHaveBeenCalledTimes(1));
    expect(screen.getByRole("dialog")).toBeTruthy();
    expect(h.toast.success).not.toHaveBeenCalled();
    expect(h.toast.info).not.toHaveBeenCalled();
  });
});
