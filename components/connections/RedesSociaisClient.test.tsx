import { beforeEach, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { ApiError } from "@/lib/api/types";
import { CODIGO_ORG_DIVERGENTE, HEADER_ORG_DA_ABA } from "@/lib/auth/org-da-aba";
import { RedesSociaisClient } from "./RedesSociaisClient";
const h = vi.hoisted(() => ({
  get: vi.fn(),
  post: vi.fn(),
  remove: vi.fn(),
  org: vi.fn(),
  params: vi.fn(),
}));
vi.mock("@/hooks/auth/AuthProvider", () => ({ useActiveOrg: h.org }));
vi.mock("@/lib/api/client", () => ({ apiClient: { get: h.get, post: h.post, delete: h.remove } }));
vi.mock("next/navigation", () => ({ useSearchParams: h.params }));
vi.mock("@/hooks/i18n/useT", () => ({ useT: () => (s: string) => s }));
vi.mock("./ChannelAiAccess", () => ({ ChannelAiAccess: () => <div>IA pausada</div> }));
beforeEach(() => {
  cleanup();
  vi.clearAllMocks();
  h.org.mockReturnValue({ orgId: "org-a" });
  h.params.mockReturnValue(new URLSearchParams());
});
function mount() {
  render(
    <QueryClientProvider
      client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
    >
      <RedesSociaisClient />
    </QueryClientProvider>,
  );
}
it("shows connected networks and offers inbox only where implemented", async () => {
  h.get.mockResolvedValue({
    data: {
      configured: true,
      label: "Partner",
      networks: [
        { id: "instagram", label: "Instagram" },
        { id: "linkedin", label: "LinkedIn" },
      ],
      accounts: [
        {
          id: "a",
          platform: "instagram",
          username: "brand",
          active: true,
          inbox_supported: true,
          channel: null,
        },
        {
          id: "b",
          platform: "linkedin",
          username: "person",
          active: true,
          inbox_supported: false,
          channel: null,
        },
      ],
    },
  });
  h.post.mockResolvedValue({ data: { channel_id: "c" } });
  mount();
  await screen.findByText("brand");
  expect(screen.getAllByRole("button", { name: "Receber no atendimento" })).toHaveLength(1);
  expect(h.post).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "Receber no atendimento" }));
  await screen.findByText("person");
  expect(h.post).toHaveBeenCalledWith("/api/v1/channels/social", {
    action: "inbox",
    account_id: "a",
  });
});
it("shows errors rather than a false empty or connected state", async () => {
  h.get.mockRejectedValue(new Error("Credencial recusada"));
  mount();
  expect((await screen.findByRole("alert")).textContent).toContain("Credencial recusada");
});
it("asks before removing an account from support and keeps it linked", async () => {
  h.get.mockResolvedValue({
    data: {
      configured: true,
      label: "Partner",
      networks: [{ id: "instagram", label: "Instagram" }],
      accounts: [
        {
          id: "a",
          platform: "instagram",
          username: "brand",
          active: true,
          inbox_supported: true,
          channel: { id: "c", status: "WORKING", metadata: {} },
        },
      ],
    },
  });
  h.post.mockResolvedValue({ data: { channel_id: "c", account_removed: false } });
  mount();
  fireEvent.click(await screen.findByRole("button", { name: "Remover do atendimento" }));
  expect(h.post).not.toHaveBeenCalled();
  fireEvent.click(await screen.findByRole("button", { name: "Remover" }));
  await vi.waitFor(() =>
    expect(h.post).toHaveBeenCalledWith("/api/v1/channels/social", {
      action: "disconnect",
      account_id: "a",
      remove_account: false,
    }),
  );
});
it("shows orphaned channels and removes them through the disconnect action, which deletes the provider webhook", async () => {
  h.get.mockResolvedValue({
    data: {
      configured: true,
      label: "Partner",
      networks: [{ id: "instagram", label: "Instagram" }],
      accounts: [],
      orphaned_channels: [
        { channel_id: "ch-orfa", account_id: "velha", display_name: "Instagram velha", status: "FAILED" },
      ],
    },
  });
  h.post.mockResolvedValue({ data: { channel_id: "ch-orfa", account_removed: false } });
  mount();
  await screen.findByText("Canais sem conta no perfil");
  fireEvent.click(screen.getByRole("button", { name: "Excluir" }));
  fireEvent.click(await screen.findByRole("button", { name: "Excluir canal" }));
  await vi.waitFor(() =>
    expect(h.post).toHaveBeenCalledWith("/api/v1/channels/social", {
      action: "disconnect",
      account_id: "velha",
      remove_account: false,
    }),
  );
  // channel-sessions/[id] não apaga a assinatura no provedor: ela ficaria viva.
  expect(h.remove).not.toHaveBeenCalled();
});
it("asks before unlinking the profile and posts unlink on confirm", async () => {
  h.get.mockResolvedValue({
    data: {
      configured: true,
      label: "Partner",
      networks: [{ id: "instagram", label: "Instagram" }],
      accounts: [],
      orphaned_channels: [],
    },
  });
  h.post.mockResolvedValue({ data: { desvinculado: true } });
  mount();
  fireEvent.click(await screen.findByRole("button", { name: "Desvincular perfil" }));
  expect(h.post).not.toHaveBeenCalled();
  await screen.findByText("Desvincular o perfil?");
  fireEvent.click(screen.getByRole("button", { name: /^Desvincular$/ }));
  await vi.waitFor(() =>
    expect(h.post).toHaveBeenCalledWith("/api/v1/channels/social", { action: "unlink" }),
  );
});
it("titles the card with the name typed in Renomear, and keeps the username when nobody renamed it", async () => {
  // A conexão nasce com `${rede} · ${usuario}`; esse nome de nascença não troca o
  // título de todo cartão que já existe — só o nome digitado à mão troca.
  const conta = (id: string, username: string, display_name: string) => ({
    id,
    platform: "instagram",
    username,
    active: true,
    inbox_supported: true,
    channel: { id: `c-${id}`, status: "WORKING", display_name, metadata: {} },
  });
  h.get.mockResolvedValue({
    data: {
      configured: true,
      label: "Partner",
      networks: [{ id: "instagram", label: "Instagram" }],
      accounts: [conta("a", "brand", "instagram · brand"), conta("b", "loja", "Loja do centro")],
    },
  });
  mount();
  expect((await screen.findByRole("heading", { name: "brand" })).tagName).toBe("H3");
  expect(screen.queryByText("instagram · brand")).toBeNull();
  expect(screen.getByRole("heading", { name: "Loja do centro" })).toBeTruthy();
  expect(screen.getByText("loja")).toBeTruthy();
});

it("ressincroniza o webhook do canal social pela origem atual, sem desconectar", async () => {
  h.get.mockResolvedValue({
    data: {
      configured: true,
      label: "Partner",
      networks: [{ id: "instagram", label: "Instagram" }],
      accounts: [
        {
          id: "a",
          platform: "instagram",
          username: "brand",
          active: true,
          inbox_supported: true,
          channel: { id: "c", status: "WORKING", metadata: {} },
        },
      ],
    },
  });
  h.post.mockResolvedValue({ data: { channel_id: "c", resynced: true } });
  mount();
  fireEvent.click(await screen.findByRole("button", { name: "Ressincronizar webhook" }));
  await vi.waitFor(() =>
    expect(h.post).toHaveBeenCalledWith("/api/v1/channels/social", {
      action: "resync",
      account_id: "a",
    }),
  );
});

function perfilDeTeste(username: string) {
  return {
    data: {
      configured: true,
      label: "Partner",
      networks: [{ id: "instagram", label: "Instagram" }],
      accounts: [
        { id: "a", platform: "instagram", username, active: true, inbox_supported: true, channel: null },
      ],
      orphaned_channels: [],
    },
  };
}

function organizacaoAlterada() {
  return new ApiError(409, CODIGO_ORG_DIVERGENTE, undefined, "teste");
}

it("não consulta contas sem organização ativa", () => {
  h.org.mockReturnValue(null);
  mount();
  expect(screen.getByRole("alert").textContent).toContain("Sem organização ativa.");
  expect(h.get).not.toHaveBeenCalled();
  expect(h.post).not.toHaveBeenCalled();
});

it("declara a organização da aba em cada leitura e impede usar o resultado antigo após a troca em outra aba", async () => {
  h.get.mockResolvedValueOnce(perfilDeTeste("Conta A")).mockRejectedValueOnce(organizacaoAlterada());
  mount();
  await screen.findByText("Conta A");
  fireEvent.click(screen.getByRole("button", { name: "Atualizar" }));
  await screen.findByRole("button", { name: "Recarregar a página" });
  expect(h.get).toHaveBeenCalledTimes(2);
  for (const [rota, opcoes] of h.get.mock.calls) {
    expect(rota).toBe("/api/v1/channels/social");
    expect(opcoes.headers[HEADER_ORG_DA_ABA]).toBe("org-a");
  }
  expect(screen.queryByText("Conta A")).toBeNull();
  expect(screen.queryByText("Carregando…")).toBeNull();
  expect(screen.queryByRole("button", { name: "Reconfigurar integração" })).toBeNull();
  expect(screen.queryByRole("button", { name: "Desconectar conta" })).toBeNull();
  expect(h.post).not.toHaveBeenCalled();
});

it("uma divergência na escrita também interrompe as ações e não reenvia a operação", async () => {
  h.get.mockResolvedValue(perfilDeTeste("Conta A"));
  h.post.mockRejectedValueOnce(organizacaoAlterada());
  mount();
  fireEvent.click(await screen.findByRole("button", { name: "Verificar conexão" }));
  expect((await screen.findByRole("alert")).textContent).toContain("organização diferente");
  expect(screen.queryByText("Conta A")).toBeNull();
  expect(screen.queryByRole("button", { name: "Reconfigurar integração" })).toBeNull();
  expect(h.post).toHaveBeenCalledTimes(1);
});

it("separa o cache e descarta a confirmação antiga ao mudar a empresa na tela", async () => {
  const cache = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: 30_000 } } });
  const tela = () => (
    <QueryClientProvider client={cache}>
      <RedesSociaisClient />
    </QueryClientProvider>
  );
  h.get.mockResolvedValueOnce(perfilDeTeste("Conta A")).mockResolvedValueOnce(perfilDeTeste("Conta B"));
  const { rerender } = render(tela());
  fireEvent.click(await screen.findByRole("button", { name: "Desconectar conta" }));
  await screen.findByText("Desconectar esta conta?");
  h.org.mockReturnValue({ orgId: "org-b" });
  rerender(tela());
  expect(screen.queryByText("Conta A")).toBeNull();
  expect(screen.queryByText("Desconectar esta conta?")).toBeNull();
  expect(await screen.findByText("Conta B")).toBeTruthy();
  expect(h.get).toHaveBeenLastCalledWith(
    "/api/v1/channels/social",
    expect.objectContaining({ headers: { [HEADER_ORG_DA_ABA]: "org-b" } }),
  );
  expect(h.post).not.toHaveBeenCalled();
});

it("não anuncia sucesso pelo retorno da URL se a leitura falhar e permite recuperar o painel", async () => {
  h.params.mockReturnValue(new URLSearchParams("connected=1"));
  h.get.mockRejectedValueOnce(new Error("Credencial recusada")).mockResolvedValueOnce(perfilDeTeste("Conta A"));
  mount();
  expect((await screen.findByRole("alert")).textContent).toContain("Credencial recusada");
  expect(screen.queryByText("Carregando…")).toBeNull();
  expect(screen.queryByText(/Autorização concluída/)).toBeNull();
  expect(screen.getByRole("button", { name: "Reconfigurar integração" })).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Atualizar" }));
  await screen.findByText("Conta A");
  expect(screen.getByText(/Autorização concluída/)).toBeTruthy();
  expect(h.post).not.toHaveBeenCalled();
});
