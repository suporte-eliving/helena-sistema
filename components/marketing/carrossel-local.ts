/** Importação local. A listagem não abre arquivos nem envia conteúdo. */
export interface PastaCarrossel {
  caminho: string;
  titulo: string;
  fotos: File[];
  legenda: File;
}

type Dimensoes = { width: number; height: number };

const MAX_FOTO = 8_000_000;
const MAX_LADO = 32_768;
const MAX_LEGENDA = 2_200;
// Proteção local antes de decodificar uma foto. Não é um limite do provedor.
const MAX_PIXEIS = 24_000_000;

function caminhoSeguro(parte: string) {
  return parte.length > 0 && parte.length <= 255 && parte.trim() === parte &&
    !parte.endsWith(".") && !/[\\<>:"|?*\p{Cc}\p{Cf}]/u.test(parte) &&
    !/%(?:2e|2f|5c)/i.test(parte);
}

function montar(caminho: string, codigo: string, slug: string, arquivos: File[]): PastaCarrossel | null {
  if (arquivos.length !== 5) return null;
  const titulo = codigo + " — " + slug.charAt(0).toUpperCase() + slug.slice(1).replaceAll("-", " ");
  if (titulo.length > 180) return null;

  const fotos = new Map<number, File>();
  let legenda: File | undefined;
  for (const arquivo of arquivos) {
    if (!Number.isSafeInteger(arquivo.size) || arquivo.size <= 0) return null;
    if (arquivo.name === "Legenda.txt") {
      // Considera o BOM e uma margem para a representação UTF-8 e quebras CRLF.
      if (legenda || arquivo.size > MAX_LEGENDA * 4 + 3 ||
          (arquivo.type && arquivo.type !== "text/plain")) return null;
      legenda = arquivo;
      continue;
    }
    const pagina = /^0([1-4])-([a-z0-9]+(?:-[a-z0-9]+)*)\.jpg$/i.exec(arquivo.name);
    if (!pagina || arquivo.size > MAX_FOTO || arquivo.type !== "image/jpeg") return null;
    const numero = Number(pagina[1]);
    if (fotos.has(numero) || (numero === 1 && pagina[2] !== slug)) return null;
    fotos.set(numero, arquivo);
  }
  if (!legenda || fotos.size !== 4) return null;
  return { caminho, titulo, fotos: [1, 2, 3, 4].map((i) => fotos.get(i)!), legenda };
}

/** Cada código identifica uma única pasta de título dentro da mesma seleção. */
export function listarCarrosseis(arquivos: ArrayLike<File>): PastaCarrossel[] {
  if (!Number.isSafeInteger(arquivos.length) || arquivos.length < 5) return [];
  const grupos = new Map<string, { caminho: string; slug: string; itens: File[] }>();
  const ambiguos = new Set<string>();
  let raiz: string | undefined;
  for (let i = 0; i < arquivos.length; i++) {
    const arquivo = arquivos[i];
    const partes = arquivo?.webkitRelativePath?.split("/");
    if (!arquivo || !partes || partes.length < 2 || partes.some((s) => !caminhoSeguro(s)) ||
        partes.pop() !== arquivo.name) return [];
    // Nem a galeria, nem as páginas internas sem capa têm uma pasta de título.
    const pasta = partes.at(-1)!;
    const nome = /^([a-z]\d{2})-([a-z0-9]+(?:-[a-z0-9]+)*)$/i.exec(pasta);
    if (!nome) continue;
    raiz ??= partes[0];
    if (partes[0] !== raiz) return [];
    const codigo = nome[1]!.toUpperCase();
    const slug = nome[2]!;
    const caminho = partes.join("/");
    const grupo = grupos.get(codigo) ?? { caminho, slug, itens: [] as File[] };
    if (grupo.caminho !== caminho || grupo.itens.length >= 5) {
      ambiguos.add(codigo);
      continue;
    }
    grupo.itens.push(arquivo);
    grupos.set(codigo, grupo);
  }
  const saida: PastaCarrossel[] = [];
  for (const [codigo, grupo] of grupos) {
    if (ambiguos.has(codigo)) continue;
    const valida = montar(grupo.caminho, codigo, grupo.slug, grupo.itens);
    if (valida) saida.push(valida);
  }
  return saida.sort((a, b) => a.caminho < b.caminho ? -1 : a.caminho > b.caminho ? 1 : 0);
}

async function lerLegenda(arquivo: File): Promise<string> {
  try {
    const bytes = await arquivo.arrayBuffer();
    const texto = new TextDecoder("utf-8", { fatal: true }).decode(bytes).replace(/\r\n?/g, "\n");
    if (!texto.trim() || texto.length > MAX_LEGENDA || bytes.byteLength !== arquivo.size ||
        /\p{Cc}/u.test(texto.replace(/[\n\t]/g, "")) ||
        /%PDF-|<\s*(?:!doctype\b|\?xml\b|\/?[a-z][^>]*>)|^\s*\{\\rtf/i.test(texto)) {
      throw new Error();
    }
    return texto.trim();
  } catch {
    throw new Error("CARROSSEL_LEGENDA");
  }
}

// Mede o SOF antes de pedir memória ao decodificador. Ignora miniaturas EXIF
// avançando pelo tamanho de cada segmento. Um SOF sozinho não comprova a foto.
function dimensoesJpeg(bytes: ArrayBuffer): Dimensoes {
  const d = new DataView(bytes);
  const fim = d.byteLength - 2;
  if (d.getUint16(0) !== 0xffd8 || d.getUint16(fim) !== 0xffd9) throw new Error();
  let pos = 2;
  let dimensoes: Dimensoes | undefined;
  while (pos < fim) {
    if (d.getUint8(pos++) !== 0xff) throw new Error();
    while (pos < fim && d.getUint8(pos) === 0xff) pos++;
    const marcador = d.getUint8(pos++);
    const tamanho = d.getUint16(pos);
    if (tamanho < 2 || pos + tamanho >= fim) throw new Error();
    if (marcador === 0xda) {
      if (!dimensoes || tamanho < 8 || tamanho !== 6 + 2 * d.getUint8(pos + 2)) throw new Error();
      return dimensoes;
    }
    if (marcador >= 0xc0 && marcador <= 0xc2) {
      if (dimensoes || tamanho < 11 || tamanho !== 8 + 3 * d.getUint8(pos + 7)) throw new Error();
      const height = d.getUint16(pos + 3);
      const width = d.getUint16(pos + 5);
      if (!width || !height || width > MAX_LADO || height > MAX_LADO ||
          width * height > MAX_PIXEIS || width * 16 < height * 9 || width * 100 > height * 191) {
        throw new Error();
      }
      dimensoes = { width, height };
    } else if (marcador !== 0xc4 && marcador !== 0xdb && marcador !== 0xdd &&
        marcador !== 0xfe && (marcador < 0xe0 || marcador > 0xef)) {
      throw new Error();
    }
    pos += tamanho;
  }
  throw new Error();
}

async function lerFoto(arquivo: File, primeira: Dimensoes | undefined, vistos: Set<string>) {
  const bytes = await arquivo.arrayBuffer();
  if (bytes.byteLength !== arquivo.size) throw new Error();
  const { width, height } = dimensoesJpeg(bytes);
  if (primeira && primeira.width * height !== primeira.height * width) throw new Error();
  const soma = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes)).join(".");
  if (vistos.has(soma)) throw new Error();
  vistos.add(soma);

  const imagem = await createImageBitmap(arquivo);
  try {
    if (imagem.width !== width || imagem.height !== height) throw new Error();
  } finally {
    imagem.close();
  }
  return { width, height };
}

/** Confere de novo a sequência antes de qualquer leitura e conserva os File originais. */
export async function lerCarrossel(pasta: PastaCarrossel): Promise<{
  titulo: string;
  legenda: string;
  fotos: File[];
  dimensoes: { width: number; height: number }[];
}> {
  if (!Array.isArray(pasta.fotos) || pasta.fotos.length !== 4) throw new Error("CARROSSEL_PASTA");
  const [conferida] = listarCarrosseis([...pasta.fotos, pasta.legenda]);
  if (!conferida || conferida.caminho !== pasta.caminho ||
      conferida.titulo !== pasta.titulo || conferida.legenda !== pasta.legenda ||
      conferida.fotos.some((f, i) => f !== pasta.fotos[i])) {
    throw new Error("CARROSSEL_PASTA");
  }
  const legenda = await lerLegenda(conferida.legenda);
  const dimensoes: Dimensoes[] = [];
  const vistos = new Set<string>();
  try {
    for (const foto of conferida.fotos) {
      dimensoes.push(await lerFoto(foto, dimensoes[0], vistos));
    }
  } catch {
    throw new Error("CARROSSEL_FOTO");
  }
  return { titulo: conferida.titulo, legenda, fotos: conferida.fotos, dimensoes };
}
