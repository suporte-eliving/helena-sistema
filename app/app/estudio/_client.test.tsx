// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";

import { EstudioClient } from "./_client";

vi.mock("@/hooks/auth/AuthProvider", () => import("@/tests/helpers/identidade-aba"));

vi.mock("@/hooks/i18n/useT", () => ({ useT: () => (s: string) => s }));
vi.mock("@/lib/i18n/IdiomaProvider", () => ({ useIdioma: () => "pt-BR" }));

const scroll = HTMLElement.prototype.scrollIntoView;
beforeAll(() => {
  // Radix posiciona a opção ao abrir o menu. O jsdom não tem layout.
  HTMLElement.prototype.scrollIntoView = vi.fn();
});
afterAll(() => { HTMLElement.prototype.scrollIntoView = scroll; });

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const id = "01117190-73e9-4359-9c05-b88888888888";
const outro = "02227190-73e9-4359-9c05-b88888888888";
const conversa = {
  id,
  channel: "whatsapp",
  status: "open",
  contacts: { name: "Cliente Fictício", phone_number: "5511000000000" },
};
const lista = () => Response.json({ data: [conversa] });
const recibo = (status: string, destino = id) => Response.json({
  data: { id: "00000000-0000-4000-8111-000000000002", conversation_id: destino, status },
});
const recusado = () => Response.json({
  data: { id: "mensagem", conversation_id: id, status: "failed", error_code: "channel_disabled" },
});
const botao = () => screen.getByRole<HTMLButtonElement>("button", { name: "Enviar vídeo" });
const legenda = () => screen.getByLabelText<HTMLTextAreaElement>("Legenda (opcional)");
const sucesso = "Vídeo enviado na conversa com sucesso!";
const fila = "A mensagem está na fila e sai assim que o canal aceitar.";
const incerto = "Não foi possível confirmar o envio. Confira a conversa antes de reenviar.";

async function clicar(nome: string) {
  await act(async () => {
    fireEvent.click(screen.getAllByRole("button", { name: nome })[0]!);
  });
}

const destino = () => screen.getByRole("combobox", { name: "Conversa de destino" });

async function escolherContato() {
  await act(async () => {
    fireEvent.keyDown(destino(), { key: "ArrowDown" });
  });
  const opcao = screen.getByRole("option", { name: /Cliente Fictício/ });
  await act(async () => {
    fireEvent.keyDown(opcao, { key: "Enter" });
  });
  expect(destino().textContent).toContain("Cliente Fictício");
}

type Resposta = () => Promise<Response> | Response;

async function abrir(enviar: Resposta = () => recibo("sent"), listar: Resposta = lista, chaves: string[] = []) {
  const inesperadas: string[] = [];
  const envios: unknown[] = [];
  vi.stubGlobal("fetch", vi.fn(async (url: string, init?: RequestInit) => {
    if (url === "/api/v1/estudio/status") {
      return Response.json({
        data: {
          service: { online: true },
          exports: [{ id: "vid1", name: "Fictício.mp4", bytes: 250, created_at: "2026-01-01T00:00:00Z" }],
        },
      });
    }
    if (url === "/api/v1/conversations?exclude_finished=true&limit=40") return listar();
    if (url === "/api/v1/estudio/enviar-whatsapp" && init?.method === "POST") {
      const chave = new Headers(init.headers).get("Idempotency-Key");
      chaves.push(chave ?? "");
      envios.push(JSON.parse(init.body as string));
      return enviar();
    }
    inesperadas.push(url);
    throw new Error("Requisição inesperada");
  }));
  await act(async () => { render(<EstudioClient />); });
  await clicar("Enviar no WhatsApp");
  expect(inesperadas).toEqual([]);
  return envios;
}

describe("Envio de vídeo do Estúdio para o WhatsApp", () => {
  it("devolve o foco ao atalho depois de fechar o diálogo", async () => {
    await abrir();
    await clicar("Fechar");
    const atalho = screen.getByRole("button", { name: "Enviar no WhatsApp" });
    await waitFor(() => expect(document.activeElement).toBe(atalho));
  });

  it.each(["sent", "delivered", "read", "queued"])("distingue o recibo %s e impede nova submissão", async (status) => {
    const envios = await abrir(() => recibo(status));
    await escolherContato();
    fireEvent.change(legenda(), { target: { value: "Legenda fictícia" } });
    await clicar("Enviar vídeo");
    expect(envios).toEqual([{ conversation_id: id, asset_id: "vid1", caption: "Legenda fictícia" }]);
    expect(!!screen.queryByText(sucesso)).toBe(status !== "queued");
    expect(!!screen.queryByText(fila)).toBe(status === "queued");
    expect(legenda().value).toBe("");
    expect(botao().disabled).toBe(true);
    await clicar("Enviar vídeo");
    expect(envios).toHaveLength(1);
  });

  it.each([
    ["recusa antes do canal", recusado, "Não foi possível enviar o vídeo na conversa."],
    ["falha sem comprovação da etapa", () => recibo("failed"), incerto],
    ["timeout", () => Response.json({ data: { id: "a", conversation_id: id, status: "failed", error_code: "timeout" } }), incerto],
    ["recusa contraditória", () => Response.json({ data: {
      id: "a", conversation_id: id, status: "failed", error_code: "channel_disabled", external_id: "ext",
    } }), incerto],
    ["recusa HTTP", () => Response.json({ error: { message: "Envio recusado" } }, { status: 422 }), "Envio recusado"],
    ["conflito de empresa", () => Response.json({ error: { code: "org_divergente", message: "A organização mudou" } }, { status: 409 }), "A organização mudou"],
    ["erro HTTP após possível aceite", () => Response.json({ error: { message: "Erro" } }, { status: 500 }), incerto],
    ["recibo sem dados", () => Response.json({}), incerto],
    ["recibo inválido", () => new Response("inválido"), incerto],
    ["sem id da mensagem", () => Response.json({ data: { conversation_id: id, status: "sent" } }), incerto],
    ["outro destino", () => recibo("sent", outro), incerto],
    ["estado desconhecido", () => recibo("novo"), incerto],
    ["conexão interrompida", () => Promise.reject(new Error("interrompida")), incerto],
  ] as const)("preserva a legenda em %s", async (_caso, enviar, aviso) => {
    const envios = await abrir(enviar);
    await escolherContato();
    fireEvent.change(legenda(), { target: { value: "Rascunho" } });
    await clicar("Enviar vídeo");
    expect(envios).toHaveLength(1);
    expect(screen.queryByText(sucesso)).toBeNull();
    expect(screen.getByRole("alert").textContent).toBe(aviso);
    expect(legenda().value).toBe("Rascunho");
    expect(botao().disabled).toBe(aviso === incerto);
  });

  it("permite recuperar uma consulta com erro e distingue lista vazia", async () => {
    let n = 0;
    await abrir(undefined, () => ++n === 1
      ? Response.json({ error: { message: "Falha" } }, { status: 500 })
      : Response.json({ data: [] }));
    expect(botao().disabled).toBe(true);
    expect(screen.queryByText("Nenhuma conversa aberta encontrada.")).toBeNull();
    expect(screen.getByRole("alert").textContent).toContain("Não foi possível carregar as conversas.");
    await clicar("Tentar novamente");
    expect(screen.queryByText("Nenhuma conversa aberta encontrada.")).not.toBeNull();
    expect(botao().disabled).toBe(true);
  });

  it("mostra o nome da equipe no formato da API e não troca de contato ao filtrar", async () => {
    const envios = await abrir(undefined, () => Response.json({ data: [
      { ...conversa, channel: "instagram", id: "03337190-73e9-4359-9c05-b88888888888" },
      conversa,
      { ...conversa, id: outro, contacts: { name: "Outro cliente" } },
    ] }));
    expect(destino().textContent).toContain("Selecione uma conversa");
    await escolherContato();
    fireEvent.change(screen.getByPlaceholderText("Filtrar conversa por nome ou telefone..."), {
      target: { value: "Outro" },
    });
    expect(destino().textContent).toContain("Selecione uma conversa");
    expect(botao().disabled).toBe(true);
    await clicar("Enviar vídeo");
    expect(envios).toEqual([]);
  });

  it("uma recusa na retomada não resolve o envio anterior sem recibo", async () => {
    const chaves: string[] = [];
    const envios = await abrir(() => {
      if (chaves.length === 1) return Response.json({}, { status: 503 });
      if (chaves.length === 2) return Response.json({ error: { message: "Sem acesso" } }, { status: 403 });
      return recibo("sent");
    }, lista, chaves);
    await escolherContato();
    fireEvent.change(legenda(), { target: { value: "Conferir antes de repetir" } });
    await clicar("Enviar vídeo");
    await clicar("Conferi a conversa");
    await clicar("Enviar vídeo");
    expect(screen.getByText("Sem acesso")).toBeTruthy();
    expect(legenda().value).toBe("Conferir antes de repetir");
    expect(botao().disabled).toBe(true);
    await clicar("Enviar vídeo");
    expect(envios).toHaveLength(2);
    await clicar("Conferi a conversa");
    await clicar("Enviar vídeo");
    expect(envios).toHaveLength(3);
    expect(new Set(chaves).size).toBe(1);
    expect(legenda().value).toBe("");
    await clicar("Fechar");
    await clicar("Enviar no WhatsApp");
    await escolherContato();
    fireEvent.change(legenda(), { target: { value: "Conferir antes de repetir" } });
    await clicar("Enviar vídeo");
    expect(envios).toHaveLength(4);
    expect(chaves[3]).not.toBe(chaves[2]);
  });

  it.each([
    ["idempotency_in_progress", () => Response.json({ error: { code: "idempotency_in_progress" } }, { status: 409 })],
    ["idempotency_conflict", () => Response.json({ error: { code: "idempotency_conflict" } }, { status: 409 })],
    ["sem corpo", () => new Response(null, { status: 409 })],
    ["sem código", () => Response.json({ error: { message: "sem código" } }, { status: 409 })],
  ] as const)("409 %s protege o envio após a conferência", async (code, conflitoHttp) => {
    let n = 0;
    const chaves: string[] = [];
    const envios = await abrir(() => ++n === 1
      ? conflitoHttp()
      : recibo("sent"), lista, chaves);
    await escolherContato();
    fireEvent.change(legenda(), { target: { value: "Legenda provisória" } });
    await clicar("Enviar vídeo");
    expect(botao().disabled).toBe(true);
    expect(legenda().value).toBe("Legenda provisória");
    await clicar("Conferi a conversa");
    const conflito = code === "idempotency_conflict";
    expect(botao().disabled).toBe(conflito);
    if (conflito) await clicar("Iniciar nova operação");
    await clicar("Enviar vídeo");
    expect(envios).toHaveLength(2);
    expect(chaves).toHaveLength(2);
    for (const chave of chaves) expect(chave).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i);
    if (conflito) expect(chaves[1]).not.toBe(chaves[0]);
    else expect(chaves[1]).toBe(chaves[0]);
    expect(legenda().value).toBe("");
  });

  it("exige escolha a cada abertura, limpa o filtro e mantém a legenda da falha", async () => {
    const envios = await abrir(recusado);
    expect(botao().disabled).toBe(true);
    await escolherContato();
    const filtro = () => screen.getByPlaceholderText<HTMLInputElement>("Filtrar conversa por nome ou telefone...");
    fireEvent.change(filtro(), { target: { value: "Fictício" } });
    fireEvent.change(legenda(), { target: { value: "Rascunho" } });
    await clicar("Enviar vídeo");
    await clicar("Fechar");
    await clicar("Enviar no WhatsApp");
    expect(filtro().value).toBe("");
    expect(legenda().value).toBe("Rascunho");
    expect(destino().textContent).toContain("Selecione uma conversa");
    expect(botao().disabled).toBe(true);
    await escolherContato();
    expect(botao().disabled).toBe(false);
    expect(envios).toHaveLength(1);
  });

  it.each(["queued", "200 sem recibo", "503"])("bloqueia repetição após reabrir com %s", async (estado) => {
    const envios = await abrir(() => estado === "queued"
      ? recibo("queued")
      : Response.json({}, { status: estado === "503" ? 503 : 200 }));
    await escolherContato();
    await clicar("Enviar vídeo");
    await clicar("Fechar");
    await clicar("Enviar no WhatsApp");
    await escolherContato();
    expect(screen.queryByText(estado === "queued" ? fila : incerto)).not.toBeNull();
    expect(botao().disabled).toBe(true);
    await clicar("Enviar vídeo");
    expect(envios).toHaveLength(1);
  });

  it("não oferece conversa de outro canal", async () => {
    await abrir(undefined, () => Response.json({ data: [{ ...conversa, channel: "instagram" }] }));
    expect(botao().disabled).toBe(true);
    expect(screen.queryByText("Nenhuma conversa aberta encontrada.")).not.toBeNull();
  });

  it("bloqueia o contato anterior até completar a nova consulta", async () => {
    let n = 0;
    let concluir: ((r: Response) => void) | undefined;
    const envios = await abrir(undefined, () => ++n === 1
      ? lista()
      : new Promise<Response>((r) => { concluir = r; }));
    await escolherContato();
    expect(botao().disabled).toBe(false);
    await clicar("Fechar");
    await clicar("Enviar no WhatsApp");
    expect(screen.queryByText("Carregando conversas abertas...")).not.toBeNull();
    expect(botao().disabled).toBe(true);
    await clicar("Enviar vídeo");
    await act(async () => concluir?.(Response.json({ data: [] })));
    expect(envios).toEqual([]);
  });
});
