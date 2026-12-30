// app/app/proposals/_client.test.tsx
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

const get = vi.hoisted(() => vi.fn());
vi.mock("@/lib/api/client", () => ({ apiClient: { get } }));
vi.mock("@/hooks/i18n/useT", () => ({ useT: () => (chave: string) => chave }));
vi.mock("@/components/feedback/ApiErrorToast", () => ({ showApiError: vi.fn() }));

import { ProposalsClient } from "./_client";

const base = { total_cents: 0, moeda: "BRL", numero: null, ano: null, versao: 1 };

describe("lista de propostas", () => {
  const manual = { ...base, id: "mais-recente", titulo: "Manual", status: "enviada", drafted_by_agent_id: null };
  const antiga = { ...base, id: "antiga", titulo: "Da IA antiga", status: "rascunho", drafted_by_agent_id: "ag-1" };

  it("explicita o recorte, preserva o filtro e encontra um rascunho em outra página", async () => {
    get.mockResolvedValueOnce({ data: [manual], meta: { total: 2 } });
    get.mockResolvedValueOnce({ data: [antiga], meta: { total: 2 } });
    render(<ProposalsClient orgId="empresa" podeCriar={true} />);
    expect(await screen.findByText("1 de 2 propostas")).toBeInTheDocument();
    expect(screen.getByText("Propostas carregadas")).toBeInTheDocument();
    expect(screen.queryByText("Total de propostas")).not.toBeInTheDocument();
    fireEvent.change(screen.getByRole("combobox"), { target: { value: "rascunho" } });
    expect(screen.getByText("Nenhuma proposta carregada com este status.")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Carregar mais" }));
    expect(await screen.findByText("Da IA antiga")).toBeInTheDocument();
    expect(get).toHaveBeenLastCalledWith("/api/v1/proposals?organization_id=empresa&offset=1", expect.anything());
    expect(screen.queryByText("Manual")).not.toBeInTheDocument();
    expect(screen.getByText("Total de propostas")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Carregar mais" })).not.toBeInTheDocument();
    fireEvent.click(screen.getByText("Limpar filtro"));
    expect(screen.getByText("Manual")).toBeInTheDocument();
  });

  it.each([
    { motivo: "identificador repetido", data: [manual], total: 2 },
    { motivo: "mudança da contagem", data: [antiga], total: 3 },
    { motivo: "página sem avanço", data: [], total: 2 },
    { motivo: "contagem ausente", data: [antiga], total: null },
  ])("recusa $motivo e permite reiniciar a consulta", async ({ data, total }) => {
    get.mockResolvedValueOnce({ data: [manual], meta: { total: 2 } });
    get.mockResolvedValueOnce({ data, meta: { total } });
    get.mockResolvedValueOnce({ data: [antiga], meta: { total: 1 } });
    render(<ProposalsClient orgId="empresa" podeCriar={false} />);
    fireEvent.click(await screen.findByRole("button", { name: "Carregar mais" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Falha ao listar propostas.");
    expect(screen.queryByText("Total de propostas")).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Tentar novamente" }));
    expect(await screen.findByText("Da IA antiga")).toBeInTheDocument();
    expect(get).toHaveBeenLastCalledWith("/api/v1/proposals?organization_id=empresa&offset=0", expect.anything());
  });

  it("rascunho da IA vem primeiro e diz que aguarda revisão", async () => {
    get.mockResolvedValue({
      meta: { total: 3 },
      data: [
        { ...base, id: "a", titulo: "Enviada antiga", status: "enviada", drafted_by_agent_id: null, created_at: "2026-09-27T00:00:00Z" },
        { ...base, id: "b", titulo: "Da IA", status: "rascunho", drafted_by_agent_id: "ag-1", created_at: "2026-09-20T00:00:00Z" },
        { ...base, id: "c", titulo: "Manual", status: "rascunho", drafted_by_agent_id: null, created_at: "2026-09-26T00:00:00Z" },
      ],
    });
    render(<ProposalsClient orgId="empresa" podeCriar={false} />);
    await waitFor(() => expect(screen.getByText("Da IA")).toBeInTheDocument());
    const titulos = screen.getAllByRole("link").map((l) => l.textContent);
    expect(titulos.indexOf("Da IA")).toBeLessThan(titulos.indexOf("Enviada antiga"));
    expect(screen.getByText("Aguardando revisão")).toBeInTheDocument();
    expect(screen.getAllByText("Aguardando revisão")).toHaveLength(1);
  });
});
