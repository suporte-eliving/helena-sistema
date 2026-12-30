import { agendamento, instante } from "@/lib/marketing/agendamento-editorial";
import { randomUUID } from "node:crypto";
import type { NextRequest } from "next/server";
import { z } from "zod";
import { fail, ok } from "@/lib/api/wrappers";
import { CODIGO_ORG_DIVERGENTE, HEADER_ORG_DA_ABA } from "@/lib/auth/org-da-aba";
import { requireRole } from "@/lib/auth/require-role";
import { getNetworkLabel, isValidIanaTimeZone, postTargetSchema, type PostTargetSelection } from "@/lib/channels/marketing/contracts";
import { caminhoDaMidia, origemDaMidia, previaDaMidia } from "@/lib/marketing/previa-da-midia";
import { createAdminClient } from "@/lib/supabase/admin";

type Row = Record<string, unknown>;
type Db = ReturnType<typeof createAdminClient>;
type Chave = "id" | "storage_path" | "estudio_export_ref";
type Foto = { chave?: Chave; valor: string; alt: string };
type Cartao = {
  id: string; title: string; caption: string; status: string; brandId: string | null;
  updatedAt: string; timeZone?: string; revision: number; approved: boolean; quando: string | null;
  fotos: Foto[]; alvos: PostTargetSelection[]; destinos: string[]; variesByDestination?: true;
};
const uuid = z.string().uuid();
const maxPosts = 200;
const maxLeituras = 2000;
const campos = "id,organization_id,brand_id,entry_kind,status,title,content,media_items,targets,target_overrides,revision,approved_revision,scheduled_for,scheduled_timezone,updated_at";
const midia = "id,organization_id,brand_id,media_type,source_kind,storage_bucket,storage_path,archived_at,estudio_export_ref,estudio_project_id,external_url,alt_text";
const headers = { "Cache-Control": "private, no-store" };

function linha(value: unknown): value is Row {
  return !!value && typeof value === "object" && !Array.isArray(value);
}
function texto(s: unknown) {
  if (typeof s !== "string") return "";
  return s.replace(/https?:\/\/\S+/gi, "[link]").replace(/\bBearer\s+\S+/gi, "[oculto]");
}
function foto(org: string, item: Row): Foto {
  const alt = texto(item.alt_text);
  const vazia = { valor: "", alt };
  // Nunca substituir um arquivo de biblioteca sem acesso por uma URL da entrada.
  if ([item.asset_id, item.storage_path, item.estudio_export_ref, item.url].filter(Boolean).length !== 1 ||
      item.drive_version || item.cover_url || item.cover_storage_path) return vazia;
  if (typeof item.asset_id === "string" && uuid.safeParse(item.asset_id).success) {
    return { chave: "id", valor: item.asset_id, alt };
  }
  const caminho = caminhoDaMidia(org, item.storage_path);
  if (caminho && /^[a-zA-Z0-9_.\/-]{1,500}$/.test(caminho)) {
    return { chave: "storage_path", valor: caminho, alt };
  }
  const ref = item.estudio_export_ref;
  if (typeof ref === "string" && /^[a-zA-Z0-9_-]{1,240}$/.test(ref)) {
    return { chave: "estudio_export_ref", valor: ref, alt };
  }
  // Uma URL externa pode incluir credenciais temporárias. Não a redistribuir.
  return vazia;
}

function cartao(org: string, post: Row): Cartao | null {
  if (post.organization_id !== org || post.entry_kind !== "post" || typeof post.id !== "string" ||
      !uuid.safeParse(post.id).success || typeof post.status !== "string" ||
      typeof post.revision !== "number" || !Number.isSafeInteger(post.revision)) return null;
  const updatedAt = instante(post.updated_at);
  if (!updatedAt) return null;
  const base = Array.isArray(post.media_items) ? post.media_items : [];
  const variantes = linha(post.target_overrides) ? post.target_overrides : {};
  const alvos: PostTargetSelection[] = [];
  const destinos = new Set<string>();
  const fotos = new Map<string, Foto>();
  const legendas = new Set<string>();
  const incluir = (lista: unknown[]) => {
    let encontrou = false;
    for (const item of lista) {
      if (!linha(item) || item.type !== "image") continue;
      encontrou = true;
      const f = foto(org, item);
      const k = JSON.stringify([f.chave, f.valor, f.valor ? "" : f.alt]);
      if (!fotos.has(k)) fotos.set(k, f);
    }
    return encontrou;
  };
  // Mesma precedência da entrega: conexão e destino, destino, rede, conteúdo geral.
  const originais = Array.isArray(post.targets) ? post.targets : [];
  for (const raw of originais) {
    const lido = postTargetSchema.safeParse(raw);
    if (!lido.success) continue;
    const alvo = lido.data;
    const v = variantes[alvo.connection_id + ":" + alvo.destination_id] ??
      variantes[alvo.destination_id] ?? variantes[alvo.platform];
    const lista = linha(v) && Array.isArray(v.media_items) && v.media_items.length ? v.media_items : base;
    if (!incluir(lista)) continue;
    alvos.push(alvo);
    legendas.add(texto(linha(v) && typeof v.custom_content === "string" ? v.custom_content : post.content));
    const rede = alvo.platform.toLowerCase();
    const nome = getNetworkLabel(rede);
    if (typeof nome === "string" && nome !== rede) destinos.add(nome);
  }
  // Rascunhos sem destino usam a base. Um destino que substituiu a foto por vídeo não usa.
  if (!originais.length) incluir(base);
  if (!fotos.size) return null;
  const tz = post.scheduled_timezone;
  return {
    id: post.id, title: texto(post.title), status: post.status, updatedAt,
    caption: legendas.size > 1 ? "" : ([...legendas][0] ?? texto(post.content)),
    ...(legendas.size > 1 ? { variesByDestination: true as const } : {}),
    brandId: typeof post.brand_id === "string" ? post.brand_id : null, revision: post.revision,
    approved: post.approved_revision === post.revision, quando: instante(post.scheduled_for),
    ...(typeof tz === "string" && isValidIanaTimeZone(tz) ? { timeZone: tz } : {}),
    fotos: [...fotos.values()], alvos, destinos: [...destinos],
  };
}

async function lerGrupo(
  db: Db, org: string, tabela: "marketing_media_assets" | "marketing_brands" | "marketing_deliveries",
  camposDoGrupo: string, chave: Chave | "post_id", ids: string[],
) {
  const rows: Row[] = [];
  const unicos = Array.from(new Set(ids));
  for (let i = 0; i < unicos.length; i += 25) {
    const lote = unicos.slice(i, i + 25);
    let consulta = db.from(tabela).select(camposDoGrupo, { count: "exact" })
      .eq("organization_id", org).in(chave, lote);
    if (tabela === "marketing_media_assets") {
      consulta = consulta.eq("media_type", "image").is("archived_at", null);
    }
    const { data, error, count } = await consulta;
    if (error || !Array.isArray(data) || count !== data.length) throw new Error("Leitura incompleta.");
    for (const row of data as unknown as Row[]) {
      if (row.organization_id === org && lote.includes(String(row[chave]))) rows.push(row);
    }
  }
  return rows;
}

export async function GET(req: NextRequest) {
  const requestId = randomUUID();
  const auth = await requireRole("manager", { requestId, resource: "marketing_media", allowPlatformAdmin: "leitura" });
  if (!auth.ok) return auth.response;
  const orgId = auth.org.orgId;
  const aba = req.headers.get(HEADER_ORG_DA_ABA);
  if (!uuid.safeParse(aba).success) return fail("validation_failed", "Informe a empresa da aba.", 422, { requestId, headers });
  if (aba !== orgId) return fail(CODIGO_ORG_DIVERGENTE, "A empresa ativa mudou. Recarregue a página.", 409, { requestId, headers });

  const posicoes = req.nextUrl.searchParams.getAll("offset");
  const valor = posicoes[0] ?? "0";
  const offset = Number(valor);
  if (posicoes.length > 1 || !/^(?:0|[1-9]\d*)$/.test(valor) ||
      !Number.isSafeInteger(offset + maxLeituras)) {
    return fail("validation_failed", "Posição de leitura das imagens inválida.", 422, { requestId, headers });
  }

  try {
    const db = createAdminClient();
    const posts = new Map<string, Cartao>();
    let nextOffset: number | null = null;
    let total: number | undefined;
    let quantidade = 0;
    // A posição é da postagem de origem. Vídeos e outros registros sem foto
    // também ocupam uma linha. Um carrossel entra inteiro em uma única página.
    for (let inicio = offset; inicio < offset + maxLeituras; inicio += 100) {
      const { data, error, count } = await db.from("marketing_posts")
        .select(campos, { count: "exact" }).eq("organization_id", orgId).eq("entry_kind", "post")
        .order("scheduled_for", { ascending: false, nullsFirst: false })
        .order("updated_at", { ascending: false }).order("id", { ascending: true }).range(inicio, inicio + 99);
      if (error || !Array.isArray(data) || count === null || !Number.isSafeInteger(count) ||
          count < 0 || (total !== undefined && total !== count) ||
          (data.length === 0 && inicio < count)) throw new Error("Consulta indisponível.");
      total = count;
      for (const [i, row] of (data as unknown as Row[]).entries()) {
        const p = cartao(orgId, row);
        if (!p || posts.has(p.id)) continue;
        if (posts.size >= maxPosts || (quantidade > 0 && quantidade + p.fotos.length > 500)) {
          // Não consumimos esta linha. Ela abre a próxima página.
          nextOffset = inicio + i;
          break;
        }
        quantidade += p.fotos.length;
        posts.set(p.id, p);
      }
      const lidas = inicio + data.length;
      if (nextOffset !== null || lidas >= count) break;
      if (data.length < 100 || lidas >= offset + maxLeituras) {
        nextOffset = lidas;
        break;
      }
    }
    const lista = [...posts.values()];
    const marcas = new Map<string, string>();
    for (const m of await lerGrupo(db, orgId, "marketing_brands", "id,organization_id,name", "id",
      lista.flatMap((p) => p.brandId && uuid.safeParse(p.brandId).success ? [p.brandId] : []))) {
      marcas.set(String(m.id), texto(m.name));
    }
    const entregas = await lerGrupo(db, orgId, "marketing_deliveries",
      "post_id,organization_id,revision,connection_id,destination_id,platform,provider,status,scheduled_for",
      "post_id", lista.filter((p) => p.status === "scheduled").map((p) => p.id));
    const ativos = new Map<string, Row | null>();
    for (const chave of ["id", "storage_path", "estudio_export_ref"] as const) {
      const valores = lista.flatMap((p) => p.fotos.filter((f) => f.chave === chave).map((f) => f.valor));
      const linhas = await lerGrupo(db, orgId, "marketing_media_assets", midia, chave, valores);
      for (const row of linhas) {
        if (row.archived_at !== null || row.media_type !== "image" || !uuid.safeParse(row.id).success) continue;
        const key = chave + ":" + String(row[chave]);
        ativos.set(key, ativos.has(key) ? null : row);
      }
    }

    const permitidas = new Map<string, Row>();
    for (const p of lista) {
      if (p.brandId !== null && !marcas.has(p.brandId)) continue;
      for (const f of p.fotos) {
        const row = ativos.get(f.chave + ":" + f.valor);
        if (row && (row.brand_id === null || row.brand_id === p.brandId)) permitidas.set(String(row.id), row);
      }
    }
    const assinadas = new Map<string, string | null>();
    const arquivos = [...permitidas];
    for (let i = 0; i < arquivos.length; i += 8) {
      await Promise.all(arquivos.slice(i, i + 8).map(async ([id, row]) => {
        const origem = origemDaMidia(orgId, row);
        if (origem.storage_bucket !== "whatsapp-media" ||
            !origem.storage_path?.startsWith(orgId + "/marketing/") ||
            origem.external_url || row.external_url ||
            !["upload", "estudio_export", "derived_variant"].includes(String(row.source_kind))) return;
        assinadas.set(id, await previaDaMidia(db, orgId, origem));
      }));
    }
    const items = [];
    for (const p of lista) {
      const images = [];
      const vistos = new Set<string>();
      for (const f of p.fotos) {
        const row = ativos.get(f.chave + ":" + f.valor);
        if (!row || (p.brandId !== null && !marcas.has(p.brandId)) ||
            (row.brand_id !== null && row.brand_id !== p.brandId)) {
          images.push({ url: null, alt: "" });
          continue;
        }
        const id = String(row.id);
        if (vistos.has(id)) continue;
        vistos.add(id);
        const url = assinadas.get(id) ?? null;
        images.push({ url, alt: url ? f.alt || texto(row.alt_text) : "" });
      }
      items.push({
        id: p.id, title: p.title, status: p.status, caption: p.caption, brand: p.brandId ? marcas.get(p.brandId) ?? null : null,
        // Uma referência não confirmada nunca equivale a uma postagem sem marca.
        ...(p.brandId === null || marcas.has(p.brandId) ? { brandId: p.brandId } : {}),
        ...(p.variesByDestination ? { variesByDestination: true } : {}),
        updatedAt: p.updatedAt, ...(p.timeZone ? { timeZone: p.timeZone } : {}), images, destinations: p.destinos,
        ...agendamento(orgId, p, entregas),
      });
    }
    const truncated = nextOffset !== null;
    return ok({
      orgId, items, truncated,
      ...(truncated || posicoes.length ? { pagination: { offset, nextOffset, total } } : {}),
    }, { requestId, headers });
  } catch {
    return fail("internal_error", "Não foi possível conferir a fila de imagens.", 500, { requestId, headers });
  }
}
