// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { ComponentProps } from "react";
import type * as CarrosselLocal from "./carrossel-local";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ImportarCarrossel } from "./ImportarCarrossel";
import { lerCarrossel, listarCarrosseis, type PastaCarrossel } from "./carrossel-local";

vi.mock("@/hooks/i18n/useT", () => ({ useT: () => (texto: string) => texto }));
// A descoberta de pastas e a ordenação são reais. Só a leitura binária é simulada.
vi.mock("./carrossel-local", async () => ({
  ...await vi.importActual<typeof CarrosselLocal>("./carrossel-local"),
  lerCarrossel: vi.fn(),
}));

type Props = ComponentProps<typeof ImportarCarrossel>;
type Dados = Awaited<ReturnType<typeof lerCarrossel>>;
const tituloA = "A01 — Primeiro lote";
const tituloB = "B02 — Outro lote";
const criar = vi.fn<(foto: File) => string>();
const revogar = vi.fn<(url: string) => void>();
const importar = vi.fn<Props["aoImportar"]>();
const rede = vi.fn(() => { throw new Error("Rede inesperada"); });
const base: Props = {
  empresa: "Empresa de teste",
  marca: "Marca de teste",
  bloqueio: null,
  ocupado: false,
  aoImportar: importar,
};

function grupo(pasta = "A01-primeiro-lote") {
  const slug = pasta.slice(4);
  return ["03-meio.jpg", "Legenda.txt", "04-final.jpg", "02-inicio.jpg", "01-" + slug + ".jpg"].map((nome) => {
    const f = new File([nome], nome, { type: nome.endsWith(".jpg") ? "image/jpeg" : "text/plain" });
    return Object.defineProperty(f, "webkitRelativePath", { value: "Amostra/" + pasta + "/" + nome });
  });
}

function lido(p: PastaCarrossel): Dados {
  return {
    titulo: p.titulo,
    legenda: "Linha sintética\n" + p.titulo + " & <b>texto literal</b>",
    fotos: p.fotos,
    dimensoes: p.fotos.map(() => ({ width: 1080, height: 1350 })),
  };
}

function aguardar<T>() {
  let liberar!: (valor: T) => void;
  const promessa = new Promise<T>((resolve) => { liberar = resolve; });
  return { liberar, promessa };
}

function pasta(arquivos = grupo()) {
  const entrada = screen.getByLabelText("Escolher pasta") as HTMLInputElement;
  expect(entrada.hasAttribute("webkitdirectory")).toBe(true);
  expect(entrada.multiple).toBe(true);
  fireEvent.change(entrada, { target: { files: arquivos } });
}

function selecionar(titulo: string) {
  const opcao = screen.getByRole("option", { name: titulo }) as HTMLOptionElement;
  fireEvent.change(screen.getByRole("combobox"), { target: { value: opcao.value } });
}

const caixa = () => screen.getByRole("checkbox", { name: /Revisei a ordem/ }) as HTMLInputElement;
const botao = () => screen.getByRole("button", { name: "Importar para o rascunho" }) as HTMLButtonElement;

async function abrir(titulo = tituloA) {
  selecionar(titulo);
  const imagens = await screen.findAllByRole("img");
  expect(imagens).toHaveLength(4);
  for (const imagem of imagens) fireEvent.load(imagem);
}

beforeEach(() => {
  let n = 0;
  criar.mockReset().mockImplementation(() => "blob:amostra-" + (++n));
  revogar.mockReset();
  importar.mockReset().mockResolvedValue(true);
  vi.mocked(lerCarrossel).mockReset().mockImplementation(async (p) => lido(p));
  vi.stubGlobal("URL", Object.assign(class extends URL {}, { createObjectURL: criar, revokeObjectURL: revogar }));
  vi.stubGlobal("fetch", rede);
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  expect(rede).not.toHaveBeenCalled();
  vi.clearAllMocks();
});

describe("Carrossel do computador", () => {
  it("oferece apenas títulos completos e exige escolha mesmo quando resta uma opção", async () => {
    const { container } = render(<ImportarCarrossel {...base} />);
    const arquivos = grupo();
    pasta([...arquivos, ...grupo("B02-outro-lote").slice(1)]);
    const lista = screen.getByRole("combobox", { name: "Título do carrossel" }) as HTMLSelectElement;
    expect(lista.value).toBe("");
    expect(screen.getAllByRole("option").map((o) => o.textContent)).toEqual(["Escolha um título", tituloA]);
    expect(lerCarrossel).not.toHaveBeenCalled();
    expect(criar).not.toHaveBeenCalled();
    selecionar(tituloA);
    const imagens = await screen.findAllByRole("img");
    expect(imagens.map((i) => i.getAttribute("alt"))).toEqual(["Foto 1", "Foto 2", "Foto 3", "Foto 4"]);
    expect(criar.mock.calls.map(([a]) => a.name)).toEqual([
      "01-primeiro-lote.jpg", "02-inicio.jpg", "03-meio.jpg", "04-final.jpg",
    ]);
    expect(screen.getAllByText(/1080 × 1350/)).toHaveLength(4);
    expect(screen.getByText(/Linha sintética/).textContent).toBe(lido(listarCarrosseis(arquivos)[0]!).legenda);
    expect(container.querySelector("b")).toBeNull();
    expect(screen.getByText(base.empresa)).toBeTruthy();
    expect(screen.getByText(base.marca)).toBeTruthy();
    expect(screen.getByText("A publicação ainda exige aprovação.")).toBeTruthy();
    expect(screen.getAllByRole("button").every((b) => b.getAttribute("type") === "button")).toBe(true);
    for (const foto of imagens.slice(0, 3)) fireEvent.load(foto);
    fireEvent.load(imagens[0]!);
    expect(caixa().disabled).toBe(true);
    fireEvent.load(imagens[3]!);
    expect(caixa().disabled).toBe(false);
    expect(botao().disabled).toBe(true);
    fireEvent.click(caixa());
    expect(botao().disabled).toBe(false);
    expect(importar).not.toHaveBeenCalled();
    await act(async () => { fireEvent.click(botao()); });
    // A retirada da prévia do DOM e a limpeza do efeito podem ocorrer em etapas distintas.
    await waitFor(() => {
      expect(screen.queryByRole("combobox")).toBeNull();
      expect(revogar.mock.calls).toEqual(criar.mock.results.map(({ value }) => [value]));
    });
    expect(importar).toHaveBeenCalledTimes(1);
    expect(importar).toHaveBeenCalledWith(lido(listarCarrosseis(arquivos)[0]!));
    expect(revogar).toHaveBeenCalledTimes(4);
  });

  it("descarta a revisão ao trocar o título e revoga todos os objetos ao desmontar", async () => {
    const tela = render(<ImportarCarrossel {...base} />);
    pasta([...grupo("B02-outro-lote"), ...grupo()]);
    await abrir();
    fireEvent.click(caixa());
    await abrir(tituloB);
    expect(caixa().checked).toBe(false);
    expect(botao().disabled).toBe(true);
    expect(revogar.mock.calls.flat()).toEqual(["blob:amostra-1", "blob:amostra-2", "blob:amostra-3", "blob:amostra-4"]);
    tela.unmount();
    expect(revogar.mock.calls.flat()).toEqual(criar.mock.results.map((r) => r.value));
    expect(importar).not.toHaveBeenCalled();
  });

  it("ignora a leitura que terminou após a troca de título", async () => {
    const lenta = aguardar<Dados>();
    vi.mocked(lerCarrossel).mockReturnValueOnce(lenta.promessa);
    render(<ImportarCarrossel {...base} />);
    const arquivos = grupo();
    pasta([...arquivos, ...grupo("B02-outro-lote")]);
    selecionar(tituloA);
    expect(screen.getByText("Lendo a prévia local…")).toBeTruthy();
    await abrir(tituloB);
    await act(async () => { lenta.liberar(lido(listarCarrosseis(arquivos)[0]!)); });
    expect(criar).toHaveBeenCalledTimes(4);
    expect(screen.getByText(/Linha sintética/).textContent).toContain(tituloB);
    expect(importar).not.toHaveBeenCalled();
  });

  it.each([{ empresa: "Outra empresa" }, { marca: "Outra marca" }])(
    "limpa a seleção na mudança de escopo %o", async (mudanca) => {
      const tela = render(<ImportarCarrossel {...base} />);
      pasta();
      await abrir();
      fireEvent.click(caixa());
      tela.rerender(<ImportarCarrossel {...base} {...mudanca} />);
      expect(screen.queryByRole("combobox")).toBeNull();
      expect(screen.queryByRole("checkbox")).toBeNull();
      expect(revogar).toHaveBeenCalledTimes(4);
      expect(importar).not.toHaveBeenCalled();
    },
  );

  it("explica o bloqueio e exige nova revisão após bloqueio ou ocupação sem perder as fotos", async () => {
    const tela = render(<ImportarCarrossel {...base} />);
    pasta();
    await abrir();
    for (const mudanca of [{ bloqueio: "Rascunho ocupado" }, { ocupado: true }]) {
      fireEvent.click(caixa());
      expect(botao().disabled).toBe(false);
      tela.rerender(<ImportarCarrossel {...base} {...mudanca} />);
      if (mudanca.bloqueio) expect(screen.getByText(mudanca.bloqueio)).toBeTruthy();
      expect(caixa().disabled).toBe(true);
      expect(caixa().checked).toBe(false);
      expect(botao().disabled).toBe(true);
      tela.rerender(<ImportarCarrossel {...base} />);
      expect(caixa().checked).toBe(false);
      expect(botao().disabled).toBe(true);
    }
    expect(criar).toHaveBeenCalledTimes(4);
    expect(revogar).not.toHaveBeenCalled();
    expect(importar).not.toHaveBeenCalled();
  });

  it("impede duplo envio, mantém a escolha durante a operação e não repete uma falha", async () => {
    const pedido = aguardar<boolean>();
    importar.mockReturnValueOnce(pedido.promessa);
    const tela = render(<ImportarCarrossel {...base} />);
    pasta();
    await abrir();
    fireEvent.click(caixa());
    const enviar = botao();
    fireEvent.click(enviar);
    fireEvent.click(enviar);
    tela.rerender(<ImportarCarrossel {...base} ocupado />);
    expect(importar).toHaveBeenCalledTimes(1);
    expect((screen.getByRole("combobox") as HTMLSelectElement).disabled).toBe(true);
    expect(screen.getAllByRole("img")).toHaveLength(4);
    expect(screen.getByText("Importando…")).toBeTruthy();
    await act(async () => { pedido.liberar(false); });
    tela.rerender(<ImportarCarrossel {...base} />);
    expect(screen.getByRole("alert").textContent).toContain("Verifique a biblioteca");
    expect(caixa().checked).toBe(false);
    expect(botao().disabled).toBe(true);
    expect(importar).toHaveBeenCalledTimes(1);
    expect(revogar).not.toHaveBeenCalled();
  });

  it("não mostra detalhes internos da falha e permite descarte explícito", async () => {
    importar.mockRejectedValueOnce(new Error("detalhe interno"));
    render(<ImportarCarrossel {...base} />);
    pasta();
    await abrir();
    fireEvent.click(caixa());
    fireEvent.click(botao());
    expect((await screen.findByRole("alert")).textContent).not.toContain("detalhe interno");
    expect(botao().disabled).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: "Descartar prévia" }));
    expect(screen.queryByRole("checkbox")).toBeNull();
    expect(revogar).toHaveBeenCalledTimes(4);
  });

  it("retira a prévia anterior ao receber uma pasta incompleta", async () => {
    render(<ImportarCarrossel {...base} />);
    pasta();
    await abrir();
    fireEvent.click(caixa());
    pasta(grupo().slice(1));
    expect(screen.getByRole("alert").textContent).toContain("Nenhum carrossel válido");
    expect(screen.queryByRole("img")).toBeNull();
    expect(screen.queryByRole("checkbox")).toBeNull();
    expect(revogar).toHaveBeenCalledTimes(4);
    expect(importar).not.toHaveBeenCalled();
  });

  it.each([
    ["CARROSSEL_FOTO", "quatro fotos"],
    ["CARROSSEL_LEGENDA", "Legenda.txt"],
    ["CARROSSEL_PASTA", "Nenhum carrossel válido"],
  ])("não libera a revisão se a leitura rejeitar %s", async (codigo, mensagem) => {
    vi.mocked(lerCarrossel).mockRejectedValueOnce(new Error(codigo));
    render(<ImportarCarrossel {...base} />);
    pasta();
    selecionar(tituloA);
    expect((await screen.findByRole("alert")).textContent).toContain(mensagem);
    expect(screen.queryByRole("checkbox")).toBeNull();
    expect(criar).not.toHaveBeenCalled();
    expect(importar).not.toHaveBeenCalled();
  });

  it("libera as URLs já criadas quando o navegador falha no meio da prévia", async () => {
    criar.mockReturnValueOnce("blob:parcial").mockImplementationOnce(() => { throw new Error("indisponível"); });
    render(<ImportarCarrossel {...base} />);
    pasta();
    selecionar(tituloA);
    expect((await screen.findByRole("alert")).textContent).toContain("quatro fotos");
    expect(revogar.mock.calls).toEqual([["blob:parcial"]]);
    expect(screen.queryByRole("checkbox")).toBeNull();
    expect(importar).not.toHaveBeenCalled();
  });

  it("interrompe a revisão se uma das imagens não puder ser mostrada", async () => {
    render(<ImportarCarrossel {...base} />);
    pasta();
    await abrir();
    fireEvent.click(caixa());
    fireEvent.error(screen.getByRole("img", { name: "Foto 3" }));
    expect(screen.getByRole("alert").textContent).toContain("quatro fotos");
    expect(screen.queryByRole("checkbox")).toBeNull();
    expect(importar).not.toHaveBeenCalled();
  });
});
