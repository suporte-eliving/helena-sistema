"use client";

import Link from "next/link";
import { tagDeIdioma } from "@/lib/i18n/datas";
import { traduzir } from "@/lib/i18n/dicionario";
import { cn } from "@/lib/utils";
import { useT } from "@/hooks/i18n/useT";
import { useState } from "react";
import { Images, ImageOff, CalendarClock, ArrowUpRight } from "lucide-react";

export type FilaImagens = {
  orgId: string;
  truncated: boolean;
  pagination?: { offset: number; nextOffset: number | null; total: number };
  items: ImagemEditorial[];
};
export type ImagemEditorial = {
  id: string;
  title: string;
  status: string;
  scheduledFor: string | null;
  requiresReconciliation?: boolean;
  variesByDestination?: boolean;
  timeZone?: string | null;
  brand: string | null;
  brandId?: string | null;
  caption: string;
  updatedAt: string;
  images: Array<{ url: string | null; alt: string }>;
  destinations: string[];
};

const desconhecido: [string, string] = ["Em conferência", "En verificación"];
const rotulos: Record<string, [string, string]> = {
  draft: ["Rascunho", "Borrador"],
  review: ["Em aprovação", "En revisión"],
  approved: ["Aprovado", "Aprobado"],
  changes_requested: ["Ajustes solicitados", "Cambios solicitados"],
  scheduled: ["Agendado", "Programado"],
  processing: ["Em publicação", "En publicación"],
  published: ["Publicado", "Publicado"],
  partial: ["Falha parcial", "Fallo parcial"],
  failed: ["Com erro", "Con error"],
  cancelled: ["Cancelado", "Cancelado"],
  unknown: desconhecido,
};

export function estadoImagem(post: ImagemEditorial) {
  if (post.requiresReconciliation || (post.status === "scheduled" &&
      (!post.scheduledFor || !Number.isFinite(Date.parse(post.scheduledFor))))) return "unknown";
  return post.status;
}

export function abaImagem(post: ImagemEditorial) {
  switch (estadoImagem(post)) {
    case "scheduled": return "scheduled_approved";
    case "review": return "pending_approval";
    case "draft": return "draft";
    case "published": return "published";
    case "cancelled": return "cancelled";
    case "changes_requested": return "rejected";
    case "failed":
    case "partial": return "failed";
    default: return "other";
  }
}

const uuid = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;
export function marcasDaFila(items: ImagemEditorial[]) {
  const marcas = new Map<string, string>();
  let semMarca = false;
  for (const item of items) {
    if (item.brandId === null) semMarca = true;
    else if (item.brandId && uuid.test(item.brandId) && item.brand?.trim()) {
      marcas.set(item.brandId, item.brand.trim());
    }
  }
  const opcoes = [...marcas].sort(([idA, a], [idB, b]) => a.localeCompare(b) || idA.localeCompare(idB));
  return { opcoes, semMarca };
}

export function filtrarImagens(items: ImagemEditorial[], termo: string, marca = "all") {
  const normalizar = (s: string) => s.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();
  const busca = normalizar(termo.trim());
  const tempo = (post: ImagemEditorial) => estadoImagem(post) === "scheduled" && post.scheduledFor
    ? Date.parse(post.scheduledFor) : Number.POSITIVE_INFINITY;
  return items.filter((item) => marca === "all" ||
    (marca === "none" ? item.brandId === null : item.brandId === marca)).filter((item) => !busca ||
    normalizar([item.title, item.caption, item.brand, ...item.destinations, ...item.images.map(x => x.alt)].join(" ")).includes(busca))
    .sort((a, b) => tempo(a) - tempo(b) || b.updatedAt.localeCompare(a.updatedAt));
}

function horario(post: ImagemEditorial, es: boolean, completo = false) {
  if (estadoImagem(post) !== "scheduled" || !post.scheduledFor) return null;
  const data = new Date(post.scheduledFor);
  const formatar = (timeZone: string) => new Intl.DateTimeFormat(tagDeIdioma(es ? "es" : "pt-BR"), {
    timeZone, day: "2-digit", month: "short", year: completo ? "numeric" : undefined,
    hour: "2-digit", minute: "2-digit", hourCycle: "h23", timeZoneName: completo ? "short" : undefined,
  }).format(data);
  try { return formatar(post.timeZone || "America/Sao_Paulo"); }
  catch { return formatar("UTC"); }
}

export function fotoValida(url: string | null, pagina: string, supabase: string | undefined) {
  if (!url) return false;
  try {
    const u = new URL(url);
    if (u.username || u.password) return false;
    if (u.protocol === "https:") return true;
    // Em homologação a porta do Storage acompanha a instalação local do Supabase.
    if (u.protocol !== "http:" || !supabase || !u.pathname.startsWith("/storage/v1/object/sign/")) return false;
    const local = (host: string) => ["127.0.0.1", "localhost", "[::1]"].includes(host);
    const origem = new URL(supabase);
    return local(pagina) && local(u.hostname) && u.origin === origem.origin;
  } catch { return false; }
}

function useTextoImagem(es: boolean) {
  const t = useT();
  return es ? (texto: string) => traduzir(texto, "es") : t;
}

function Foto({ foto, titulo, es, mini = false }: {
  foto?: ImagemEditorial["images"][number]; titulo: string; es: boolean; mini?: boolean;
}) {
  const t = useTextoImagem(es);
  const [falha, setFalha] = useState<string | null>(null);
  const url = foto?.url;
  if (!url || !fotoValida(url, typeof window === "undefined" ? "" : window.location.hostname, process.env.NEXT_PUBLIC_SUPABASE_URL) || falha === url) return (
    <span className="flex h-full flex-col items-center justify-center gap-2 px-2 text-xs text-muted-foreground">
      <ImageOff className="size-5" aria-hidden="true" />
      <span className={mini ? "sr-only" : undefined}>{t("Prévia indisponível")}</span>
    </span>
  );
  // URLs assinadas de curta duração não passam pelo cache do otimizador.
  return (
    // eslint-disable-next-line @next/next/no-img-element
    <img src={url} width={mini ? 56 : 480} height={mini ? 56 : 480} alt={mini ? "" : foto?.alt || titulo} loading={mini ? "lazy" : "eager"}
      referrerPolicy="no-referrer" onError={() => setFalha(url)}
      className={mini ? "size-full object-cover" : "size-full object-contain"} />
  );
}

function estadoTexto(post: ImagemEditorial, es: boolean) {
  const estado = estadoImagem(post);
  return (Object.hasOwn(rotulos, estado) ? rotulos[estado] ?? desconhecido : desconhecido)[es ? 1 : 0];
}

export function LinhaImagem({ post, ativa, selecionar, es }: {
  post: ImagemEditorial; ativa: boolean; selecionar: () => void; es: boolean;
}) {
  const t = useTextoImagem(es);
  const hora = horario(post, es);
  return (
    <button type="button" aria-pressed={ativa} onClick={selecionar}
      className={`flex w-full items-center gap-3 p-3 text-left transition-colors focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring ${ativa ? "bg-primary/8 ring-1 ring-inset ring-primary/30" : "hover:bg-muted/40"}`}>
      <span className="size-14 shrink-0 overflow-hidden rounded-lg border bg-muted">
        <Foto foto={post.images[0]} titulo={post.title} mini es={es} />
      </span>
      <span className="min-w-0 flex-1 space-y-1">
        <span className="flex items-center gap-1.5 text-[11px] font-medium text-primary">
          <Images className="size-3.5" aria-hidden="true" />
          {post.images.length > 1 ? t("Carrossel") + " · " + post.images.length : t("Imagem")}
          <span className="truncate text-muted-foreground">{post.brand}</span>
        </span>
        <span className="line-clamp-2 [overflow-wrap:anywhere] text-sm font-semibold leading-snug">{post.title}</span>
        <span className="flex flex-wrap items-center gap-x-2 text-xs text-muted-foreground">
          <span>{estadoTexto(post, es)}</span>
          {hora ? <time dateTime={post.scheduledFor ?? undefined} className="font-medium tabular-nums text-foreground">{hora}</time> : null}
        </span>
      </span>
    </button>
  );
}

export function PreviaImagem({ post, empresa, orgId, es }: {
  post: ImagemEditorial; empresa: string; orgId?: string; es: boolean;
}) {
  const t = useTextoImagem(es);
  const [indice, mudar] = useState(0);
  const selecionada = indice < post.images.length ? indice : 0;
  const hora = horario(post, es, true);
  const estado = estadoImagem(post);
  const editar = estado === "draft" || estado === "changes_requested";
  const revisar = estado === "review";
  const escopo = orgId && uuid.test(orgId) ? "&organization_id=" + orgId : "";
  const url = revisar ? "/app/marketing/aprovacoes?post=" + encodeURIComponent(post.id) + escopo
    : editar ? "/app/marketing/postagens?editar=" + encodeURIComponent(post.id) + escopo
    : orgId && uuid.test(orgId) && uuid.test(post.id)
      ? "/app/marketing/postagens?post=" + post.id + "&organization_id=" + orgId
    : "/app/marketing/postagens?q=" + encodeURIComponent(post.title);
  return (
    <article className="overflow-hidden rounded-xl border bg-surface shadow-xs">
      <div className="flex flex-wrap items-center justify-between gap-3 border-b px-4 py-3 lg:py-2">
        <div className="min-w-0">
          <p className="text-xs font-medium text-muted-foreground">{empresa}{post.brand ? " · " + post.brand : ""}</p>
          <h2 className="mt-1 [overflow-wrap:anywhere] text-lg font-semibold">{post.title}</h2>
        </div>
        <div className="flex flex-wrap items-center gap-3">
          <span className="rounded-full bg-primary/10 px-3 py-1 text-xs font-medium text-primary">{estadoTexto(post, es)}</span>
          <Link href={url} prefetch={false}
            className="inline-flex min-h-9 shrink-0 items-center justify-center gap-2 rounded-lg bg-primary px-3 py-2 text-sm font-medium text-primary-foreground hover:bg-primary/90 focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2">
            {revisar ? t("Revisar postagem") : editar ? t("Editar postagem") : t("Ver postagem")}
            <ArrowUpRight className="size-4" aria-hidden="true" />
          </Link>
        </div>
      </div>
      <div className="grid gap-4 p-4 lg:grid-cols-[minmax(0,1fr)_minmax(220px,0.9fr)] lg:pt-3">
        <div className="min-w-0">
          <div
            className={cn(
              "h-[clamp(185px,calc(100dvh-526px),440px)] overflow-hidden rounded-lg border bg-muted/40",
              post.images.length > 1 && "lg:h-[clamp(185px,calc(100dvh-550px),440px)]",
            )}
          >
            <Foto foto={post.images[selecionada]} titulo={post.title} es={es} />
          </div>
          {post.images.length > 1 && (
            <div className="mt-3 flex flex-wrap gap-2 lg:mt-2">
              {post.images.map((foto, pos) => (
                <button key={pos} type="button" aria-label={(es ? "Imagen " : "Imagem ") + (pos + 1)}
                  aria-pressed={selecionada === pos} onClick={() => mudar(pos)}
                  className="size-12 overflow-hidden rounded-md border bg-muted focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 aria-pressed:ring-2 aria-pressed:ring-primary">
                  <Foto foto={foto} titulo={post.title} mini es={es} />
                </button>
              ))}
            </div>
          )}
        </div>
        <div className="flex min-w-0 flex-col gap-3">
          <div className="rounded-lg border bg-muted/25 p-3">
            <div className="flex items-center gap-2 text-xs text-muted-foreground">
              <CalendarClock className="size-4" aria-hidden="true" />{t("Agendamento")}
            </div>
            <p className="mt-1.5 text-sm font-semibold">
              {hora ? <time dateTime={post.scheduledFor ?? undefined}>{hora}</time>
                : estado === "unknown" ? t("Confira a entrega antes de reenviar")
                : estado === "cancelled" ? t("Confira a situação de cada destino em Ver postagem.")
                : estado === "draft" || estado === "review" || estado === "approved" || estado === "changes_requested"
                  ? t("Sem horário confirmado") : estadoTexto(post, es)}
            </p>
          </div>
          <div>
            <p className="text-xs text-muted-foreground">Destinos</p>
            <p className="mt-1 break-words text-sm font-medium">{post.destinations.join(" · ") || t("Sem destino")}</p>
          </div>
          <div>
            <p className="text-xs text-muted-foreground">{t("Legenda")}</p>
            <p className="mt-1 max-h-44 overflow-y-auto whitespace-pre-wrap break-words text-sm leading-relaxed lg:max-h-[clamp(46px,calc(100dvh-722px),176px)]">
              {post.variesByDestination
                ? t("A legenda varia por destino.")
                : post.caption || "—"}
            </p>
          </div>

        </div>
      </div>
    </article>
  );
}
