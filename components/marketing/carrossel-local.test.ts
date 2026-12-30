// @vitest-environment node
import { afterEach, describe, expect, it, vi } from "vitest";

import { lerCarrossel, listarCarrosseis } from "./carrossel-local";

const base = "01 - 40 carrosseis/Autor/A01-teste-local";
const paginas = ["01-teste-local.jpg", "02-segunda.jpg", "03-terceira.jpg", "04-quarta.jpg"];

function arquivo(pasta: string, nome: string, conteudo: BlobPart, tipo: string) {
  const f = new File([conteudo], nome, { type: tipo });
  Object.defineProperty(f, "webkitRelativePath", { value: pasta + "/" + nome });
  return f;
}

// Miniatura sintética em tons de cinza. O comentário identifica a página.
// O dublê simula a decodificação nativa nas provas de dimensão do cabeçalho.
function jpeg(pagina: number, largura = 1, altura = 1) {
  const zeros = Array(15).fill(0);
  return Uint8Array.from([
    0xff, 0xd8,
    0xff, 0xfe, 0, 3, pagina,
    0xff, 0xdb, 0, 67, 0, ...Array(64).fill(1),
    0xff, 0xc0, 0, 11, 8, altura >> 8, altura, largura >> 8, largura, 1, 1, 0x11, 0,
    0xff, 0xc4, 0, 38, 0, 1, ...zeros, 0, 0x10, 1, ...zeros, 0,
    0xff, 0xda, 0, 8, 1, 1, 0, 0, 63, 0, 0x3f, 0xff, 0xd9,
  ]);
}

function pacote(pasta = base, texto: BlobPart = "Uma legenda", largura = 1, altura = 1) {
  const fotos = paginas.map((nome, i) =>
    arquivo(pasta, nome, jpeg(i + 1, largura, altura), "image/jpeg"));
  return [...fotos, arquivo(pasta, "Legenda.txt", texto, "text/plain")];
}

function pasta(arquivos: File[]) {
  const [unica] = listarCarrosseis(arquivos);
  if (!unica) throw new Error("Arranjo de teste inválido");
  return unica;
}

function decodificador(width = 1, height = 1) {
  const close = vi.fn();
  const abrir = vi.fn(async () => ({ width, height, close }));
  vi.stubGlobal("createImageBitmap", abrir);
  return { abrir, close };
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("listarCarrosseis", () => {
  it("seleciona apenas 40 títulos completos, sem abrir fotos, PDF, textos ou as 31 internas", () => {
    const arquivos: File[] = [];
    for (const letra of ["A", "B", "C", "D"]) {
      for (let i = 1; i <= 10; i++) {
        const id = letra + String(i).padStart(2, "0");
        arquivos.push(...pacote("01 - 40 carrosseis/" + letra + "/" + id + "-teste-local"));
      }
    }
    const internas = "02 - Paginas internas de janeiro";
    for (let i = 0; i < 31; i++) {
      arquivos.push(arquivo(internas + "/internas/01", "dia-" + i + "-02.jpg", "x", "image/jpeg"));
    }
    arquivos.push(arquivo(internas, "textos.txt", "x", "text/plain"));
    arquivos.push(arquivo(internas, "internas.pdf", "x", "application/pdf"));
    arquivos.push(arquivo("01 - 40 carrosseis", "indice.pdf", "x", "application/pdf"));
    const ler = vi.spyOn(Blob.prototype, "arrayBuffer");
    const lista = listarCarrosseis(arquivos.reverse());
    expect(arquivos).toHaveLength(234);
    expect(lista).toHaveLength(40);
    expect(new Set(lista.map((x) => x.titulo)).size).toBe(40);
    expect(lista[0]?.titulo).toBe("A01 — Teste local");
    expect(lista.at(-1)?.titulo).toBe("D10 — Teste local");
    expect(lista.every((x) => x.fotos.map((f) => f.name).join() === paginas.join())).toBe(true);
    expect(ler).not.toHaveBeenCalled();
  });

  it("aceita uma pasta selecionada diretamente e uma lista indexada sem iterador", () => {
    const lista = pacote("A01-teste-local");
    const apenasIndices: ArrayLike<File> = { ...lista, length: lista.length };
    expect(listarCarrosseis(apenasIndices)[0]?.caminho).toBe("A01-teste-local");
  });

  it("não preenche lacunas com imagens de outra pasta, capas trocadas ou páginas em dobro", () => {
    const fotos = pacote();
    const outra = pacote("01 - 40 carrosseis/Outro/B01-teste-local");
    expect(listarCarrosseis([...fotos.slice(1), outra[0]!])).toEqual([]);
    expect(listarCarrosseis([...fotos.slice(1), fotos[1]!])).toEqual([]);
    expect(listarCarrosseis([...fotos, fotos[4]!])).toEqual([]);
    expect(listarCarrosseis(fotos.slice(0, 4))).toEqual([]);
    expect(listarCarrosseis([...fotos.slice(1), arquivo(base, "01-outra.jpg", "x", "image/jpeg")])).toEqual([]);
    expect(listarCarrosseis([...fotos, ...pacote(base.replace("Autor", "Outro"))])).toEqual([]);
    expect(listarCarrosseis([...fotos, ...pacote(base.replace("01 - 40", "02 - 40"))])).toEqual([]);
  });

  it.each(["../", "/raiz/", "pasta//", "pasta/./", "C:/", "x\\y/", "%2e%2e/", "a\u202eb/"])(
    "recusa caminho inseguro %s",
    (prefixo) => expect(listarCarrosseis(pacote(prefixo + base))).toEqual([]),
  );

  it("não aceita item sem pasta, nome divergente, título longo, arquivo vazio ou tipo ambíguo", () => {
    const fotos = pacote();
    expect(listarCarrosseis([new File(["x"], "01-teste-local.jpg"), ...fotos.slice(1)])).toEqual([]);
    const falso = new File(["x"], "01-outra.jpg", { type: "image/jpeg" });
    Object.defineProperty(falso, "webkitRelativePath", { value: base + "/" + paginas[0] });
    expect(listarCarrosseis([falso, ...fotos.slice(1)])).toEqual([]);
    const longo = "a".repeat(175);
    const dir = "A01-" + longo;
    expect(listarCarrosseis([arquivo(dir, "01-" + longo + ".jpg", "x", "image/jpeg"), ...pacote(dir).slice(1)])).toEqual([]);
    expect(listarCarrosseis(pacote(base, ""))).toEqual([]);
    for (const tipo of ["image/png", "image/webp", "application/pdf", ""]) {
      expect(listarCarrosseis([arquivo(base, paginas[0]!, "x", tipo), ...fotos.slice(1)])).toEqual([]);
    }
    expect(listarCarrosseis([...fotos, arquivo(base, "folheto.pdf", "x", "application/pdf")])).toEqual([]);
    expect(listarCarrosseis([...fotos.slice(0, 4), arquivo(base, "Legenda.txt", "x", "application/pdf")])).toEqual([]);
  });

  it("rejeita tamanhos excessivos pelos metadados antes de reservar memória", () => {
    for (const [indice, tamanho] of [[0, 8_000_001], [4, 8_804]] as const) {
      const files = pacote();
      Object.defineProperty(files[indice]!, "size", { value: tamanho });
      expect(listarCarrosseis(files)).toEqual([]);
    }
  });
});

describe("lerCarrossel", () => {
  it("lê só o título escolhido, remove BOM, conserva as quebras e libera uma imagem por vez", async () => {
    const { abrir, close } = decodificador();
    const arquivos = pacote(base, "\ufeffPrimeira linha\r\n\r\nAção 🙂");
    const outras = pacote("01 - 40 carrosseis/Outro/B01-teste-local");
    const leituras = outras.map((f) => vi.spyOn(f, "arrayBuffer"));
    const alvo = pasta([...outras, ...arquivos].reverse());
    const resultado = await lerCarrossel(alvo);
    expect(resultado.titulo).toBe("A01 — Teste local");
    expect(resultado.legenda).toBe("Primeira linha\n\nAção 🙂");
    expect(resultado.fotos.every((f, i) => f === arquivos[i])).toBe(true);
    expect(resultado.dimensoes).toEqual(Array(4).fill({ width: 1, height: 1 }));
    expect(abrir).toHaveBeenCalledTimes(4);
    expect(close).toHaveBeenCalledTimes(4);
    for (let i = 0; i < 3; i++) {
      expect(close.mock.invocationCallOrder[i]!).toBeLessThan(abrir.mock.invocationCallOrder[i + 1]!);
    }
    for (const ler of leituras) expect(ler).not.toHaveBeenCalled();
  });

  it.each([[9, 16], [191, 100], [1080, 1350], [6000, 4000]])(
    "respeita as dimensões de feed em %i por %i e a legenda no limite",
    async (width, height) => {
      decodificador(width, height);
      const resultado = await lerCarrossel(pasta(pacote(base, "á".repeat(2200), width, height)));
      expect(resultado.legenda).toHaveLength(2200);
      expect(resultado.dimensoes[0]).toEqual({ width, height });
    },
  );

  it.each([[0, 100], [100, 0], [8, 16], [192, 100], [32769, 32769], [6001, 4000]])(
    "recusa %i por %i antes de decodificar",
    async (width, height) => {
      const { abrir } = decodificador(width, height);
      await expect(lerCarrossel(pasta(pacote(base, "x", width, height)))).rejects.toThrow("CARROSSEL_FOTO");
      expect(abrir).not.toHaveBeenCalled();
    },
  );

  it("aceita dimensões diferentes com a mesma proporção, mas recusa a mudança da proporção", async () => {
    const arquivos = pacote();
    arquivos[1] = arquivo(base, paginas[1]!, jpeg(2, 2, 2), "image/jpeg");
    const { abrir, close } = decodificador();
    abrir.mockResolvedValueOnce({ width: 1, height: 1, close }).mockResolvedValueOnce({ width: 2, height: 2, close });
    expect((await lerCarrossel(pasta(arquivos))).dimensoes[1]).toEqual({ width: 2, height: 2 });
    arquivos[1] = arquivo(base, paginas[1]!, jpeg(2, 4, 5), "image/jpeg");
    await expect(lerCarrossel(pasta(arquivos))).rejects.toThrow("CARROSSEL_FOTO");
    expect(abrir).toHaveBeenCalledTimes(5);
  });

  it("recusa conteúdo repetido, PDF disfarçado, marcador solto ou JPEG truncado", async () => {
    const { abrir } = decodificador();
    for (const conteudo of ["%PDF-1.6", Uint8Array.of(255, 216, 255, 217), jpeg(1).slice(0, -3)]) {
      const arquivos = pacote();
      arquivos[0] = arquivo(base, paginas[0]!, conteudo, "image/jpeg");
      await expect(lerCarrossel(pasta(arquivos))).rejects.toThrow("CARROSSEL_FOTO");
    }
    expect(abrir).not.toHaveBeenCalled();
    const repetido = pacote();
    repetido[2] = arquivo(base, paginas[2]!, jpeg(1), "image/jpeg");
    await expect(lerCarrossel(pasta(repetido))).rejects.toThrow("CARROSSEL_FOTO");
    expect(abrir).toHaveBeenCalledTimes(2);
  });

  it("não aceita apenas o cabeçalho nem expõe a mensagem original de erro", async () => {
    const { abrir, close } = decodificador(1, 2);
    abrir.mockRejectedValueOnce(new Error("erro com o nome da mídia"));
    await expect(lerCarrossel(pasta(pacote()))).rejects.toEqual(new Error("CARROSSEL_FOTO"));
    await expect(lerCarrossel(pasta(pacote()))).rejects.toThrow("CARROSSEL_FOTO");
    expect(close).toHaveBeenCalledTimes(1);
  });

  it("recusa legenda binária, markup, texto vazio ou longo e UTF-8 inválido sem abrir fotos", async () => {
    const { abrir } = decodificador();
    for (const texto of ["%PDF-1.7", "<b>título</b>", "a\0b", " \n", "🙂".repeat(1101), Uint8Array.of(0xc3, 0x28)]) {
      await expect(lerCarrossel(pasta(pacote(base, texto)))).rejects.toThrow("CARROSSEL_LEGENDA");
    }
    expect(abrir).not.toHaveBeenCalled();
  });

  it("refaz a conferência da pasta e recusa uma montagem posterior à listagem", async () => {
    const original = pasta(pacote());
    const outra = pasta(pacote("B02-teste-local"));
    await expect(lerCarrossel({ ...original, legenda: outra.legenda })).rejects.toThrow("CARROSSEL_PASTA");
    await expect(lerCarrossel({ ...original, fotos: [...original.fotos].reverse() })).rejects.toThrow("CARROSSEL_PASTA");
    await expect(lerCarrossel({ ...original, titulo: "Outro" })).rejects.toThrow("CARROSSEL_PASTA");
  });
});
