import { act, fireEvent, render, renderHook, screen, waitFor, within } from "@testing-library/react";
import { renderToString } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { usePendenciaDeGrupos } from "@/hooks/channels/usePendenciaDeGrupos";
import { definirOrgDaAba, HEADER_ORG_DA_ABA } from "@/lib/auth/org-da-aba";
import { GruposSheet } from "./GruposSheet";

// Node e jsdom podem expor implementações diferentes de Storage.
const prototipoDaSessao = () => Object.getPrototypeOf(window.sessionStorage) as Storage;
const fetchMock = vi.fn();
beforeEach(() => {
  fetchMock.mockReset();
  vi.stubGlobal("fetch", fetchMock);
});
const resposta = (data: unknown, status = 200) =>
  Promise.resolve(
    new Response(JSON.stringify(status < 400 ? { data } : { error: data }), { status }),
  );

describe("Conferência das importações de grupos", () => {
  it("hidrata o mesmo HTML do servidor e só então lê a pendência da sessão", async () => {
    const chave = "grupos:conferir:empresa:hidratacao";
    sessionStorage.setItem(chave, "1");
    const leitura = vi.spyOn(prototipoDaSessao(), "getItem");
    const container = document.createElement("div");
    function Estado() {
      const { pendenteRevisao } = usePendenciaDeGrupos("empresa", "hidratacao");
      return <span>{pendenteRevisao ? "pendente" : "livre"}</span>;
    }
    try {
      container.innerHTML = renderToString(<Estado />);
      expect(container.textContent).toBe("livre");
      expect(leitura).not.toHaveBeenCalledWith(chave);
      const recuperou = vi.fn();
      const tela = render(<Estado />, { container, hydrate: true, onRecoverableError: recuperou });
      await waitFor(() => expect(container.textContent).toBe("pendente"));
      expect(recuperou).not.toHaveBeenCalled();
      tela.unmount();
    } finally {
      leitura.mockRestore();
      sessionStorage.removeItem(chave);
    }
  });

  it("notifica a mesma aba, impede uma segunda reserva e reflete mudanças de sessão", () => {
    const chave = "grupos:conferir:empresa:duplo";
    const primeira = renderHook(() => usePendenciaDeGrupos("empresa", "duplo"));
    const outra = renderHook(() => usePendenciaDeGrupos("empresa", "duplo"));
    const confirmarDepois = outra.result.current.iniciarImportacao;
    act(() => {
      expect(primeira.result.current.iniciarImportacao()).toBe(true);
      expect(confirmarDepois()).toBe(false);
    });
    expect(outra.result.current.pendenteRevisao).toBe(true);
    expect(sessionStorage.getItem(chave)).toBe("1");
    act(() => outra.result.current.liberarRevisao());
    expect(primeira.result.current.pendenteRevisao).toBe(false);
    act(() => {
      sessionStorage.setItem(chave, "1");
      window.dispatchEvent(new StorageEvent("storage", { key: chave, newValue: "1" }));
    });
    expect(primeira.result.current.pendenteRevisao).toBe(true);
    act(() => {
      sessionStorage.removeItem(chave);
      window.dispatchEvent(new StorageEvent("storage", { key: null }));
    });
    expect(outra.result.current.pendenteRevisao).toBe(false);
  });

  it("isola empresa e canal mesmo ao reabrir o painel sem permissão para gravar", () => {
    const escrita = vi.spyOn(prototipoDaSessao(), "setItem").mockImplementation(() => {
      throw new Error("armazenamento indisponível");
    });
    try {
      const inicio = renderHook(() => usePendenciaDeGrupos("uma", "a"));
      act(() => { expect(inicio.result.current.iniciarImportacao()).toBe(true); });
      expect(escrita).toHaveBeenCalledWith("grupos:conferir:uma:a", "1");
      expect(sessionStorage.getItem("grupos:conferir:uma:a")).toBeNull();
      inicio.unmount();
      const tela = renderHook(({ empresa, canal }) => usePendenciaDeGrupos(empresa, canal), {
        initialProps: { empresa: "uma", canal: "a" },
      });
      expect(tela.result.current.pendenteRevisao).toBe(true);
      tela.rerender({ empresa: "outra", canal: "a" });
      expect(tela.result.current.pendenteRevisao).toBe(false);
      tela.rerender({ empresa: "uma", canal: "b" });
      expect(tela.result.current.pendenteRevisao).toBe(false);
      tela.rerender({ empresa: "uma", canal: "a" });
      expect(tela.result.current.pendenteRevisao).toBe(true);
      act(() => tela.result.current.liberarRevisao());
      expect(tela.result.current.pendenteRevisao).toBe(false);
    } finally {
      escrita.mockRestore();
    }
  });

  it("respeita a conferência explícita mesmo quando a remoção do item é recusada", () => {
    const chave = "grupos:conferir:empresa:remoção";
    sessionStorage.setItem(chave, "1");
    const remover = vi.spyOn(prototipoDaSessao(), "removeItem").mockImplementation(() => {
      throw new Error("remoção recusada");
    });
    const tela = renderHook(() => usePendenciaDeGrupos("empresa", "remoção"));
    try {
      expect(tela.result.current.pendenteRevisao).toBe(true);
      act(() => tela.result.current.liberarRevisao());
      expect(sessionStorage.getItem(chave)).toBe("1");
      expect(tela.result.current.pendenteRevisao).toBe(false);
    } finally {
      remover.mockRestore();
      act(() => tela.result.current.liberarRevisao());
    }
  });
});

describe("GruposSheet", () => {
  it("lista os grupos com o estado de cada um", async () => {
    fetchMock.mockReturnValueOnce(
      resposta([
        { chatId: "1@g.us", subject: "Cliente A", enabled: true, enabledAt: "2026-09-23T00:00:00Z", presente: true },
        { chatId: "2@g.us", subject: "Família", enabled: false, enabledAt: null, presente: true },
      ]),
    );
    render(<GruposSheet channelId="s1" onClose={() => {}} />);
    expect(await screen.findByText("Cliente A")).toBeInTheDocument();
    expect(screen.getByText("Família")).toBeInTheDocument();
    expect(screen.getByRole("switch", { name: /Cliente A/ })).toBeChecked();
    expect(screen.getByRole("switch", { name: /Família/ })).not.toBeChecked();
  });

  it("ignora a resposta atrasada do número anterior após trocar de canal", async () => {
    let liberar!: (resposta: Response) => void;
    const antiga = new Promise<Response>((resolve) => { liberar = resolve; });
    fetchMock.mockReturnValueOnce(antiga).mockReturnValueOnce(resposta([
      { chatId: "2@g.us", subject: "Canal atual", enabled: true, presente: true },
    ]));
    const painel = render(<GruposSheet channelId="anterior" onClose={() => {}} />);
    painel.rerender(<GruposSheet channelId="atual" onClose={() => {}} />);
    expect(await screen.findByText("Canal atual")).toBeInTheDocument();
    await act(async () => {
      liberar(await resposta([{ chatId: "1@g.us", subject: "Canal anterior", enabled: true, presente: true }]));
    });
    expect(screen.queryByText("Canal anterior")).toBeNull();
    expect(screen.getByText("Canal atual")).toBeInTheDocument();
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("não troca a leitura atual por um erro de uma consulta anterior do mesmo canal", async () => {
    let liberar!: (resposta: Response) => void;
    const antiga = new Promise<Response>((resolve) => { liberar = resolve; });
    fetchMock.mockReturnValueOnce(antiga).mockReturnValueOnce(resposta([
      { chatId: "3@g.us", subject: "Lista nova", enabled: true, presente: true },
    ]));
    render(<GruposSheet channelId="s3" onClose={() => {}} />);
    fireEvent.click(screen.getByRole("button", { name: "Atualizar lista" }));
    expect(await screen.findByText("Lista nova")).toBeInTheDocument();
    await act(async () => { liberar(await resposta({}, 502)); });
    expect(screen.queryByText(/WhatsApp deste número não respondeu/)).toBeNull();
    expect(screen.getByText("Lista nova")).toBeInTheDocument();
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("retira o erro de leitura depois de atualizar com sucesso", async () => {
    fetchMock.mockReturnValueOnce(resposta({}, 502)).mockReturnValueOnce(resposta([
      { chatId: "4@g.us", subject: "Recuperado", enabled: true, presente: true },
    ]));
    render(<GruposSheet channelId="s4" onClose={() => {}} />);
    expect(await screen.findByText(/WhatsApp deste número não respondeu/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Atualizar lista" }));
    expect(await screen.findByText("Recuperado")).toBeInTheDocument();
    expect(screen.queryByText(/WhatsApp deste número não respondeu/)).toBeNull();
  });

  it("ao ligar o primeiro grupo, avisa sobre o volume antes de enviar", async () => {
    fetchMock.mockReturnValueOnce(
      resposta([{ chatId: "2@g.us", subject: "Família", enabled: false, enabledAt: null, presente: true }]),
    );
    render(<GruposSheet channelId="s1" onClose={() => {}} />);
    fireEvent.click(await screen.findByRole("switch", { name: /Família/ }));
    expect(await screen.findByText(/passa a enviar mensagens de todos os grupos/i)).toBeInTheDocument();
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("falha do WhatsApp mantém a chave desligada e mostra o erro", async () => {
    fetchMock
      .mockReturnValueOnce(
        resposta([
          { chatId: "1@g.us", subject: "A", enabled: false, enabledAt: null, presente: true },
          { chatId: "2@g.us", subject: "B", enabled: true, enabledAt: "x", presente: true },
        ]),
      )
      .mockReturnValueOnce(resposta({ code: "filtro_nao_confirmado", message: "x" }, 502));
    render(<GruposSheet channelId="s1" onClose={() => {}} />);
    const chave = await screen.findByRole("switch", { name: /^A/ });
    fireEvent.click(chave);
    await waitFor(() => expect(screen.getByText(/não confirmou/i)).toBeInTheDocument());
    expect(chave).not.toBeChecked();
  });

  it("grupo que o número não integra mais aparece com aviso para desligar", async () => {
    fetchMock.mockReturnValueOnce(
      resposta([
        { chatId: "3@g.us", subject: "Grupo Antigo", enabled: true, enabledAt: "x", presente: false },
      ]),
    );
    render(<GruposSheet channelId="s1" onClose={() => {}} />);
    expect(await screen.findByText("Grupo Antigo")).toBeInTheDocument();
    expect(screen.getByText(/o número saiu deste grupo/i)).toBeInTheDocument();
    expect(screen.getByRole("switch", { name: /Grupo Antigo/ })).toBeChecked();
  });

  it("a lista rola dentro do próprio container, não a folha inteira", async () => {
    fetchMock.mockReturnValueOnce(
      resposta([{ chatId: "1@g.us", subject: "Cliente A", enabled: true, enabledAt: "x", presente: true }]),
    );
    render(<GruposSheet channelId="s1" onClose={() => {}} />);
    const item = await screen.findByText("Cliente A");
    const container = item.closest("ul")?.parentElement;
    expect(container).not.toBeNull();
    expect(container).toHaveClass("overflow-y-auto");
  });

  it("busca filtra a lista por assunto, ignorando maiúsculas e acentos", async () => {
    fetchMock.mockReturnValueOnce(
      resposta([
        { chatId: "1@g.us", subject: "Grupo São Paulo", enabled: false, enabledAt: null, presente: true },
        { chatId: "2@g.us", subject: "Família", enabled: false, enabledAt: null, presente: true },
      ]),
    );
    render(<GruposSheet channelId="s1" onClose={() => {}} />);
    await screen.findByText("Grupo São Paulo");
    const campo = screen.getByPlaceholderText("Buscar grupo");
    fireEvent.change(campo, { target: { value: "grupo sao" } });
    expect(screen.getByText("Grupo São Paulo")).toBeInTheDocument();
    expect(screen.queryByText("Família")).not.toBeInTheDocument();
  });

  it("busca sem correspondência mostra 'Nenhum grupo encontrado'", async () => {
    fetchMock.mockReturnValueOnce(
      resposta([
        { chatId: "1@g.us", subject: "Cliente A", enabled: false, enabledAt: null, presente: true },
      ]),
    );
    render(<GruposSheet channelId="s1" onClose={() => {}} />);
    await screen.findByText("Cliente A");
    fireEvent.change(screen.getByPlaceholderText("Buscar grupo"), {
      target: { value: "não existe" },
    });
    expect(await screen.findByText("Nenhum grupo encontrado")).toBeInTheDocument();
  });

  it("mostra o contador de grupos ligados", async () => {
    fetchMock.mockReturnValueOnce(
      resposta([
        { chatId: "1@g.us", subject: "A", enabled: true, enabledAt: "x", presente: true },
        { chatId: "2@g.us", subject: "B", enabled: false, enabledAt: null, presente: true },
        { chatId: "3@g.us", subject: "C", enabled: true, enabledAt: "x", presente: true },
      ]),
    );
    render(<GruposSheet channelId="s1" onClose={() => {}} />);
    expect(await screen.findByText("2 de 3 ligados")).toBeInTheDocument();
  });

  it("'Desligar todos' fica oculto sem nenhum grupo ligado", async () => {
    fetchMock.mockReturnValueOnce(
      resposta([{ chatId: "1@g.us", subject: "A", enabled: false, enabledAt: null, presente: true }]),
    );
    render(<GruposSheet channelId="s1" onClose={() => {}} />);
    await screen.findByText("A");
    expect(screen.queryByRole("button", { name: "Desligar todos" })).not.toBeInTheDocument();
  });

  it("'Desligar todos' confirma e envia um PUT por grupo, sequencialmente", async () => {
    fetchMock.mockReturnValueOnce(
      resposta([
        { chatId: "1@g.us", subject: "A", enabled: true, enabledAt: "x", presente: true },
        { chatId: "2@g.us", subject: "B", enabled: true, enabledAt: "x", presente: true },
        { chatId: "3@g.us", subject: "C", enabled: false, enabledAt: null, presente: true },
      ]),
    );

    const ordem: string[] = [];
    const estado: { resolver: (() => void) | null } = { resolver: null };
    fetchMock.mockImplementation((url: string, init?: RequestInit) => {
      if (init?.method === "PUT") {
        const body = JSON.parse(String(init.body)) as { group_chat_id: string };
        return new Promise((resolve) => {
          estado.resolver = () => {
            ordem.push(body.group_chat_id);
            resolve(new Response(JSON.stringify({ data: { enabled: false } }), { status: 200 }));
          };
        });
      }
      return resposta([]);
    });

    render(<GruposSheet channelId="s1" onClose={() => {}} />);
    await screen.findByText("A");

    fireEvent.click(screen.getByRole("button", { name: "Desligar todos" }));
    expect(
      await screen.findByText(/vão parar de aparecer no chat/i),
    ).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Desligar todos mesmo assim" }));

    // Só o primeiro PUT deve ter disparado até aqui — a prova de sequencial.
    await waitFor(() => expect(estado.resolver).not.toBeNull());
    const primeiraResolucao = estado.resolver;
    expect(ordem).toEqual([]);

    primeiraResolucao?.();
    await waitFor(() => expect(ordem).toEqual(["1@g.us"]));

    // O segundo PUT só é disparado DEPOIS do primeiro resolver.
    await waitFor(() => expect(estado.resolver).not.toBe(primeiraResolucao));
    fetchMock.mockReturnValueOnce(resposta([]));
    estado.resolver?.();
    await waitFor(() => expect(ordem).toEqual(["1@g.us", "2@g.us"]));
  });

  it("'Ligar todos' fica oculto quando nenhum grupo visível está desligado", async () => {
    fetchMock.mockReturnValueOnce(
      resposta([{ chatId: "1@g.us", subject: "A", enabled: true, enabledAt: "x", presente: true }]),
    );
    render(<GruposSheet channelId="s1" onClose={() => {}} />);
    await screen.findByText("A");
    expect(screen.queryByRole("button", { name: "Ligar todos" })).not.toBeInTheDocument();
  });

  it("o rótulo muda para 'Ligar os N do filtro' quando a busca está ativa", async () => {
    fetchMock.mockReturnValueOnce(
      resposta([
        { chatId: "1@g.us", subject: "Cliente A", enabled: false, enabledAt: null, presente: true },
        { chatId: "2@g.us", subject: "Família", enabled: false, enabledAt: null, presente: true },
      ]),
    );
    render(<GruposSheet channelId="s1" onClose={() => {}} />);
    await screen.findByText("Cliente A");
    expect(screen.getByRole("button", { name: "Ligar todos" })).toBeInTheDocument();

    fireEvent.change(screen.getByPlaceholderText("Buscar grupo"), {
      target: { value: "cliente" },
    });
    expect(screen.queryByRole("button", { name: "Ligar todos" })).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Ligar os 1 do filtro" })).toBeInTheDocument();
  });

  it("'Ligar todos' age só sobre os visíveis desligados — já ligado e filtrado fora ficam de fora", async () => {
    fetchMock.mockReturnValueOnce(
      resposta([
        { chatId: "1@g.us", subject: "Cliente A", enabled: false, enabledAt: null, presente: true },
        { chatId: "2@g.us", subject: "Cliente B", enabled: true, enabledAt: "x", presente: true },
        { chatId: "3@g.us", subject: "Família", enabled: false, enabledAt: null, presente: true },
      ]),
    );
    fetchMock.mockImplementation((url: string, init?: RequestInit) => {
      if (init?.method === "PUT") return resposta({ enabled: true });
      return resposta([
        { chatId: "1@g.us", subject: "Cliente A", enabled: true, enabledAt: "x", presente: true },
        { chatId: "2@g.us", subject: "Cliente B", enabled: true, enabledAt: "x", presente: true },
        { chatId: "3@g.us", subject: "Família", enabled: false, enabledAt: null, presente: true },
      ]);
    });

    render(<GruposSheet channelId="s1" onClose={() => {}} />);
    await screen.findByText("Cliente A");
    fireEvent.change(screen.getByPlaceholderText("Buscar grupo"), {
      target: { value: "cliente" },
    });

    fireEvent.click(screen.getByRole("button", { name: "Ligar os 1 do filtro" }));
    fireEvent.click(await screen.findByRole("button", { name: "Ligar todos mesmo assim" }));

    await waitFor(() => expect(screen.getByText("2 de 3 ligados")).toBeInTheDocument());

    const putsDeLigar = fetchMock.mock.calls.filter(
      (call: unknown[]) => (call[1] as RequestInit | undefined)?.method === "PUT",
    );
    expect(putsDeLigar).toHaveLength(1);
    const corpo = JSON.parse(
      String((putsDeLigar[0]?.[1] as RequestInit | undefined)?.body),
    ) as { group_chat_id: string };
    expect(corpo.group_chat_id).toBe("1@g.us");
  });

  it("confirmação de 'Ligar todos' mostra a contagem e, sem nenhum ligado, também o aviso de volume", async () => {
    fetchMock.mockReturnValueOnce(
      resposta([
        { chatId: "1@g.us", subject: "A", enabled: false, enabledAt: null, presente: true },
        { chatId: "2@g.us", subject: "B", enabled: false, enabledAt: null, presente: true },
      ]),
    );
    render(<GruposSheet channelId="s1" onClose={() => {}} />);
    await screen.findByText("A");
    fireEvent.click(screen.getByRole("button", { name: "Ligar todos" }));

    expect(await screen.findByText(/2 grupos vão ligar e aparecer no chat/i)).toBeInTheDocument();
    expect(
      screen.getByText(/grupos pessoais e de família desta lista também vão aparecer/i),
    ).toBeInTheDocument();
    expect(
      screen.getByText(/passa a enviar mensagens de todos os grupos/i),
    ).toBeInTheDocument();
  });

  it("confirmação de 'Ligar todos' NÃO repete o aviso de volume quando já há grupo ligado", async () => {
    fetchMock.mockReturnValueOnce(
      resposta([
        { chatId: "1@g.us", subject: "A", enabled: false, enabledAt: null, presente: true },
        { chatId: "2@g.us", subject: "B", enabled: true, enabledAt: "x", presente: true },
      ]),
    );
    render(<GruposSheet channelId="s1" onClose={() => {}} />);
    await screen.findByText("A");
    fireEvent.click(screen.getByRole("button", { name: "Ligar todos" }));

    expect(await screen.findByText(/1 grupos vão ligar e aparecer no chat/i)).toBeInTheDocument();
    expect(
      screen.queryByText(/passa a enviar mensagens de todos os grupos/i),
    ).not.toBeInTheDocument();
  });

  it("'Ligar todos' confirma e envia um PUT por grupo, sequencialmente", async () => {
    fetchMock.mockReturnValueOnce(
      resposta([
        { chatId: "1@g.us", subject: "A", enabled: false, enabledAt: null, presente: true },
        { chatId: "2@g.us", subject: "B", enabled: false, enabledAt: null, presente: true },
      ]),
    );

    const ordem: string[] = [];
    const estado: { resolver: (() => void) | null } = { resolver: null };
    fetchMock.mockImplementation((url: string, init?: RequestInit) => {
      if (init?.method === "PUT") {
        const body = JSON.parse(String(init.body)) as { group_chat_id: string };
        return new Promise((resolve) => {
          estado.resolver = () => {
            ordem.push(body.group_chat_id);
            resolve(new Response(JSON.stringify({ data: { enabled: true } }), { status: 200 }));
          };
        });
      }
      return resposta([]);
    });

    render(<GruposSheet channelId="s1" onClose={() => {}} />);
    await screen.findByText("A");

    fireEvent.click(screen.getByRole("button", { name: "Ligar todos" }));
    fireEvent.click(await screen.findByRole("button", { name: "Ligar todos mesmo assim" }));

    // Só o primeiro PUT deve ter disparado até aqui — a prova de sequencial.
    await waitFor(() => expect(estado.resolver).not.toBeNull());
    const primeiraResolucao = estado.resolver;
    expect(ordem).toEqual([]);

    primeiraResolucao?.();
    await waitFor(() => expect(ordem).toEqual(["1@g.us"]));

    // O segundo PUT só é disparado DEPOIS do primeiro resolver.
    await waitFor(() => expect(estado.resolver).not.toBe(primeiraResolucao));
    fetchMock.mockReturnValueOnce(resposta([]));
    estado.resolver?.();
    await waitFor(() => expect(ordem).toEqual(["1@g.us", "2@g.us"]));
  });

  it("'Ligar todos' para no primeiro erro e reporta qual grupo falhou", async () => {
    fetchMock
      .mockReturnValueOnce(
        resposta([
          { chatId: "1@g.us", subject: "A", enabled: false, enabledAt: null, presente: true },
          { chatId: "2@g.us", subject: "B", enabled: false, enabledAt: null, presente: true },
        ]),
      )
      .mockReturnValueOnce(resposta({ code: "filtro_nao_confirmado", message: "x" }, 502))
      .mockReturnValueOnce(
        resposta([
          { chatId: "1@g.us", subject: "A", enabled: false, enabledAt: null, presente: true },
          { chatId: "2@g.us", subject: "B", enabled: false, enabledAt: null, presente: true },
        ]),
      );

    render(<GruposSheet channelId="s1" onClose={() => {}} />);
    await screen.findByText("A");
    fireEvent.click(screen.getByRole("button", { name: "Ligar todos" }));
    fireEvent.click(await screen.findByRole("button", { name: "Ligar todos mesmo assim" }));

    await waitFor(() =>
      expect(screen.getByText(/Falhou em "A" depois de ligar 0/i)).toBeInTheDocument(),
    );
  });

  it("desligar todos para no primeiro erro e reporta qual grupo falhou", async () => {
    fetchMock
      .mockReturnValueOnce(
        resposta([
          { chatId: "1@g.us", subject: "A", enabled: true, enabledAt: "x", presente: true },
          { chatId: "2@g.us", subject: "B", enabled: true, enabledAt: "x", presente: true },
        ]),
      )
      .mockReturnValueOnce(resposta({ code: "filtro_nao_confirmado", message: "x" }, 502))
      .mockReturnValueOnce(
        resposta([
          { chatId: "1@g.us", subject: "A", enabled: false, enabledAt: null, presente: true },
          { chatId: "2@g.us", subject: "B", enabled: true, enabledAt: "x", presente: true },
        ]),
      );

    render(<GruposSheet channelId="s1" onClose={() => {}} />);
    await screen.findByText("A");
    fireEvent.click(screen.getByRole("button", { name: "Desligar todos" }));
    fireEvent.click(await screen.findByRole("button", { name: "Desligar todos mesmo assim" }));

    await waitFor(() =>
      expect(screen.getByText(/Falhou em "A" depois de desligar 0/i)).toBeInTheDocument(),
    );
  });

  // ── #2729 — a chave POR GRUPO "Permitir que a IA responda neste grupo" ────
  //
  // Duas chaves lado a lado sem parecer uma: a de CIMA é quem entra na inbox
  // (e mexe no filtro do WhatsApp — por isso a confirmação de volume), a de
  // BAIXO é só a IA responder. Por isso ela só existe em grupo já LIGADO: em
  // grupo fora da fila não há mensagem nenhuma para a IA responder.
  it("#2729: a chave da IA só existe em grupo LIGADO, e vem no estado do servidor", async () => {
    fetchMock.mockReturnValueOnce(
      resposta([
        { chatId: "1@g.us", subject: "A", enabled: true, enabledAt: "x", presente: true, iaResponde: true },
        { chatId: "2@g.us", subject: "B", enabled: false, enabledAt: null, presente: true, iaResponde: false },
      ]),
    );
    render(<GruposSheet channelId="s1" onClose={() => {}} />);
    await screen.findByText("A");

    const linhaLigado = screen.getByText("A").closest("li")!;
    const linhaDesligado = screen.getByText("B").closest("li")!;
    const chaveLigado = within(linhaLigado).getByRole("switch", {
      name: /Permitir que a IA responda neste grupo/i,
    });
    expect(chaveLigado).toBeChecked();

    expect(
      within(linhaDesligado).queryByRole("switch", { name: /Permitir que a IA responda neste grupo/i }),
    ).not.toBeInTheDocument();

    // A descrição do topo já não promete a calos total da regra antiga.
    expect(screen.getByText(/A IA só responde em grupo quando você liberar/i)).toBeInTheDocument();
  });

  it("#2729: acionar a chave manda { ia_responde } na rota de grupos e não toca no filtro", async () => {
    fetchMock.mockReturnValueOnce(
      resposta([{ chatId: "1@g.us", subject: "A", enabled: true, enabledAt: "x", presente: true, iaResponde: false }]),
    );
    render(<GruposSheet channelId="s1" onClose={() => {}} />);
    await screen.findByText("A");
    const chave = within(screen.getByText("A").closest("li")!).getByRole("switch", {
      name: /Permitir que a IA responda neste grupo/i,
    });
    expect(chave).not.toBeChecked();

    fetchMock.mockImplementation((url: string, init?: RequestInit) => {
      if (init?.method === "PUT") return resposta({ ia_responde: true });
      return resposta([{ chatId: "1@g.us", subject: "A", enabled: true, enabledAt: "x", presente: true, iaResponde: true }]);
    });

    fireEvent.click(chave);
    await waitFor(() => expect(chave).toBeChecked());

    const put = fetchMock.mock.calls.find((call: unknown[]) => (call[1] as RequestInit | undefined)?.method === "PUT");
    expect(put).toBeDefined();
    expect(String(put![0])).toContain("/groups");
    // Nem o endpoint do filtro do WhatsApp, nem o body `enabled` da outra chave.
    expect(String(put![0])).not.toContain("/intake");
    expect(JSON.parse(String((put![1] as RequestInit).body))).toEqual({
      group_chat_id: "1@g.us",
      subject: "A",
      ia_responde: true,
    });
  });

  it("#2729: recusa da rota (grupo fora da fila) mostra o erro e mantém a chave como estava", async () => {
    fetchMock.mockReturnValueOnce(
      resposta([{ chatId: "1@g.us", subject: "A", enabled: true, enabledAt: "x", presente: true, iaResponde: false }]),
    );
    render(<GruposSheet channelId="s1" onClose={() => {}} />);
    await screen.findByText("A");
    const chave = within(screen.getByText("A").closest("li")!).getByRole("switch", {
      name: /Permitir que a IA responda neste grupo/i,
    });

    fetchMock.mockImplementation((url: string, init?: RequestInit) => {
      if (init?.method === "PUT") return resposta({ code: "grupo_desligado", message: "x" }, 409);
      return resposta([{ chatId: "1@g.us", subject: "A", enabled: true, enabledAt: "x", presente: true, iaResponde: false }]);
    });

    fireEvent.click(chave);
    expect(await screen.findByText(/Não foi possível salvar/i)).toBeInTheDocument();
    expect(chave).not.toBeChecked();
  });

  it("extrai contatos de um grupo para o CRM em múltiplos lotes e mostra o resumo", async () => {
    fetchMock
      .mockReturnValueOnce(
        resposta([
          {
            chatId: "1@g.us",
            subject: "Domingou",
            enabled: false,
            enabledAt: null,
            presente: true,
            participantsCount: 350,
            phonesAvailableCount: 350,
          },
        ]),
      )
      .mockReturnValueOnce(
        resposta({
          modo: "importar",
          resumo: {
            grupos_processados: 1,
            total_participantes: 350,
            com_telefone: 350,
            sem_telefone: 0,
            proprio_numero: 0,
            duplicados_no_lote: 0,
            importados: 300,
            atualizados_com_tag: 0,
            ja_existentes: 0,
            ignorados_lgpd: 0,
            erros: 0,
            truncado: true,
            proximo_offset: 300,
            tags_aplicadas: ["grupo-domingou"],
          },
        }),
      )
      .mockReturnValueOnce(
        resposta({
          modo: "importar",
          resumo: {
            grupos_processados: 1,
            total_participantes: 350,
            com_telefone: 350,
            sem_telefone: 0,
            proprio_numero: 0,
            duplicados_no_lote: 0,
            importados: 50,
            atualizados_com_tag: 0,
            ja_existentes: 0,
            ignorados_lgpd: 0,
            erros: 0,
            truncado: false,
            proximo_offset: null,
            tags_aplicadas: ["grupo-domingou"],
          },
        }),
      );

    render(<GruposSheet channelId="s1" onClose={() => {}} />);
    expect(await screen.findByText(/350 com telefone · 350 membros/i)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Importar CRM" }));
    expect(fetchMock).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole("button", { name: "Confirmar importação" }));

    expect(await screen.findByText(/350 novos contatos/i)).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Ver contatos no CRM" })).toHaveAttribute("href", "/app/contacts");
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  it.each(["interrupção", "sem recibo", "lote sem avanço", "erros", "sem contagem"] as const)(
    "não repete importação após %s até conferência do operador",
    async (caso) => {
      fetchMock.mockReturnValueOnce(resposta([
        { chatId: "1@g.us", subject: "Clientes", enabled: false, presente: true },
      ]));
      if (caso === "interrupção") fetchMock.mockRejectedValueOnce(new Error("desconectado"));
      else fetchMock.mockReturnValueOnce(resposta(caso === "sem recibo" ? {} : {
        modo: "importar", resumo: {
          grupos_processados: 1, total_participantes: 1, com_telefone: 1,
          sem_telefone: caso === "sem contagem" ? undefined : 0,
          proprio_numero: 0, duplicados_no_lote: 0, importados: caso === "sem contagem" ? 1 : 0, atualizados_com_tag: 0,
          ja_existentes: 0, ignorados_lgpd: 0, erros: caso === "erros" ? 1 : 0,
          truncado: caso === "lote sem avanço", proximo_offset: caso === "lote sem avanço" ? 0 : null,
          tags_aplicadas: [],
        },
      }));
      render(<GruposSheet channelId="s1" onClose={() => {}} />);
      const importar = await screen.findByRole("button", { name: "Importar CRM" });
      fireEvent.click(importar);
      const confirmar = screen.getByRole("button", { name: "Confirmar importação" });
      fireEvent.click(confirmar);
      fireEvent.click(confirmar);
      expect(await screen.findByText(/Confira os contatos antes de tentar novamente/)).toBeInTheDocument();
      expect(importar).toBeDisabled();
      fireEvent.click(importar);
      expect(fetchMock).toHaveBeenCalledTimes(2);
      expect(screen.queryByText(/Extração concluída/)).toBeNull();
      fireEvent.click(screen.getByRole("button", { name: "Conferi os contatos" }));
      expect(importar).toBeEnabled();
      expect(fetchMock).toHaveBeenCalledTimes(2);
    },
  );

  it("baixa apenas o CSV confirmado e mostra o número de linhas permitidas", async () => {
    fetchMock.mockReturnValueOnce(resposta([
      { chatId: "1@g.us", subject: "Clientes", enabled: false, presente: true },
    ])).mockReturnValueOnce(resposta({
      modo: "csv", csv: "name,phone_number\nFictício,+5500000000000", filename: "lista.csv",
      resumo: {
        grupos_processados: 1, total_participantes: 3, com_telefone: 2, sem_telefone: 1,
        proprio_numero: 0, duplicados_no_lote: 0, importados: 0, atualizados_com_tag: 0,
        ja_existentes: 0, ignorados_lgpd: 1, erros: 0, truncado: false, proximo_offset: null,
        tags_aplicadas: ["clientes"],
      },
    }));
    const baixar = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});
    try {
      render(<GruposSheet channelId="s1" onClose={() => {}} />);
      fireEvent.click(await screen.findByRole("button", { name: "Baixar CSV" }));
      expect(baixar).not.toHaveBeenCalled();
      fireEvent.click(screen.getByRole("button", { name: "Confirmar download" }));
      expect(await screen.findByText(/^CSV baixado com 1 contato$/)).toBeInTheDocument();
      expect(screen.getByText(/1 sem telefone visível/)).toBeInTheDocument();
      expect(baixar).toHaveBeenCalledTimes(1);
      expect(fetchMock).toHaveBeenCalledTimes(2);
      expect(JSON.parse(fetchMock.mock.calls[1]?.[1].body)).toMatchObject({ modo: "csv", group_chat_ids: ["1@g.us"] });
    } finally {
      baixar.mockRestore();
    }
  });

  it("não transporta uma confirmação aberta para outro canal", async () => {
    const lista = [{ chatId: "1@g.us", subject: "Clientes", enabled: false, presente: true }];
    fetchMock.mockReturnValueOnce(resposta(lista)).mockReturnValueOnce(resposta([]));
    const painel = render(<GruposSheet channelId="antes" onClose={() => {}} />);
    fireEvent.click(await screen.findByRole("button", { name: "Importar CRM" }));
    const confirmar = screen.getByRole("button", { name: "Confirmar importação" });
    painel.rerender(<GruposSheet channelId="depois" onClose={() => {}} />);
    expect(screen.queryByRole("alertdialog")).toBeNull();
    expect(screen.queryByText("Clientes")).toBeNull();
    fireEvent.click(confirmar);
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));
    expect(fetchMock.mock.calls).toEqual([
      ["/api/v1/channel-sessions/antes/groups", { cache: "no-store", redirect: "manual", headers: {} }],
      ["/api/v1/channel-sessions/depois/groups", { cache: "no-store", redirect: "manual", headers: {} }],
    ]);
  });

  it("mantém a exigência de conferência ao reabrir o painel após erro de rede", async () => {
    const lista = [{ chatId: "1@g.us", subject: "Clientes", enabled: false, presente: true }];
    fetchMock.mockReturnValueOnce(resposta(lista)).mockRejectedValueOnce(new Error("interrompido"))
      .mockReturnValueOnce(resposta(lista));
    const painel = render(<GruposSheet channelId="s2" onClose={() => {}} />);
    fireEvent.click(await screen.findByRole("button", { name: "Importar CRM" }));
    fireEvent.click(screen.getByRole("button", { name: "Confirmar importação" }));
    expect(await screen.findByRole("button", { name: "Conferi os contatos" })).toBeInTheDocument();
    painel.unmount();
    render(<GruposSheet channelId="s2" onClose={() => {}} />);
    expect(await screen.findByRole("button", { name: "Importar CRM" })).toBeDisabled();
    expect(fetchMock).toHaveBeenCalledTimes(3);
    fireEvent.click(screen.getByRole("button", { name: "Conferi os contatos" }));
  });

  it("não baixa CSV nem importa sem confirmação explícita para o grupo escolhido", async () => {
    fetchMock.mockReturnValueOnce(resposta([
      { chatId: "1@g.us", subject: "Clientes", enabled: false, presente: true },
    ]));
    render(<GruposSheet channelId="s1" onClose={() => {}} />);
    fireEvent.click(await screen.findByRole("button", { name: "Baixar CSV" }));
    const alerta = within(screen.getByRole("alertdialog"));
    expect(alerta.getByText(/Clientes/)).toBeInTheDocument();
    fireEvent.click(alerta.getByRole("button", { name: "Cancelar" }));
    expect(screen.queryByRole("alertdialog")).toBeNull();
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});

describe("empresa e confirmação das chaves de grupos", () => {
  const grupo = { chatId: "1@g.us", subject: "Teste", enabled: true, presente: true, iaResponde: false };
  const outro = { ...grupo, chatId: "2@g.us", subject: "Outro" };
  const puts = () => fetchMock.mock.calls.filter((c) => c[1]?.method === "PUT");
  const empresa = (orgId: string) => definirOrgDaAba({ orgId, nome: "Demonstração", idioma: "pt-BR" });

  beforeEach(() => { empresa("empresa-a"); });
  afterEach(() => { definirOrgDaAba(null); });

  it("carimba a leitura e a gravação, confirma o retorno e não repete um clique em curso", async () => {
    let concluir!: (r: Response) => void;
    fetchMock.mockReturnValueOnce(resposta([grupo]))
      .mockReturnValueOnce(new Promise<Response>((resolve) => { concluir = resolve; }));
    render(<GruposSheet channelId="numero" onClose={() => {}} />);
    const chave = await screen.findByRole("switch", { name: "Teste" });
    fireEvent.click(chave);
    expect(chave).toBeDisabled();
    fireEvent.click(chave);
    expect(puts()).toHaveLength(1);
    for (const [, init] of fetchMock.mock.calls) {
      expect(new Headers(init.headers).get(HEADER_ORG_DA_ABA)).toBe("empresa-a");
      expect(init.redirect).toBe("manual");
    }
    await act(async () => { concluir(await resposta({ enabled: false })); });
    expect(chave).not.toBeChecked();
    expect(chave).toBeEnabled();
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it.each(["leitura", "gravação"])("em recusa da empresa na %s, esconde a lista e oferece recarga", async (etapa) => {
    if (etapa === "gravação") fetchMock.mockReturnValueOnce(resposta([grupo]));
    fetchMock.mockReturnValueOnce(resposta({ code: "org_divergente" }, 409));
    render(<GruposSheet channelId="numero" onClose={() => {}} />);
    if (etapa === "gravação") fireEvent.click(await screen.findByRole("switch", { name: "Teste" }));
    expect(await screen.findByRole("button", { name: "Recarregar a página" })).toBeEnabled();
    expect(screen.queryByText("Teste")).toBeNull();
    expect(fetchMock).toHaveBeenCalledTimes(etapa === "gravação" ? 2 : 1);
  });

  it("não manda o PUT com a empresa alterada depois da leitura", async () => {
    fetchMock.mockReturnValueOnce(resposta([grupo]));
    render(<GruposSheet channelId="numero" onClose={() => {}} />);
    const chave = await screen.findByRole("switch", { name: "Teste" });
    empresa("empresa-b");
    fireEvent.click(chave);
    expect(await screen.findByRole("button", { name: "Recarregar a página" })).toBeEnabled();
    expect(puts()).toHaveLength(0);
  });

  it.each(["rede", "sem recibo", "valor contrário", "502 genérico"])("na dúvida (%s), relê sem repetir PUT", async (causa) => {
    fetchMock.mockReturnValueOnce(resposta([grupo]));
    if (causa === "rede") fetchMock.mockRejectedValueOnce(new TypeError("sem resposta"));
    if (causa === "sem recibo") fetchMock.mockReturnValueOnce(resposta({}));
    if (causa === "valor contrário") fetchMock.mockReturnValueOnce(resposta({ enabled: true }));
    if (causa === "502 genérico") fetchMock.mockReturnValueOnce(resposta({ code: "channel_unavailable" }, 502));
    fetchMock.mockReturnValueOnce(resposta([{ ...grupo, enabled: false }]));
    render(<GruposSheet channelId="numero" onClose={() => {}} />);
    fireEvent.click(await screen.findByRole("switch", { name: "Teste" }));
    expect(await screen.findByText(/Não foi possível confirmar o salvamento/)).toBeVisible();
    expect(screen.queryByText(/Nada foi alterado/)).toBeNull();
    expect(screen.getByRole("switch", { name: "Teste" })).not.toBeChecked();
    expect(screen.getByRole("switch", { name: "Teste" })).toBeEnabled();
    expect(puts()).toHaveLength(1);
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  it("um recibo da outra chave não confirma a IA e uma releitura indisponível exige atualização", async () => {
    fetchMock.mockReturnValueOnce(resposta([grupo]))
      .mockReturnValueOnce(resposta({ enabled: true }))
      .mockRejectedValueOnce(new TypeError("sem resposta"))
      .mockReturnValueOnce(resposta([{ ...grupo, iaResponde: true }]));
    render(<GruposSheet channelId="numero" onClose={() => {}} />);
    const nome = /Permitir que a IA responda neste grupo/i;
    fireEvent.click(await screen.findByRole("switch", { name: nome }));
    expect(await screen.findByText(/Não foi possível confirmar o salvamento/)).toBeVisible();
    expect(screen.queryByRole("switch", { name: nome })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Atualizar lista" }));
    expect(await screen.findByRole("switch", { name: nome })).toBeChecked();
    expect(puts()).toHaveLength(1);
    expect(fetchMock).toHaveBeenCalledTimes(4);
  });

  it("para no primeiro recibo errado do lote, conta somente confirmações e relê uma vez", async () => {
    const lista = [grupo, outro, { ...grupo, chatId: "3@g.us", subject: "Último" }];
    fetchMock.mockReturnValueOnce(resposta(lista))
      .mockReturnValueOnce(resposta({ enabled: false }))
      .mockReturnValueOnce(resposta({ ia_responde: false }))
      .mockReturnValueOnce(resposta([{ ...grupo, enabled: false }, outro]));
    render(<GruposSheet channelId="numero" onClose={() => {}} />);
    fireEvent.click(await screen.findByRole("button", { name: "Desligar todos" }));
    fireEvent.click(await screen.findByRole("button", { name: "Desligar todos mesmo assim" }));
    expect(await screen.findByText(/Falhou em "Outro" depois de desligar 1/)).toHaveTextContent(
      /Não foi possível confirmar o salvamento/,
    );
    expect(puts().map((c) => JSON.parse(c[1].body).group_chat_id)).toEqual([grupo.chatId, outro.chatId]);
    expect(fetchMock).toHaveBeenCalledTimes(4);
    expect(screen.getByRole("switch", { name: "Teste" })).not.toBeChecked();
  });

  it("ao fechar o painel no primeiro PUT não dispara o resto do lote", async () => {
    let concluir!: (r: Response) => void;
    fetchMock.mockReturnValueOnce(resposta([grupo, outro]))
      .mockReturnValueOnce(new Promise<Response>((resolve) => { concluir = resolve; }));
    const painel = render(<GruposSheet channelId="numero" onClose={() => {}} />);
    fireEvent.click(await screen.findByRole("button", { name: "Desligar todos" }));
    fireEvent.click(await screen.findByRole("button", { name: "Desligar todos mesmo assim" }));
    painel.unmount();
    await act(async () => { concluir(await resposta({ enabled: false })); });
    expect(puts()).toHaveLength(1);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });
});
