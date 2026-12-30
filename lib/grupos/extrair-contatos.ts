/**
 * Extração de contatos participantes de grupos do WhatsApp.
 *
 * Reaproveita o mesmo seam de canal (`listGroupParticipants`), a mesma RPC
 * atômica de criação de contato (`fn_upsert_wa_contact`), a mesma trava LGPD
 * (`fn_titular_apagado_a_pedido`), a mesma normalização de telefone/etiquetas
 * (`canonicalPhoneBR`, `phoneLookupVariants`, `normalizarTag`, `normalizarTags`)
 * e o mesmo gerador de CSV (`csvDosContatos`) do resto do CRM.
 *
 * Nenhuma referência a nome de provider entra neste arquivo (invariante 1 da
 * doutrina de restrição de canal).
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Pool } from "pg";

import { audit as auditReal } from "@/lib/audit";
import type { ChannelGroupParticipant } from "@/lib/channels";
import { contatosDonosDosExtras } from "@/lib/channels/contato-por-telefone";
import { canonicalPhoneBR, phoneLookupVariants } from "@/lib/channels/phone-variants";
import { csvDosContatos, type ContatoParaExportar } from "@/lib/contacts/exportar";
import { normalizarTag, normalizarTags } from "@/lib/contacts/tag-normalizada";
import { logger } from "@/lib/logger";

export const ORIGEM_GRUPO_WHATSAPP = "whatsapp_grupo";
/** Teto de contatos gravados/etiquetados por chamada HTTP (evita timeout em grupos de 1000+ membros). */
export const TETO_IMPORTACAO_POR_LOTE = 300;
/** Máximo de etiquetas preservadas por contato (mesma régua do importador CSV). */
const TETO_DE_TAGS_POR_CONTATO = 20;
const TAMANHO_LOTE_CONSULTA = 100;

export interface CandidatoDeGrupo {
  /** Telefone E.164 com `+`, já canonizado para o Brasil quando aplicável. */
  telefone: string;
  /** Identidades opacas para consultar o apagamento. Nunca viram telefone nem coluna do CSV. */
  lids: string[];
  /** Destino canônico do número. */
  chatId: string;
  /** Etiquetas normalizadas dos grupos onde este número apareceu. */
  tags: string[];
  /** `true` se o participante é administrador em pelo menos um dos grupos extraídos. */
  isAdmin: boolean;
}

export interface ResumoDaExtracao {
  grupos_processados: number;
  total_participantes: number;
  com_telefone: number;
  sem_telefone: number;
  proprio_numero: number;
  duplicados_no_lote: number;
  importados: number;
  atualizados_com_tag: number;
  ja_existentes: number;
  ignorados_lgpd: number;
  erros: number;
  truncado: boolean;
  proximo_offset: number | null;
  tags_aplicadas: string[];
}

export interface ResultadoDaExtracao {
  modo: "importar" | "csv";
  resumo: ResumoDaExtracao;
  csv?: string;
  filename?: string;
}

export interface ContatoExistenteNoCrm {
  id: string;
  phoneNumber: string | null;
  name: string | null;
  displayName: string | null;
  tags: string[];
}

export interface DepsDeExtracaoDeGrupos {
  listGroupParticipants(groupChatId: string): Promise<ChannelGroupParticipant[]>;
  buscarContatosPorTelefones(
    organizationId: string,
    variantes: string[],
  ): Promise<Map<string, ContatoExistenteNoCrm>>;
  titularApagadoAPedido(organizationId: string, telefone: string, lid: string | null): Promise<boolean>;
  gravarContato(entrada: EntradaDeGravacao): Promise<EstadoDaGravacao>;
  audit: (entry: Parameters<typeof auditReal>[0]) => Promise<void>;
}

/**
 * Converte um participante retornado pelo canal em `{ telefone, chatId }` E.164,
 * ou `null` quando o WhatsApp ocultou o telefone (apenas `@lid`).
 */
export function extrairTelefoneDoParticipante(
  p: ChannelGroupParticipant,
): { telefone: string; chatId: string } | null {
  const bruto = p.phoneNumber ?? (p.id.endsWith("@c.us") || p.id.endsWith("@s.whatsapp.net") ? p.id : null);
  if (!bruto || !/^\+?\d+(?::\d+)?(?:@(?:c\.us|s\.whatsapp\.net))?$/.test(bruto)) return null;
  const local = bruto.split("@")[0]?.split(":")[0] ?? "";
  const digitos = local.replace(/\D/g, "");
  if (digitos.length < 8 || digitos.length > 15) return null;
  const e164 = canonicalPhoneBR(`+${digitos}`);
  const canonDigitos = e164.replace(/\D/g, "");
  return { telefone: e164, chatId: `${canonDigitos}@c.us` };
}

/** Gera etiqueta normalizada para o grupo (ou aplica a etiqueta personalizada). */
export function tagParaGrupo(
  subject: string | null | undefined,
  tagPersonalizada?: string | null,
): string {
  if (tagPersonalizada && tagPersonalizada.trim() !== "") {
    const custom = normalizarTag(tagPersonalizada);
    if (custom !== "") return custom;
  }
  const limpo = (subject ?? "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-zA-Z0-9\s_-]+/g, " ")
    .trim()
    .replace(/\s+/g, "-")
    .toLowerCase();
  if (!limpo) return "grupo-whatsapp";
  return normalizarTag(`grupo-${limpo}`);
}

function nomeDoArquivoCsv(grupos: Array<{ subject: string | null }>, tagPersonalizada?: string | null): string {
  const base =
    tagPersonalizada && tagPersonalizada.trim() !== ""
      ? tagPersonalizada
      : grupos.length === 1
        ? (grupos[0]?.subject ?? "grupo")
        : `grupos-${grupos.length}`;
  const slug =
    base
      .normalize("NFD")
      .replace(/[\u0300-\u036f]/g, "")
      .replace(/[^a-zA-Z0-9_-]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .toLowerCase()
      .slice(0, 48) || "grupos";
  const hoje = new Date().toISOString().slice(0, 10);
  return `contatos-${slug}-${hoje}.csv`;
}

function mesclarTags(atuais: readonly string[], novas: readonly string[]): { mudou: boolean; tags: string[] } {
  const normalizadasAtuais = normalizarTags(atuais);
  const conjunto = new Set(normalizadasAtuais);
  const combinadas = [...normalizadasAtuais];
  let mudou = false;
  for (const tag of normalizarTags(novas)) {
    if (conjunto.has(tag)) continue;
    if (combinadas.length >= TETO_DE_TAGS_POR_CONTATO) break;
    conjunto.add(tag);
    combinadas.push(tag);
    mudou = true;
  }
  return { mudou, tags: combinadas };
}

type EntradaDeGravacao = {
  organizationId: string;
  requestId: string;
  candidato: CandidatoDeGrupo;
};

type EstadoDaGravacao = "criado" | "etiquetado" | "existente" | "apagado";

export class ExtracaoIndisponivel extends Error {}

/**
 * Uma transação curta por telefone. O mesmo cadeado do gatilho de contatos
 * serializa o cadastro e a inclusão de números extras. O FOR UPDATE lê as
 * etiquetas DEPOIS de obter a ficha, inclusive quando outro grupo chegou antes.
 * O upsert sozinho não distingue cadastro novo de reencontro.
 */
async function gravarContato(
  pool: Pool,
  { organizationId, requestId, candidato }: EntradaDeGravacao,
): Promise<EstadoDaGravacao> {
  const db = await pool.connect();
  let erro: Error | undefined;
  try {
    await db.query("begin");
    await db.query(
      `select pg_advisory_xact_lock(hashtextextended(
         'telefone:' || $1::uuid::text || ':' || public.fn_telefone_canonico($2), 0))`,
      [organizationId, candidato.telefone],
    );
    const contatos = await db.query<{ id: string; tags: string[]; is_anonymized: boolean }>(
      `select c.id, c.tags, c.is_anonymized from public.contacts c
        where c.organization_id = $1 and c.is_merged_into is null
          and (c.phone_number = any($2::text[]) or exists (
            select 1 from public.contact_phones t where t.organization_id = $1
            and t.contact_id = c.id and t.phone_number = public.fn_telefone_canonico($3)
          )) order by c.id for update of c`,
      [organizationId, phoneLookupVariants(candidato.telefone), candidato.telefone],
    );
    // Havendo duas fichas para o mesmo número, não escolher uma arbitrariamente.
    if (contatos.rows.length > 1) throw new Error("contato_ambiguo");
    const atual = contatos.rows[0];
    const { rows } = await db.query<{ apagado: boolean }>(
      `select bool_or(public.fn_titular_apagado_a_pedido($1, $2, lid)) as apagado
         from unnest($3::text[]) as ids(lid)`,
      [organizationId, candidato.telefone, candidato.lids.length ? candidato.lids : [null]],
    );
    const apagado = rows[0]?.apagado;
    if (typeof apagado !== "boolean") throw new ExtracaoIndisponivel();
    if (apagado || atual?.is_anonymized) {
      await db.query("rollback");
      return "apagado";
    }

    const { mudou, tags } = mesclarTags(atual?.tags ?? [], candidato.tags);
    if (atual && !mudou) {
      await db.query("commit");
      return "existente";
    }
    let contactId = atual?.id;
    if (!contactId) {
      // Não promover o LID de um participante a identidade de uma ficha:
      // ele é usado apenas na verificação de apagamento.
      const novo = await db.query<{ id: string }>(
        "select public.fn_upsert_wa_contact($1, 'phone', $2, null, $3, null) as id",
        [organizationId, candidato.telefone, candidato.chatId],
      );
      contactId = novo.rows[0]?.id;
      if (!contactId) throw new Error("contato_sem_recibo");
    }
    const alterado = await db.query(
      `update public.contacts set tags = $3, source = case when $4::boolean then $5 else source end
        where organization_id = $1 and id = $2 and is_merged_into is null and not is_anonymized
          and (not $4::boolean or (created_at = transaction_timestamp() and source = 'whatsapp'))`,
      [organizationId, contactId, tags, !atual, ORIGEM_GRUPO_WHATSAPP],
    );
    if (alterado.rowCount !== 1) throw new Error("contato_alterado");
    if (!atual) {
      await db.query(
        "select public.emit_event('contact.created', 'contact', $1, $2::jsonb, $3::jsonb, $4)",
        [
          contactId,
          { source: ORIGEM_GRUPO_WHATSAPP, has_phone: true, extracted_from_group: true },
          { request_id: requestId, actor_type: "user" },
          organizationId,
        ],
      );
    }
    await db.query("commit");
    return atual ? "etiquetado" : "criado";
  } catch (e) {
    erro = e instanceof Error ? e : new Error("falha_na_gravacao");
    await db.query("rollback").catch(() => {});
    throw erro;
  } finally {
    db.release(erro);
  }
}

export async function extrairContatosDosGrupos(
  deps: DepsDeExtracaoDeGrupos,
  e: {
    organizationId: string;
    actorUserId: string;
    requestId: string;
    sessionPhone: string | null;
    grupos: Array<{ chatId: string; subject: string | null }>;
    modo: "importar" | "csv";
    tagPersonalizada?: string | null;
    offset?: number;
  },
): Promise<ResultadoDaExtracao> {
  const offset = Math.max(0, e.offset ?? 0);
  const proprioVariantes = new Set<string>(
    e.sessionPhone ? phoneLookupVariants(canonicalPhoneBR(e.sessionPhone)) : [],
  );

  let totalParticipantes = 0;
  let semTelefone = 0;
  let proprioNumero = 0;
  let duplicadosNoLote = 0;

  // Mapa por telefone canônico (dedup no lote, acumulando tags de todos os grupos)
  const porTelefone = new Map<string, CandidatoDeGrupo>();
  const varianteParaChave = new Map<string, string>();
  const tagsUsadas = new Set<string>();

  for (const grupo of e.grupos) {
    const tag = tagParaGrupo(grupo.subject, e.tagPersonalizada);
    tagsUsadas.add(tag);
    const participantes = await deps.listGroupParticipants(grupo.chatId);
    totalParticipantes += participantes.length;

    for (const p of participantes) {
      const tel = extrairTelefoneDoParticipante(p);
      if (!tel) {
        semTelefone += 1;
        continue;
      }
      const variantes = phoneLookupVariants(tel.telefone);
      if (variantes.some((v) => proprioVariantes.has(v))) {
        proprioNumero += 1;
        continue;
      }
      const lid = p.id.endsWith("@lid") ? p.id : null;
      const chaveExistente = variantes.map((v) => varianteParaChave.get(v)).find(Boolean);
      if (chaveExistente) {
        duplicadosNoLote += 1;
        const item = porTelefone.get(chaveExistente)!;
        if (!item.tags.includes(tag)) item.tags.push(tag);
        if (lid && !item.lids.includes(lid)) item.lids.push(lid);
        if (p.isAdmin) item.isAdmin = true;
        continue;
      }
      const candidato: CandidatoDeGrupo = {
        telefone: tel.telefone,
        chatId: tel.chatId,
        lids: lid ? [lid] : [],
        tags: [tag],
        isAdmin: p.isAdmin,
      };
      porTelefone.set(tel.telefone, candidato);
      for (const v of variantes) varianteParaChave.set(v, tel.telefone);
    }
  }

  // A ordem por telefone estabiliza os offsets enquanto o conjunto de participantes não muda.
  const candidatos = [...porTelefone.values()].sort((a, b) => a.telefone.localeCompare(b.telefone));

  const resumo: ResumoDaExtracao = {
    grupos_processados: e.grupos.length,
    total_participantes: totalParticipantes,
    com_telefone: candidatos.length,
    sem_telefone: semTelefone,
    proprio_numero: proprioNumero,
    duplicados_no_lote: duplicadosNoLote,
    importados: 0,
    atualizados_com_tag: 0,
    ja_existentes: 0,
    ignorados_lgpd: 0,
    erros: 0,
    truncado: false,
    proximo_offset: null,
    tags_aplicadas: [...tagsUsadas],
  };

  // O telefone ou qualquer um dos LIDs ligados a ele podem estar revogados.
  // Conferir a fatia inteira antes de ler nomes ou gravar o primeiro contato.
  const fatia = e.modo === "csv" ? candidatos : candidatos.slice(offset, offset + TETO_IMPORTACAO_POR_LOTE);
  const permitidos: CandidatoDeGrupo[] = [];
  for (let i = 0; i < fatia.length; i += 12) {
    const parte = fatia.slice(i, i + 12);
    const checks = await Promise.all(parte.map(async (c) => {
      for (const lid of c.lids.length ? c.lids : [null]) {
        const apagado = await deps.titularApagadoAPedido(e.organizationId, c.telefone, lid);
        if (typeof apagado !== "boolean") throw new ExtracaoIndisponivel();
        if (apagado) return false;
      }
      return true;
    }));
    parte.forEach((c, j) => {
      if (checks[j]) permitidos.push(c);
      else resumo.ignorados_lgpd += 1;
    });
  }

  if (e.modo === "csv") {
    const existentesPorVariante = new Map<string, ContatoExistenteNoCrm>();
    const variantes = [...new Set(permitidos.flatMap((c) => phoneLookupVariants(c.telefone)))];
    for (let i = 0; i < variantes.length; i += TAMANHO_LOTE_CONSULTA) {
      const mapa = await deps.buscarContatosPorTelefones(
        e.organizationId,
        variantes.slice(i, i + TAMANHO_LOTE_CONSULTA),
      );
      for (const [v, contato] of mapa) existentesPorVariante.set(v, contato);
    }
    const linhas: ContatoParaExportar[] = permitidos.map((c) => {
      const existente = phoneLookupVariants(c.telefone)
        .map((v) => existentesPorVariante.get(v))
        .find(Boolean);
      const tagsFinais = normalizarTags([...c.tags, ...(c.isAdmin ? ["admin-grupo"] : [])]);
      return {
        name: existente?.name ?? null,
        display_name: existente?.displayName ?? null,
        email: null,
        phone_number: c.telefone,
        cpf: null,
        birthdate: null,
        tags: tagsFinais,
      };
    });
    return {
      modo: "csv",
      resumo,
      csv: csvDosContatos(linhas),
      filename: nomeDoArquivoCsv(e.grupos, e.tagPersonalizada),
    };
  }

  // O lote para na primeira falha. Um COMMIT pode ter ocorrido mesmo
  // sem recibo. Não agendar outro lote nem contar a linha como concluída.
  for (const candidato of permitidos) {
    try {
      const estado = await deps.gravarContato({
        organizationId: e.organizationId,
        requestId: e.requestId,
        candidato,
      });
      if (estado === "apagado") resumo.ignorados_lgpd += 1;
      else if (estado === "criado") resumo.importados += 1;
      else {
        resumo.ja_existentes += 1;
        if (estado === "etiquetado") resumo.atualizados_com_tag += 1;
      }
    } catch {
      resumo.erros += 1;
      logger.warn("grupos.extrair: lote interrompido sem confirmação de gravação", {
        organization_id: e.organizationId,
        request_id: e.requestId,
      });
      break;
    }
  }

  if (resumo.erros === 0 && offset + fatia.length < candidatos.length) {
    resumo.truncado = true;
    resumo.proximo_offset = offset + fatia.length;
  }

  await deps.audit({
    action: "contacts.imported",
    actorUserId: e.actorUserId,
    organizationId: e.organizationId,
    resourceType: "contact",
    resourceId: null,
    requestId: e.requestId,
    metadata: {
      origem: ORIGEM_GRUPO_WHATSAPP,
      ...resumo,
    },
  });

  return { modo: "importar", resumo };
}

/** Dependências reais para produção (`admin` bypassa RLS — toda query filtra `organization_id`). */
export function criarDepsDeExtracaoDeGrupos(
  admin: SupabaseClient,
  listGroupParticipants: DepsDeExtracaoDeGrupos["listGroupParticipants"],
  pool?: Pool,
): DepsDeExtracaoDeGrupos {
  return {
    listGroupParticipants,
    buscarContatosPorTelefones: async (organizationId, variantes) => {
      const mapa = new Map<string, ContatoExistenteNoCrm>();
      if (variantes.length === 0) return mapa;
      const { data, error, count } = await admin
        .from("contacts")
        .select("id, phone_number, name, display_name, tags, is_anonymized", { count: "exact" })
        .eq("organization_id", organizationId)
        .not("phone_number", "is", null)
        .is("is_merged_into", null)
        .in("phone_number", variantes);
      if (error || !Array.isArray(data) || count !== data.length) throw new ExtracaoIndisponivel();
      for (const r of data as Array<{
        is_anonymized: boolean;
        id: string;
        phone_number: string | null;
        name: string | null;
        display_name: string | null;
        tags: string[] | null;
      }>) {
        if (r.is_anonymized !== false) throw new ExtracaoIndisponivel();
        const contato: ContatoExistenteNoCrm = {
          id: r.id,
          phoneNumber: r.phone_number,
          name: r.name,
          displayName: r.display_name,
          tags: Array.isArray(r.tags) ? r.tags : [],
        };
        if (r.phone_number) {
          for (const v of phoneLookupVariants(r.phone_number)) mapa.set(v, contato);
        }
      }
      // Também reconhece contatos cujo número está salvo em `contact_phones` (telefone extra).
      const extras = await contatosDonosDosExtras(admin, organizationId, variantes);
      const porId = new Map([...mapa.values()].map((c) => [c.id, c]));
      const idsExtrasFaltando = [...new Set([...extras.values()])].filter(
        (id) => !porId.has(id),
      );
      if (idsExtrasFaltando.length > 0) {
        const { data: extrasRows, error: falhaExtras } = await admin
          .from("contacts")
          .select("id, phone_number, name, display_name, tags, is_anonymized")
          .eq("organization_id", organizationId)
          .is("is_merged_into", null)
          .in("id", idsExtrasFaltando);
        if (falhaExtras || extrasRows?.length !== idsExtrasFaltando.length) throw new ExtracaoIndisponivel();
        for (const r of extrasRows as Array<{
          is_anonymized: boolean;
          id: string;
          phone_number: string | null;
          name: string | null;
          display_name: string | null;
          tags: string[] | null;
        }>) {
          if (r.is_anonymized !== false) throw new ExtracaoIndisponivel();
          porId.set(r.id, {
            id: r.id,
            phoneNumber: r.phone_number,
            name: r.name,
            displayName: r.display_name,
            tags: Array.isArray(r.tags) ? r.tags : [],
          });
        }
      }
      for (const [numero, contactId] of extras) {
        const c = porId.get(contactId);
        if (!c) throw new ExtracaoIndisponivel();
        for (const v of phoneLookupVariants(numero)) mapa.set(v, c);
      }
      return mapa;
    },
    titularApagadoAPedido: async (organizationId, telefone, lid) => {
      const { data, error } = await admin.rpc("fn_titular_apagado_a_pedido" as never, {
        p_org: organizationId,
        p_telefone: telefone,
        p_lid: lid,
      } as never);
      if (error || typeof data !== "boolean") throw new ExtracaoIndisponivel();
      return data;
    },
    gravarContato: async (entrada) => {
      if (!pool) throw new ExtracaoIndisponivel();
      return gravarContato(pool, entrada);
    },
    audit: (entry) => auditReal(entry),
  };
}
