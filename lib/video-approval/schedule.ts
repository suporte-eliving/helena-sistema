import {
  DEFAULT_PUBLISH_SLOTS,
  chaveUnicaDestinoVideo,
  resolverPlacementDoAlvo,
  type VideoTargetAccount,
} from "./types";

const FOLDER_ID_RE = /^[A-Za-z0-9_-]{10,120}$/;
const FOLDERS_PATH_RE = /\/folders\/([A-Za-z0-9_-]{10,120})(?:[/?#]|$)/;
const SLOT_HHMM_RE = /^([01]\d|2[0-3]):([0-5]\d)$/;

const EXTENSOES_ARQUIVO_RE = /\.(mp4|mov|webm|m4v|mkv|avi|srt|vtt|txt|md)$/i;
const SUFIXO_IDIOMA_RE = /[._-](pt(?:[-_]br)?|en(?:[-_]us)?|es(?:[-_]es)?)$/i;
const SUFIXOS_AUXILIARES_RE =
  /[_\-\s]+(legenda[_\-\s]?post|legendas?|caption[_\-\s]?post|captions?|post|copy|texto|subtitles?|sub|srt|v\d+(?:\.\d+)?|final|master|export|render)$/i;

/**
 * Extrai o ID de uma pasta do Google Drive a partir do ID direto ou de uma URL.
 * Aceita ID direto (`[A-Za-z0-9_-]{10,120}`), URLs `/folders/<ID>` e `?id=<ID>`.
 */
export function extrairFolderIdDoDrive(input: string): string | null {
  const limpo = input.trim();
  if (!limpo) return null;

  if (FOLDER_ID_RE.test(limpo)) {
    return limpo;
  }

  let url: URL;
  try {
    url = new URL(limpo);
  } catch {
    try {
      url = new URL(`https://${limpo}`);
    } catch {
      return null;
    }
  }

  const matchPath = url.pathname.match(FOLDERS_PATH_RE);
  if (matchPath?.[1] && FOLDER_ID_RE.test(matchPath[1])) {
    return matchPath[1];
  }

  const idQuery = url.searchParams.get("id")?.trim();
  if (idQuery && FOLDER_ID_RE.test(idQuery)) {
    return idQuery;
  }

  return null;
}

/**
 * Normaliza nomes de arquivos de vídeo, legenda (.srt) e texto (_legenda_post.txt)
 * para a mesma chave base, permitindo pareamento automático.
 *
 * Exemplo:
 *  - `VID-RAF-PUB-007_v02.mp4` -> `VID-RAF-PUB-007`
 *  - `VID-RAF-PUB-007.srt` -> `VID-RAF-PUB-007`
 *  - `VID-RAF-PUB-007_legenda_post.txt` -> `VID-RAF-PUB-007`
 */
export function extrairCodigoBaseDoArquivo(fileName: string): string {
  const apenasNome = fileName.replace(/^.*[/\\]/, "").trim();
  if (!apenasNome) return "";

  let base = apenasNome.replace(EXTENSOES_ARQUIVO_RE, "");
  if (base === apenasNome) {
    base = apenasNome.replace(/\.[^.]+$/, "");
  }

  // Remove eventual sufixo de idioma de legenda (ex.: .pt-BR.srt)
  const semIdioma = base.replace(SUFIXO_IDIOMA_RE, "");
  if (semIdioma.trim()) {
    base = semIdioma;
  }

  // Remove sufixos auxiliares e de versão iterativamente (ex.: _v02, _legenda_post, _final)
  let anterior = "";
  while (base !== anterior) {
    anterior = base;
    const candidato = base.replace(SUFIXOS_AUXILIARES_RE, "").trim();
    if (candidato.length > 0) {
      base = candidato;
    }
  }

  return base.replace(/[_\-.\s]+$/, "").trim();
}

/**
 * Intercala itens em round-robin justo por `character_name`, preservando a ordem
 * relativa dentro de cada personagem e a ordem de primeira aparição dos personagens.
 */
export function intercalarPorPersonagem<T extends { character_name: string }>(
  itens: readonly T[],
): T[] {
  if (itens.length <= 1) return [...itens];

  const grupos = new Map<string, T[]>();
  for (const item of itens) {
    const chave = item.character_name.trim().toLowerCase() || "geral";
    const fila = grupos.get(chave);
    if (fila) {
      fila.push(item);
    } else {
      grupos.set(chave, [item]);
    }
  }

  const listas = [...grupos.values()];
  const maxTamanho = listas.reduce((acc, lista) => Math.max(acc, lista.length), 0);
  const resultado: T[] = [];

  for (let rodada = 0; rodada < maxTamanho; rodada += 1) {
    for (const lista of listas) {
      const elemento = lista[rodada];
      if (elemento !== undefined) {
        resultado.push(elemento);
      }
    }
  }

  return resultado;
}

function deduplicarContas(contas: readonly VideoTargetAccount[]): VideoTargetAccount[] {
  const vistas = new Set<string>();
  const resultado: VideoTargetAccount[] = [];
  for (const conta of contas) {
    if (!conta.accountId.trim()) continue;
    const placement = resolverPlacementDoAlvo(conta);
    const chave = chaveUnicaDestinoVideo(conta);
    if (vistas.has(chave)) continue;
    vistas.add(chave);
    resultado.push({
      ...conta,
      accountId: conta.accountId.trim(),
      contentType: placement,
      ...(conta.platform === "instagram" &&
      (placement === "reel" || placement === "story" || placement === "feed")
        ? { instagramContentType: placement }
        : {}),
      ...(placement === "reel" &&
      (conta.platform === "instagram" || conta.platform === "facebook")
        ? { shareToFeed: conta.shareToFeed ?? true }
        : {}),
    });
  }
  return resultado;
}

/**
 * Resolve as contas destino de publicação para um vídeo na seguinte ordem de prioridade:
 * 1. `item.target_accounts` (quando não vazio)
 * 2. `config.characterTargets[character_name]` (match case-insensitive)
 * 3. `config.defaultTargets`
 */
export function resolverContasDestino(
  item: { character_name: string; target_accounts?: VideoTargetAccount[] },
  config: {
    defaultTargets: VideoTargetAccount[];
    characterTargets: Record<string, VideoTargetAccount[]>;
  },
): VideoTargetAccount[] {
  if (Array.isArray(item.target_accounts) && item.target_accounts.length > 0) {
    return deduplicarContas(item.target_accounts);
  }

  const personagemNormalizado = item.character_name.trim().toLowerCase();
  if (personagemNormalizado && config.characterTargets) {
    for (const [chave, contas] of Object.entries(config.characterTargets)) {
      if (chave.trim().toLowerCase() === personagemNormalizado && Array.isArray(contas) && contas.length > 0) {
        return deduplicarContas(contas);
      }
    }
  }

  if (Array.isArray(config.defaultTargets) && config.defaultTargets.length > 0) {
    return deduplicarContas(config.defaultTargets);
  }

  return [];
}

interface SlotHorario {
  label: string;
  hour: number;
  minute: number;
  totalMinutes: number;
}

interface PartesDataLocal {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
  second: number;
}

function criarFormatter(timezone: string): Intl.DateTimeFormat {
  try {
    return new Intl.DateTimeFormat("en-CA", {
      timeZone: timezone,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
      hourCycle: "h23",
    });
  } catch {
    return new Intl.DateTimeFormat("en-CA", {
      timeZone: "America/Sao_Paulo",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
      hourCycle: "h23",
    });
  }
}

function extrairPartesLocais(data: Date, formatter: Intl.DateTimeFormat): PartesDataLocal {
  const parts = formatter.formatToParts(data);
  const mapa = new Map<string, string>();
  for (const part of parts) {
    if (part.type !== "literal") {
      mapa.set(part.type, part.value);
    }
  }

  const rawHour = Number(mapa.get("hour") ?? "0");
  return {
    year: Number(mapa.get("year") ?? "1970"),
    month: Number(mapa.get("month") ?? "1"),
    day: Number(mapa.get("day") ?? "1"),
    hour: rawHour === 24 ? 0 : rawHour,
    minute: Number(mapa.get("minute") ?? "0"),
    second: Number(mapa.get("second") ?? "0"),
  };
}

function formatarChaveDia(year: number, month: number, day: number): string {
  const m = String(month).padStart(2, "0");
  const d = String(day).padStart(2, "0");
  return `${year}-${m}-${d}`;
}

function formatarHoraMinuto(hour: number, minute: number): string {
  return `${String(hour).padStart(2, "0")}:${String(minute).padStart(2, "0")}`;
}

/**
 * Converte data/hora local (YYYY-MM-DD HH:MM) no fuso especificado para instante UTC.
 * Faz duas passagens de ajuste para permanecer exata em transições de horário de verão.
 */
function localParaUtc(
  year: number,
  month: number,
  day: number,
  hour: number,
  minute: number,
  formatter: Intl.DateTimeFormat,
): Date {
  const guessUtcMs = Date.UTC(year, month - 1, day, hour, minute, 0, 0);

  const p1 = extrairPartesLocais(new Date(guessUtcMs), formatter);
  const shown1Ms = Date.UTC(p1.year, p1.month - 1, p1.day, p1.hour, p1.minute, p1.second, 0);
  const offset1Ms = shown1Ms - guessUtcMs;
  const adjusted1Ms = guessUtcMs - offset1Ms;

  const p2 = extrairPartesLocais(new Date(adjusted1Ms), formatter);
  const shown2Ms = Date.UTC(p2.year, p2.month - 1, p2.day, p2.hour, p2.minute, p2.second, 0);
  const offset2Ms = shown2Ms - adjusted1Ms;

  return new Date(guessUtcMs - offset2Ms);
}

/** O calendário da aprovação segue o mesmo fuso da grade automática. */
export function fusoDaGrade(timezone?: string | null): string {
  return criarFormatter(timezone || "America/Sao_Paulo").resolvedOptions().timeZone;
}

export function horarioNaGrade(instante: Date, timezone: string): string {
  const p = extrairPartesLocais(instante, criarFormatter(timezone));
  return formatarChaveDia(p.year, p.month, p.day) + "T" + formatarHoraMinuto(p.hour, p.minute);
}

/** Rejeita lacunas e horas repetidas na troca de horário de verão. */
export function agendamentoManualUtc(valor: string, timezone: string): string | null {
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(valor)) return null;
  const year = Number(valor.slice(0, 4));
  const month = Number(valor.slice(5, 7));
  const day = Number(valor.slice(8, 10));
  const hour = Number(valor.slice(11, 13));
  const minute = Number(valor.slice(14, 16));
  const formatter = criarFormatter(timezone);
  const utc = localParaUtc(year, month, day, hour, minute, formatter);
  if (horarioNaGrade(utc, timezone) !== valor) return null;

  // Se o deslocamento mudou no dia, verificar também a outra ocorrência possível.
  const offset = (ms: number) => {
    const p = extrairPartesLocais(new Date(ms), formatter);
    return Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second) - ms;
  };
  const ms = utc.getTime();
  for (const vizinho of [ms - 86_400_000, ms + 86_400_000]) {
    const diferenca = offset(ms) - offset(vizinho);
    if (diferenca && horarioNaGrade(new Date(ms + diferenca), timezone) === valor) return null;
  }
  return utc.toISOString();
}

function normalizarSlots(publishSlots: readonly string[], dailyLimit: number): SlotHorario[] {
  const fonte = publishSlots.length > 0 ? publishSlots : DEFAULT_PUBLISH_SLOTS;
  const vistos = new Set<string>();
  const validos: SlotHorario[] = [];

  for (const bruto of fonte) {
    const limpo = bruto.trim();
    const m = limpo.match(SLOT_HHMM_RE);
    if (!m?.[1] || !m[2]) continue;
    if (vistos.has(limpo)) continue;
    vistos.add(limpo);
    const hour = Number(m[1]);
    const minute = Number(m[2]);
    validos.push({
      label: limpo,
      hour,
      minute,
      totalMinutes: hour * 60 + minute,
    });
  }

  const base =
    validos.length > 0
      ? validos
      : DEFAULT_PUBLISH_SLOTS.map((s) => {
          const [h, m] = s.split(":").map(Number);
          const hour = h ?? 9;
          const minute = m ?? 0;
          return { label: s, hour, minute, totalMinutes: hour * 60 + minute };
        });

  return base.slice(0, dailyLimit).sort((a, b) => a.totalMinutes - b.totalMinutes);
}

export interface CalcularGradeParams {
  quantidade: number;
  dailyLimit: number;
  publishSlots: string[];
  timezone: string;
  jaAgendadosIso: string[];
  agora?: Date;
  minLeadMinutes?: number;
}

/**
 * Calcula os próximos `quantidade` timestamps ISO UTC respeitando:
 * - limite diário (`1..10`) no calendário local do `timezone`;
 * - primeiros `dailyLimit` horários de `publishSlots`, ordenados crescentemente;
 * - antecedência mínima (`minLeadMinutes`, padrão 5 min) a partir de `agora`;
 * - horários já ocupados e dias que já atingiram `dailyLimit` em `jaAgendadosIso`.
 */
export function calcularProximosHorariosDaGrade(params: CalcularGradeParams): string[] {
  const quantidade = Math.floor(params.quantidade);
  if (quantidade <= 0) return [];

  const dailyLimit = Math.max(1, Math.min(10, Math.floor(params.dailyLimit || 1)));
  const minLeadMinutes = params.minLeadMinutes ?? 5;
  const agora = params.agora ?? new Date();
  const cutoffMs = agora.getTime() + minLeadMinutes * 60_000;
  const formatter = criarFormatter(params.timezone || "America/Sao_Paulo");

  const slotsAtivos = normalizarSlots(params.publishSlots, dailyLimit);
  if (slotsAtivos.length === 0) return [];

  const contagemPorDia = new Map<string, number>();
  const slotsOcupados = new Set<string>();

  for (const iso of params.jaAgendadosIso) {
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) continue;
    const partes = extrairPartesLocais(d, formatter);
    const chaveDia = formatarChaveDia(partes.year, partes.month, partes.day);
    const chaveSlot = `${chaveDia}@${formatarHoraMinuto(partes.hour, partes.minute)}`;
    contagemPorDia.set(chaveDia, (contagemPorDia.get(chaveDia) ?? 0) + 1);
    slotsOcupados.add(chaveSlot);
  }

  const hojeLocal = extrairPartesLocais(agora, formatter);
  const resultado: string[] = [];
  const maxDias = Math.max(365, Math.ceil(quantidade / slotsAtivos.length) + 365);

  for (let offsetDia = 0; offsetDia < maxDias && resultado.length < quantidade; offsetDia += 1) {
    const dataCalendario = new Date(
      Date.UTC(hojeLocal.year, hojeLocal.month - 1, hojeLocal.day + offsetDia),
    );
    const year = dataCalendario.getUTCFullYear();
    const month = dataCalendario.getUTCMonth() + 1;
    const day = dataCalendario.getUTCDate();
    const chaveDia = formatarChaveDia(year, month, day);

    let usadosNoDia = contagemPorDia.get(chaveDia) ?? 0;
    if (usadosNoDia >= dailyLimit) continue;

    for (const slot of slotsAtivos) {
      if (usadosNoDia >= dailyLimit || resultado.length >= quantidade) break;

      const chaveSlot = `${chaveDia}@${slot.label}`;
      if (slotsOcupados.has(chaveSlot)) continue;

      const instanteUtc = localParaUtc(year, month, day, slot.hour, slot.minute, formatter);
      if (instanteUtc.getTime() < cutoffMs) continue;

      resultado.push(instanteUtc.toISOString());
      slotsOcupados.add(chaveSlot);
      usadosNoDia += 1;
      contagemPorDia.set(chaveDia, usadosNoDia);
    }
  }

  return resultado;
}
