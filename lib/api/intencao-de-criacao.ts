import { randomId } from "@/lib/random-id";

// Marcador privado do cliente. Nunca é recebido via JSON como variável de
// uma mutation nem enviado à API.
export const AVISO_DE_CRIACAO_INCERTA = Symbol("aviso-de-criacao-incerta");

export type Acao = "lancamento" | "proposta" | "comanda" | "item" | "video";
type Estado = "em_curso" | "incerta" | "fila" | "conflito";
export type Registro = Readonly<{ id: string; criada: number; estado: Estado }>;
const LIMITE = 24 * 60 * 60 * 1000;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export function chaveNaAba(usuario: string, empresa: string, acao: Acao, alvo: string): string {
  // FNV-1a de 64 bits para indexar a aba sem copiar os identificadores do
  // destino. Autorização e comparação do conteúdo pertencem ao servidor.
  const ids = JSON.stringify([usuario, empresa, acao, alvo]);
  let indice = BigInt("0xcbf29ce484222325");
  for (const byte of new TextEncoder().encode(ids)) {
    indice = BigInt.asUintN(64, (indice ^ BigInt(byte)) * BigInt(1099511628211));
  }
  return "helena:intencao:1:" + indice.toString(16);
}

export function reutilizavel(r: Registro): boolean {
  const idade = Date.now() - r.criada;
  return r.estado === "incerta" && idade >= 0 && idade < LIMITE;
}

function restaurar(bruto: string | null): Registro | null {
  if (bruto === null) return null;
  try {
    const r = JSON.parse(bruto) as Registro;
    if (r === null) return null;
    if (UUID.test(r.id) && Number.isSafeInteger(r.criada) &&
        ["em_curso", "incerta", "fila", "conflito"].includes(r.estado)) {
      // Após F5, o trabalho interrompido no navegador pode ter chegado ao servidor.
      return { id: r.id, criada: r.criada, estado: r.estado === "em_curso" ? "incerta" : r.estado };
    }
  } catch { /* Exigir conferência também quando não dá para ler o registro. */ }
  return { id: "", criada: 0, estado: "conflito" };
}

export type Envio = NonNullable<ReturnType<IntencoesDaAba["iniciar"]>>;

export class IntencoesDaAba {
  private cache = new Map<string, Registro | null>();
  private volateis = new Set<string>();
  private ouvintes = new Set<() => void>();

  constructor(private readonly armazenamento: () => Storage = () => window.sessionStorage) {}

  assinar = (ouvinte: () => void) => {
    this.ouvintes.add(ouvinte);
    return () => { this.ouvintes.delete(ouvinte); };
  };

  ler(chave: string): Registro | null {
    if (!this.cache.has(chave)) {
      try {
        this.cache.set(chave, restaurar(this.armazenamento().getItem(chave)));
      } catch {
        this.cache.set(chave, null);
        this.volateis.add(chave);
      }
    }
    return this.cache.get(chave) ?? null;
  }

  semArmazenamento(chave: string): boolean {
    return this.volateis.has(chave);
  }

  private atualizar(chave: string, registro: Registro | null) {
    // A memória prevalece na aba, inclusive se remover um recibo já usado falhar.
    this.cache.set(chave, registro);
    try {
      const storage = this.armazenamento();
      if (registro) storage.setItem(chave, JSON.stringify(registro));
      else {
        try { storage.removeItem(chave); }
        catch { storage.setItem(chave, "null"); }
      }
      this.volateis.delete(chave);
    } catch {
      this.volateis.add(chave);
    }
    for (const avisar of this.ouvintes) avisar();
  }

  descartar(chave: string, anterior: Registro) {
    if (anterior.estado !== "em_curso" && this.ler(chave) === anterior) this.atualizar(chave, null);
  }

  iniciar(chave: string, autorizado: Registro | null) {
    const atual = this.ler(chave);
    if (atual !== autorizado || atual?.estado === "em_curso") return null;
    if (atual && !reutilizavel(atual)) {
      this.atualizar(chave, { ...atual, estado: "conflito" });
      return null;
    }
    const envio: Registro = {
      id: atual?.id ?? randomId(), criada: atual?.criada ?? Date.now(), estado: "em_curso",
    };
    // A reserva acontece antes de qualquer POST e sem armazenar o formulário.
    this.atualizar(chave, envio);
    return {
      id: envio.id,
      concluir: (resultado: "liberar" | "recusa" | "incerta" | "fila" | "conflito") => {
        if (this.ler(chave) !== envio) return;
        // Uma recusa pode ocorrer antes da consulta do recibo. Ela resolve a
        // primeira tentativa, mas não desfaz uma possível gravação anterior.
        const estado = resultado === "recusa" ? (atual ? "incerta" : "liberar") : resultado;
        this.atualizar(chave, estado === "liberar" ? null : { ...envio, estado });
        return estado;
      },
    };
  }
}
