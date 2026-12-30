import { useLayoutEffect } from "react";
import { apiClient } from "@/lib/api/client";
import { ApiError } from "@/lib/api/types";
import { HEADER_ORG_DA_ABA, orgDaAba, CODIGO_ORG_DIVERGENTE } from "@/lib/auth/org-da-aba";
import { useChannelSessions } from "@/hooks/channels/useChannelSessions";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { useQuery } from "@tanstack/react-query";
import { describe, expect, it, vi } from "vitest";
import { AuthProvider } from "@/hooks/auth/AuthProvider";
import { Providers } from "@/app/providers";
import { useOrganizationTransition } from "@/components/shell/OrganizationTransitionProvider";
import type { AuthUser } from "@/lib/auth/types";
vi.mock("@/lib/supabase/browser", () => ({ resetRealtimeAuthentication: vi.fn(), createClient: () => ({ auth: { refreshSession: vi.fn() } }) }));
const user = { id: "user-a", organizations: [], idioma: "pt-BR", email: "a@example.test", full_name: null, avatar_url: null, is_platform_admin: false } as AuthUser;
function Data({ fetcher }: { fetcher: () => Promise<string> }) {
  const { data } = useQuery({ queryKey: ["same-unscoped-key"], queryFn: fetcher, staleTime: Infinity });
  return <div>{data ?? "Carregando"}</div>;
}
function View({ org, fetcher, who = user }: { org: string; fetcher: () => Promise<string>; who?: AuthUser }) {
  return <AuthProvider user={who} activeOrg={{ orgId: org, name: org, role: "admin" }}><Data fetcher={fetcher} /></AuthProvider>;
}
describe("cache autenticado por usuário e organização", () => {
  it("A→B→A descarta resposta antiga em voo e recria cache ao mudar usuário", async () => {
    let finishA!: (value: string) => void;
    const pendingA = new Promise<string>(resolve => { finishA = resolve; });
    const initial = vi.fn(() => pendingA);
    const view = render(<View org="a" fetcher={initial} />);
    await waitFor(() => expect(initial).toHaveBeenCalledOnce());
    view.rerender(<View org="b" fetcher={async () => "Dados B"} />);
    await screen.findByText("Dados B");
    await act(async () => finishA("Dados A atrasados"));
    expect(screen.queryByText("Dados A atrasados")).toBeNull();
    expect(screen.getByText("Dados B")).toBeTruthy();
    view.rerender(<View org="a" fetcher={async () => "Dados A novos"} />);
    await screen.findByText("Dados A novos");
    expect(screen.queryByText("Dados B")).toBeNull();
    view.rerender(<View org="a" who={{ ...user, id: "user-b" }} fetcher={async () => "Dados outro usuário"} />);
    await screen.findByText("Dados outro usuário");
    expect(screen.queryByText("Dados A novos")).toBeNull();
  });
});

function TransitionControls() {
  const transition = useOrganizationTransition();
  return <><button onClick={() => transition.begin("Carregando")}>Trocar</button><button onClick={transition.cancel}>Falhou</button></>;
}
it("guarda sobrevive refresh RSC da org e pode cancelar na falha", () => {
  const shell = (org: string) => <Providers><AuthProvider user={user} activeOrg={{ orgId: org, name: org, role: "admin" }}><TransitionControls /></AuthProvider></Providers>;
  const view = render(shell("a"));
  fireEvent.click(screen.getByText("Trocar"));
  expect(screen.getByTestId("organization-transition")).toBeTruthy();
  view.rerender(shell("b"));
  expect(screen.getByTestId("organization-transition")).toBeTruthy();
  fireEvent.click(screen.getByText("Falhou"));
  expect(screen.queryByTestId("organization-transition")).toBeNull();
});

it("o primeiro pedido do filho já vê a empresa, inclusive ao entrar em suporte e sair da sessão", async () => {
  const carimbos: Array<string | null> = [];
  vi.stubGlobal("fetch", async (_url: string, init?: RequestInit) => {
    carimbos.push(new Headers(init?.headers).get(HEADER_ORG_DA_ABA));
    return Response.json({ data: [] });
  });
  function ConsultaImediata() {
    useLayoutEffect(() => {
      void apiClient.get("/api/v1/channel-sessions");
    }, []);
    return null;
  }
  const visualizar = (quem: AuthUser, org: string | null) => (
    <AuthProvider user={quem} activeOrg={org ? { orgId: org, name: org, role: "admin" } : null}>
      <ConsultaImediata />
    </AuthProvider>
  );
  const suporte: AuthUser = {
    ...user,
    support: {
      id: "suporte", organization_id: "b", actor_user_id: user.id, auth_session_id: "sessao",
      previous_organization_id: "a", expires_at: "2099-01-01T00:00:00Z", name: "B",
      locale: null, access_mode: "support_readonly", status: "active",
    },
  };
  const view = render(visualizar(user, "a"));
  try {
    view.rerender(visualizar(suporte, "b"));
    view.rerender(visualizar(user, "a"));
    view.rerender(visualizar(user, null));
    view.rerender(visualizar({ ...user, id: "outro" }, "c"));
    expect(carimbos).toEqual(["a", "b", "a", null, "c"]);
  } finally {
    view.unmount();
    vi.unstubAllGlobals();
  }
  expect(orgDaAba()).toBeNull();
});

it("uma recusa de organização esconde o cache do seletor e não o entrega pelo refetch", async () => {
  const get = vi.spyOn(apiClient, "get")
    .mockResolvedValueOnce({ data: [{ id: "numero-a" }] })
    .mockRejectedValue(new ApiError(409, CODIGO_ORG_DIVERGENTE, undefined, "teste"));
  const resultados: Array<string | undefined> = [];
  function Seletor() {
    const canais = useChannelSessions();
    return (
      <>
        <p>{canais.orgDivergente ? "Recarregar" : "Mesmo contexto"}</p>
        <span>{canais.data?.[0]?.id}</span>
        <button onClick={async () => { resultados.push((await canais.refetch())?.[0]?.id); }}>Consultar</button>
      </>
    );
  }
  const view = render(<Providers><Seletor /></Providers>);
  try {
    await screen.findByText("numero-a");
    fireEvent.click(screen.getByText("Consultar"));
    await screen.findByText("Recarregar");
    expect(screen.queryByText("numero-a")).toBeNull();
    expect(resultados).toEqual([undefined]);
    expect(get).toHaveBeenCalledTimes(2);
  } finally {
    view.unmount();
    get.mockRestore();
  }
});
