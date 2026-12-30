import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { MarketingWorkspaceContext } from "@/app/app/marketing/_lib/types";
import type { MarketingDriveFile, MarketingDriveWorkspace } from "@/lib/marketing/drive";

import { MarketingDriveLibrary } from "./MarketingDriveLibrary";

vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn() }) }));

const org = { id: "a06a9a70-370b-4421-97f7-d14571368bfa", role: "manager", timezone: "America/Sao_Paulo" };
const ctx = { activeOrg: org, canManageConnections: false } as MarketingWorkspaceContext;
const file: MarketingDriveFile = {
  id: "f9987ee8-2d59-4f28-b8fc-93e9a53c85ab",
  name: "Vídeo de teste.mp4",
  mimeType: "video/mp4",
  sizeBytes: 100,
  modifiedAt: null,
  version: "a".repeat(64),
  reviewStatus: "pending",
  reviewNote: null,
  reviewedAt: null,
  previewUrl: "/api/v1/marketing/drive/test/preview?version=test",
  driveUrl: "https://drive.google.com/file/d/test/view",
};
const workspace: MarketingDriveWorkspace = {
  settings: {
    folderId: "folder-1", folderName: "Vídeos", connectionId: "connection-1", remoteConnectionId: "remote-1",
    status: "idle", lastCompletedAt: null, lastError: null,
  },
  files: [file],
  nextCursor: null,
};

function renderLibrary(initialWorkspace = workspace) {
  return render(<MarketingDriveLibrary ctx={ctx} initialWorkspace={initialWorkspace} initialLoadFailed={false} setupConnections={[]} />);
}

afterEach(() => vi.unstubAllGlobals());

describe("Biblioteca do Drive", () => {
  it("carrega apenas a prévia escolhida e envia a mesma versão com o motivo de reprovação", async () => {
    const fetchMock = vi.fn(async () => Response.json({ data: workspace }))
      .mockResolvedValueOnce(Response.json({
        data: { ...file, reviewStatus: "rejected", reviewNote: "Logo ilegível" },
      }));
    vi.stubGlobal("fetch", fetchMock);
    renderLibrary();
    expect(document.querySelector("video")).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "Assistir e revisar" }));
    expect(document.querySelector("video")?.getAttribute("src")).toBe(file.previewUrl);
    fireEvent.click(screen.getByRole("button", { name: "Reprovar vídeo" }));
    expect(screen.getByRole("alert")).toHaveTextContent("Informe o motivo da reprovação.");
    expect(fetchMock).toHaveBeenCalledTimes(0);

    fireEvent.change(screen.getByLabelText("Motivo da reprovação"), { target: { value: "  Logo ilegível  " } });
    fireEvent.click(screen.getByRole("button", { name: "Reprovar vídeo" }));
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));
    const [, request] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(JSON.parse(String(request.body))).toEqual({
      action: "review", organizationId: org.id, assetId: file.id, version: file.version,
      decision: "rejected", note: "Logo ilegível",
    });
    expect(await screen.findByText("Vídeo reprovado.")).toBeInTheDocument();
  });

  it.each([
    ["sem recibo", null],
    ["resposta de listagem", workspace],
    ["outro vídeo", { ...file, id: org.id, reviewStatus: "rejected", reviewNote: "Revisar" }],
    ["outra versão", { ...file, version: "b".repeat(64), reviewStatus: "rejected", reviewNote: "Revisar" }],
    ["decisão contrária", { ...file, reviewStatus: "approved", reviewNote: "Revisar" }],
    ["motivo ausente", { ...file, reviewStatus: "rejected", reviewNote: null }],
  ] as const)("preserva o motivo e não confirma uma revisão com %s", async (_nome, recibo) => {
    const fetchMock = vi.fn(async () => Response.json({ data: workspace }))
      .mockResolvedValueOnce(Response.json({ data: recibo }));
    vi.stubGlobal("fetch", fetchMock);
    renderLibrary();
    fireEvent.click(screen.getByRole("button", { name: "Assistir e revisar" }));
    const motivo = screen.getByLabelText("Motivo da reprovação");
    fireEvent.change(motivo, { target: { value: "Revisar" } });
    const reprovar = screen.getByRole("button", { name: "Reprovar vídeo" });
    fireEvent.click(reprovar);
    fireEvent.click(reprovar);
    expect(await screen.findByRole("alert")).toHaveTextContent("Confira o status do vídeo antes de tentar novamente.");
    expect(motivo).toHaveValue("Revisar");
    expect(screen.queryByText("Vídeo reprovado.")).toBeNull();
    expect(reprovar).toBeDisabled();
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("permite aprovar uma versão já assistida no Drive e exige o recibo correspondente", async () => {
    const aprovado: MarketingDriveFile = { ...file, reviewStatus: "approved" };
    const fetchMock = vi.fn(async () => Response.json({ data: { ...workspace, files: [aprovado] } }))
      .mockResolvedValueOnce(Response.json({ data: aprovado }));
    vi.stubGlobal("fetch", fetchMock);
    renderLibrary();
    fireEvent.click(screen.getByRole("button", { name: "Assistir e revisar" }));
    fireEvent.click(screen.getByRole("button", { name: "Aprovar vídeo" }));
    expect(await screen.findByText("Vídeo aprovado.")).toBeInTheDocument();
    const [, request] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(JSON.parse(String(request.body))).toEqual({
      action: "review", organizationId: org.id, assetId: file.id, version: file.version, decision: "approved",
    });
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("mantém o motivo e impede reenvio se a gravação e a reconciliação falharem", async () => {
    const fetchMock = vi.fn(async () => Response.json({ data: workspace }))
      .mockResolvedValueOnce(Response.json({ error: { message: "Conexão interrompida." } }, { status: 503 }))
      .mockResolvedValueOnce(Response.json({ data: null }));
    vi.stubGlobal("fetch", fetchMock);
    renderLibrary();
    fireEvent.click(screen.getByRole("button", { name: "Assistir e revisar" }));
    const motivo = screen.getByLabelText("Motivo da reprovação");
    fireEvent.change(motivo, { target: { value: "Corrigir" } });
    fireEvent.click(screen.getByRole("button", { name: "Reprovar vídeo" }));
    expect(await screen.findByText(/Revisão não confirmada/)).toBeVisible();
    expect(motivo).toHaveValue("Corrigir");
    expect(screen.getByRole("button", { name: "Aprovar vídeo" })).toBeDisabled();
    fireEvent.keyDown(screen.getByRole("dialog"), { key: "Escape" });
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(screen.getByText("Falha ao consultar a biblioteca do Drive.")).toBeVisible();
    expect(screen.getByRole("button", { name: "Assistir e revisar" })).toBeDisabled();
    fireEvent.click(screen.getByRole("button", { name: "Atualizar status" }));
    await waitFor(() => expect(screen.getByRole("button", { name: "Assistir e revisar" })).toBeEnabled());
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  it("exibe a recusa explícita da API e permite corrigir o motivo", async () => {
    const fetchMock = vi.fn(async () => Response.json({ data: workspace }))
      .mockResolvedValueOnce(Response.json({ error: { message: "Revise o texto." } }, { status: 422 }));
    vi.stubGlobal("fetch", fetchMock);
    renderLibrary();
    fireEvent.click(screen.getByRole("button", { name: "Assistir e revisar" }));
    const motivo = screen.getByLabelText("Motivo da reprovação");
    fireEvent.change(motivo, { target: { value: "Corrigir" } });
    fireEvent.click(screen.getByRole("button", { name: "Reprovar vídeo" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Revise o texto.");
    expect(motivo).toHaveValue("Corrigir");
    await waitFor(() => expect(screen.getByRole("button", { name: "Reprovar vídeo" })).toBeEnabled());
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("não oferece aprovação da prévia que falhou", () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    renderLibrary();
    fireEvent.click(screen.getByRole("button", { name: "Assistir e revisar" }));
    fireEvent.error(document.querySelector("video")!);
    expect(screen.getByRole("button", { name: "Aprovar vídeo" })).toBeDisabled();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("permite abrir uma postagem a partir de um vídeo aprovado", () => {
    renderLibrary({ ...workspace, files: [{ ...file, reviewStatus: "approved" }] });
    fireEvent.click(screen.getByRole("button", { name: "Assistir e revisar" }));
    expect(screen.getByRole("link", { name: "Criar postagem com esta mídia" })).toHaveAttribute(
      "href", `/app/marketing/postagens?modo=nova&midia=${file.id}&versao=${file.version}`,
    );
    expect(screen.queryByRole("button", { name: "Aprovar vídeo" })).toBeNull();
  });
});
