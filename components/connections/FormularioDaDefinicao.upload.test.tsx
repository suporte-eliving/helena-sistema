import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { toast } from "sonner";
import {
  CODIGO_ORG_DIVERGENTE,
  definirOrgDaAba,
  HEADER_ORG_DA_ABA,
} from "@/lib/auth/org-da-aba";
import { FormularioDaDefinicao } from "./FormularioDaDefinicao";

vi.mock("sonner", () => ({ toast: { error: vi.fn() } }));
vi.mock("@/hooks/i18n/useT", () => ({ useT: () => (texto: string) => texto }));
vi.mock("@/hooks/auth/AuthProvider", () => ({ useLocaleDaOrgAtiva: () => "pt-BR" }));
vi.mock("@/hooks/contacts/useTelefoneExemplo", () => ({ useTelefoneExemplo: () => "" }));

const parceiro = "/api/v1/channels/partner/templates/media";
const direto = "/api/v1/channels/templates/media";
const url = "https://arquivos.invalid/imagem-de-teste.png";
const resposta = (org: string) => Response.json({ data: { url, path: org + "/templates/foto.png" } });
const recusa = () => Response.json({ error: { code: CODIGO_ORG_DIVERGENTE } }, { status: 409 });
const contexto = (orgId: string) => definirOrgDaAba({ orgId, nome: orgId, idioma: "pt-BR" });
const transporte = vi.fn<typeof fetch>();
const enviar = vi.fn();

beforeEach(() => {
  vi.clearAllMocks();
  transporte.mockReset();
  vi.stubGlobal("fetch", transporte);
  contexto("org-a");
});

afterEach(() => {
  cleanup();
  definirOrgDaAba(null);
  vi.unstubAllGlobals();
});

function montar(rotaDeMidia?: string) {
  render(<FormularioDaDefinicao rotaDeMidia={rotaDeMidia} onEnviar={enviar} />);
  fireEvent.change(screen.getByLabelText("Nome do modelo"), { target: { value: "aviso_teste" } });
  fireEvent.change(screen.getByLabelText("Conteúdo"), { target: { value: "Texto preservado" } });
  const campo = screen.getByLabelText("Imagem do cabeçalho");
  return {
    campo,
    escolher: () => {
      const file = new File(["imagem-simulada"], "foto.png", { type: "image/png" });
      fireEvent.change(campo, { target: { files: [file] } });
    },
    revisar: screen.getByRole("button", { name: "Enviar para revisão" }),
  };
}

describe("imagem do modelo na empresa de origem", () => {
  it.each([parceiro, direto])("associa o arquivo e libera a revisão após o recibo em %s", async (rota) => {
    transporte.mockResolvedValueOnce(resposta("org-a"));
    const { escolher, revisar } = montar(rota === parceiro ? undefined : rota);
    escolher();
    await screen.findByText("Trocar imagem");
    expect(transporte).toHaveBeenCalledTimes(1);
    const [destino, init] = transporte.mock.calls[0]!;
    expect(destino).toBe(rota);
    expect(init).toMatchObject({ method: "POST", redirect: "manual", credentials: "same-origin" });
    const headers = new Headers(init?.headers);
    expect(headers.get(HEADER_ORG_DA_ABA)).toBe("org-a");
    expect(headers.has("content-type")).toBe(false);
    expect((init?.body as FormData).get("file")).toBeInstanceOf(File);
    fireEvent.click(revisar);
    expect(enviar).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(enviar.mock.calls[0])).toContain(url);
  });

  it.each([parceiro, direto])("a sessão mudou em outra aba e não se repete o envio em %s", async (rota) => {
    transporte.mockResolvedValueOnce(recusa());
    const { escolher, revisar, campo } = montar(rota);
    escolher();
    expect((await screen.findByRole("alert")).textContent).toContain("organização diferente");
    expect(screen.getByRole("button", { name: "Recarregar a página" })).toBeEnabled();
    expect(screen.getByLabelText("Conteúdo")).toHaveValue("Texto preservado");
    expect(campo).toBeDisabled();
    expect(revisar).toBeDisabled();
    fireEvent.click(revisar);
    expect(enviar).not.toHaveBeenCalled();
    expect(transporte).toHaveBeenCalledTimes(1);
  });

  it("não assume a empresa que entrou enquanto o seletor de arquivos estava aberto", () => {
    const { escolher, revisar } = montar();
    contexto("org-b");
    escolher();
    expect(screen.getByRole("alert").textContent).toContain("organização diferente");
    expect(transporte).not.toHaveBeenCalled();
    expect(revisar).toBeDisabled();
  });

  it("sem organização ativa não envia um arquivo sem contexto", () => {
    definirOrgDaAba(null);
    montar().escolher();
    expect(transporte).not.toHaveBeenCalled();
    expect(toast.error).toHaveBeenCalledWith("Sem organização ativa.");
  });

  it.each(["//exemplo.invalid/midia", direto + "?outro=1", parceiro + "/../outra"])(
    "não manda o formulário ou o identificador para %s",
    (destino) => {
      montar(destino).escolher();
      expect(transporte).not.toHaveBeenCalled();
      expect(toast.error).toHaveBeenCalledWith("Não consegui subir a imagem.");
    },
  );

  it("bloqueia o envio paralelo e não aceita uma resposta após a troca", async () => {
    let concluir!: (r: Response) => void;
    transporte.mockImplementationOnce(() => new Promise((resolve) => { concluir = resolve; }));
    const { escolher, revisar } = montar();
    escolher();
    escolher();
    expect(revisar).toBeDisabled();
    fireEvent.click(revisar);
    expect(transporte).toHaveBeenCalledTimes(1);
    contexto("org-b");
    concluir(resposta("org-a"));
    await screen.findByRole("alert");
    expect(screen.queryByText("Trocar imagem")).toBeNull();
    expect(enviar).not.toHaveBeenCalled();
  });

  it("não usa um recibo sem o caminho da empresa, permite escolher de novo após falha comum", async () => {
    transporte.mockResolvedValueOnce(resposta("org-b")).mockResolvedValueOnce(resposta("org-a"));
    const { escolher } = montar();
    escolher();
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith("Não consegui subir a imagem."));
    expect(screen.queryByText("Trocar imagem")).toBeNull();
    expect(transporte).toHaveBeenCalledTimes(1);
    escolher();
    await screen.findByText("Trocar imagem");
    expect(transporte).toHaveBeenCalledTimes(2);
  });

  it("uma queda do transporte ou um erro de formato não apaga o texto nem repete a operação", async () => {
    transporte.mockRejectedValueOnce(new Error("indisponível")).mockResolvedValueOnce(
      Response.json({ error: { message: "Formato inválido" } }, { status: 415 }),
    );
    const { escolher, campo } = montar();
    escolher();
    await waitFor(() => expect(campo).toBeEnabled());
    expect(transporte).toHaveBeenCalledTimes(1);
    expect(toast.error).toHaveBeenCalledWith("Não consegui subir a imagem.");
    escolher();
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith("Formato inválido"));
    expect(screen.getByLabelText("Conteúdo")).toHaveValue("Texto preservado");
    expect(transporte).toHaveBeenCalledTimes(2);
    expect(enviar).not.toHaveBeenCalled();
  });
});
