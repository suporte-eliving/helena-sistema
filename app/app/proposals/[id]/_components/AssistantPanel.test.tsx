// app/app/proposals/[id]/_components/AssistantPanel.test.tsx
import { describe, expect, it, vi, beforeEach } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";

import { AssistantPanel } from "./AssistantPanel";

const get = vi.hoisted(() => vi.fn());
const post = vi.hoisted(() => vi.fn());
vi.mock("@/lib/api/client", () => ({ apiClient: { get, post, patch: vi.fn() } }));
vi.mock("@/hooks/i18n/useT", () => ({ useT: () => (chave: string) => chave }));
vi.mock("@/components/feedback/ApiErrorToast", () => ({ showApiError: vi.fn() }));

describe("AssistantPanel — disponibilidade antes do clique (N5)", () => {
  beforeEach(() => {
    get.mockReset();
    get.mockResolvedValue({ data: { disponivel: true, motivo: null } });
  });

  it("orçamento estourado: campo nasce DESABILITADO com o motivo, antes de qualquer clique", async () => {
    get.mockResolvedValue({
      data: { disponivel: false, motivo: "O orçamento mensal de IA desta organização foi atingido." },
    });
    render(<AssistantPanel propostaId="prop-1" revision={1} onAplicado={vi.fn()} />);
    await waitFor(() =>
      expect(get).toHaveBeenCalledWith("/api/v1/proposals/prop-1/assistant/disponibilidade"),
    );
    const campo = screen.getByPlaceholderText(/baixa 10%/i);
    expect(campo).toBeDisabled();
    expect(screen.getByText(/orçamento mensal de IA desta organização foi atingido/i)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /^gerar$/i })).toBeDisabled();
  });

  it("orçamento disponível: campo habilitado, sem motivo", async () => {
    render(<AssistantPanel propostaId="prop-1" revision={1} onAplicado={vi.fn()} />);
    await waitFor(() =>
      expect(get).toHaveBeenCalledWith("/api/v1/proposals/prop-1/assistant/disponibilidade"),
    );
    expect(screen.getByPlaceholderText(/baixa 10%/i)).toBeEnabled();
  });
});

describe("AssistantPanel — prévia de mudanças (M4)", () => {
  beforeEach(() => {
    get.mockReset();
    post.mockReset();
    get.mockResolvedValue({ data: { disponivel: true, motivo: null } });
  });

  it("mostra editar_briefing na prévia, com 'de' null virando '(sem valor)'", async () => {
    post.mockResolvedValue({
      data: {
        disponivel: true,
        motivo: null,
        nao_entendido: null,
        revision: 1,
        mudancas: [{ tipo: "editar_briefing", campo: "project.name", de: null, para: "Site Catálogo" }],
      },
    });
    render(<AssistantPanel propostaId="prop-1" revision={1} onAplicado={vi.fn()} />);
    await waitFor(() => expect(screen.getByPlaceholderText(/baixa 10%/i)).toBeEnabled());

    fireEvent.change(screen.getByPlaceholderText(/baixa 10%/i), { target: { value: "preenche o briefing" } });
    fireEvent.click(screen.getByRole("button", { name: /^gerar$/i }));

    await waitFor(() => expect(screen.getByText(/project.name/)).toBeInTheDocument());
    expect(screen.getByText(/\(sem valor\)/)).toBeInTheDocument();
    expect(screen.getByText(/Site Catálogo/)).toBeInTheDocument();
  });
});

describe("AssistantPanel — consistência da proposta", () => {
  const sugestao = {
    disponivel: true,
    motivo: null,
    nao_entendido: null,
    revision: 2,
    mudancas: [{ tipo: "editar_proposta", campo: "titulo", de: "A", para: "B" }],
  };
  beforeEach(() => {
    get.mockReset().mockResolvedValue({ data: { disponivel: true, motivo: null } });
    post.mockReset().mockResolvedValueOnce({ data: sugestao });
  });

  const gerar = async () => {
    fireEvent.change(screen.getByLabelText("Assistente"), { target: { value: "Troque o título" } });
    fireEvent.click(screen.getByRole("button", { name: "Gerar" }));
  };

  it("recusa a prévia gerada sobre outra revisão mesmo quando ela chega depois do carregamento", async () => {
    const recarregar = vi.fn();
    render(<AssistantPanel propostaId="prop-1" revision={3} onAplicado={vi.fn()} onRecarregar={recarregar} />);
    await gerar();
    expect(await screen.findByRole("alert")).toHaveTextContent(/proposta mudou/i);
    expect(screen.queryByRole("button", { name: "Aplicar" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Recarregar" }));
    expect(recarregar).toHaveBeenCalledOnce();
    expect(post).toHaveBeenCalledTimes(1);
  });

  it("a edição da instrução descarta a prévia anterior", async () => {
    render(<AssistantPanel propostaId="prop-1" revision={2} onAplicado={vi.fn()} />);
    await gerar();
    await screen.findByRole("button", { name: "Aplicar" });
    fireEvent.change(screen.getByLabelText("Assistente"), { target: { value: "Troque a condição" } });
    expect(screen.queryByRole("button", { name: "Aplicar" })).toBeNull();
    expect(post).toHaveBeenCalledTimes(1);
  });

  it.each([["prop-2", 2], ["prop-1", 3]] as const)("bloqueia a sugestão ao mudar de proposta ou revisão para %s e %s", async (propostaId, revision) => {
    const props = { propostaId: "prop-1", revision: 2, onAplicado: vi.fn() };
    const { rerender } = render(<AssistantPanel {...props} />);
    await gerar();
    await screen.findByRole("button", { name: "Aplicar" });
    rerender(<AssistantPanel {...props} propostaId={propostaId} revision={revision} />);
    expect(screen.queryByRole("button", { name: "Aplicar" })).toBeNull();
    expect(post).toHaveBeenCalledTimes(1);
  });

  it("trava a edição enquanto aplica uma vez a revisão recebida e propaga o total", async () => {
    const onAplicado = vi.fn();
    const onAplicando = vi.fn();
    let concluir!: () => void;
    post.mockImplementationOnce(() => new Promise((resolve) => {
      concluir = () => resolve({ data: { id: "prop-1", revision: 3, total_cents: 1300 } });
    }));
    render(<AssistantPanel propostaId="prop-1" revision={2} onAplicando={onAplicando} onAplicado={onAplicado} />);
    await gerar();
    fireEvent.click(await screen.findByRole("button", { name: "Aplicar" }));
    expect(screen.getByLabelText("Assistente")).toBeDisabled();
    expect(screen.getByRole("button", { name: "Gerar" })).toBeDisabled();
    expect(onAplicando).toHaveBeenCalledWith(true);
    expect(post).toHaveBeenLastCalledWith("/api/v1/proposals/prop-1/assistant/apply", { revision: 2, mudancas: sugestao.mudancas });
    concluir();
    await waitFor(() => expect(onAplicado).toHaveBeenCalledWith({ revision: 3, total_cents: 1300 }));
    expect(onAplicando).toHaveBeenLastCalledWith(false);
    expect(post).toHaveBeenCalledTimes(2);
  });

  it("uma falha de aplicação não é tratada como conflito nem limpa o pedido", async () => {
    post.mockRejectedValueOnce(new Error("Sem rede"));
    render(<AssistantPanel propostaId="prop-1" revision={2} onAplicado={vi.fn()} />);
    await gerar();
    fireEvent.click(await screen.findByRole("button", { name: "Aplicar" }));
    expect(await screen.findByRole("alert")).toHaveTextContent(/não foi possível aplicar/i);
    expect(screen.getByLabelText("Assistente")).toHaveValue("Troque o título");
  });
});
