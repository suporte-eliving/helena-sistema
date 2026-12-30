// @vitest-environment jsdom
import { cleanup, fireEvent, render, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type {
  MarketingAccountsWorkspaceData,
  MarketingWorkspaceContext,
} from "@/app/app/marketing/_lib/types";
import { MarketingAccountsView } from "./MarketingAccountsView";

const chamadas = vi.hoisted(() => ({
  gravar: vi.fn(),
  atualizar: vi.fn(),
  alternativa: vi.fn(),
}));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ refresh: chamadas.atualizar }),
}));
vi.mock("@/hooks/i18n/useT", () => ({ useT: () => (v: string) => v }));
vi.mock("@/hooks/i18n/useLocaleDeData", () => ({ useTagDeIdioma: () => "pt-BR" }));
vi.mock("@/app/app/marketing/actions", () => ({
  saveProviderConnectionAction: chamadas.gravar,
  syncProviderConnectionAction: vi.fn(),
  saveDestinationGrantAction: vi.fn(),
}));

const org = "7168fa79-7502-4338-97f9-cb7cf254140e";
const outra = "84fbe3dc-c774-4034-a535-5fdc4af23a57";
function painel(id = org) {
  const activeOrg = { id, timezone: "America/Sao_Paulo", displayName: "Empresa QA" };
  const ctx = {
    activeOrg,
    eligibleOrgs: [activeOrg],
    brands: [],
    canManageConnections: true,
  } as unknown as MarketingWorkspaceContext;
  const data = {
    providerCatalog: [],
    capabilityMatrix: [],
    duplicateIdentities: [],
    connections: [],
    remoteDestinations: [],
    authorizedDestinations: [],
  } as unknown as MarketingAccountsWorkspaceData;
  return <MarketingAccountsView ctx={ctx} data={data} />;
}

function preencher() {
  const campo = document.getElementById("conn-label") as HTMLInputElement;
  const chave = document.getElementById("conn-apikey") as HTMLInputElement;
  fireEvent.change(campo, { target: { value: "Conexão QA" } });
  fireEvent.change(chave, { target: { value: "apenas-ficticio" } });
  return campo.closest("form")!;
}

describe("Contas de publicação por empresa", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    chamadas.alternativa.mockResolvedValue({ ok: true, json: async () => ({ data: {} }) });
    vi.stubGlobal("fetch", chamadas.alternativa);
  });
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  it("preserva a negativa da ação em vez de criar outra conexão por uma segunda via", async () => {
    chamadas.gravar.mockResolvedValue({ ok: false, error: "Operação negada" });
    const tela = render(painel());
    fireEvent.submit(preencher());
    await waitFor(() => expect(tela.container.textContent).toContain("Operação negada"));
    expect(chamadas.gravar).toHaveBeenCalledOnce();
    expect(chamadas.gravar).toHaveBeenCalledWith(expect.objectContaining({ orgIdDaAba: org }));
    expect(chamadas.alternativa).not.toHaveBeenCalled();
    expect(chamadas.atualizar).not.toHaveBeenCalled();
  });

  it("não tenta gravar de novo se a resposta se perder", async () => {
    chamadas.gravar.mockRejectedValue(new Error("resposta perdida"));
    const tela = render(painel());
    fireEvent.submit(preencher());
    await waitFor(() => expect(tela.container.textContent).toContain("Confira o resultado"));
    expect(chamadas.gravar).toHaveBeenCalledOnce();
    expect(chamadas.alternativa).not.toHaveBeenCalled();
    expect(chamadas.atualizar).not.toHaveBeenCalled();
  });

  it("não transmite duas vezes por duplo envio e relê os dados ao receber confirmação", async () => {
    chamadas.gravar.mockResolvedValue({ ok: true, data: { discoveredCount: 0 } });
    render(painel());
    const form = preencher();
    fireEvent.submit(form);
    fireEvent.submit(form);
    await waitFor(() => expect(chamadas.atualizar).toHaveBeenCalledOnce());
    expect(chamadas.gravar).toHaveBeenCalledOnce();
    expect(chamadas.alternativa).not.toHaveBeenCalled();
  });

  it("não transporta credenciais nem o rascunho da conexão para outra empresa", () => {
    const tela = render(painel());
    preencher();
    tela.rerender(painel(outra));
    for (const id of ["conn-label", "conn-apikey"]) {
      expect((document.getElementById(id) as HTMLInputElement).value).toBe("");
    }
    expect(chamadas.gravar).not.toHaveBeenCalled();
    expect(chamadas.alternativa).not.toHaveBeenCalled();
  });
});
