"use client";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { ArrowRight } from "@/lib/ui/icons";
import { cn } from "@/lib/utils";
import { SimboloDoProduto } from "@/components/branding/MarcaDoProduto";
import { marcaEhADoProduto } from "@/lib/branding";
import { useMarcaDaInstalacao } from "@/lib/branding/contexto";
import { useT } from "@/hooks/i18n/useT";
import type { ModuloOpcional } from "@/lib/instalacao/modulos";
import { ADMIN_GROUPS, destinosDoAdmin } from "@/lib/admin/navegacao";

/**
 * Menu do administrador da instalação.
 *
 * A LISTA não mora mais aqui: saiu para `lib/admin/navegacao.ts` quando a busca
 * (⌘K) do painel virou seu segundo consumidor. Duas cópias divergem no primeiro
 * item novo que alguém esquece de duplicar — e a busca passaria a levar a telas
 * que o menu não mostra.
 *
 * Ela continua fora de `lib/navigation/registry.ts` de propósito: aquele
 * registro descreve a navegação do TENANT (`app/app/**`) e o teste de
 * completude que o vigia varre só aquela raiz. O administrador de plataforma
 * tem navegação própria. Quem vigia a completude DESTA lista é
 * `tests/unit/admin-navegacao-completude.test.ts`.
 */

interface AdminSidebarProps {
  userEmail: string;
  /** Módulos ligados na instalação: decidem as entradas com `modulo`. Padrão: nenhum. */
  modulosLigados?: readonly ModuloOpcional[];
  /** "mobile" = conteúdo desta MESMA navegação dentro do drawer que `AdminShell`
   * abre abaixo de `lg` — mesmo padrão de `components/shell/Sidebar.tsx`. */
  variant?: "desktop" | "mobile";
}

export function AdminSidebar({ userEmail, variant = "desktop", modulosLigados = [] }: AdminSidebarProps) {
  const t = useT();
  const isMobile = variant === "mobile";
  const pathname = usePathname();
  // Por PROP do servidor, e nunca `branding()`: aquela função lê fontes
  // diferentes nos dois lados da fronteira (`window.__PUBLIC_ENV__` no
  // navegador, `process.env` no servidor), e desde que o layout raiz passou a
  // injetar a marca do BANCO as duas divergem — o nome renderizado no SSR não
  // batia com o hidratado, que é hydration mismatch. Ver `lib/branding/contexto.tsx`.
  const marca = useMarcaDaInstalacao();
  const destinos = destinosDoAdmin(modulosLigados);
  const grupos = ADMIN_GROUPS.map((grupo) => ({
    grupo,
    itens: destinos.filter((d) => d.group === grupo.id),
  })).filter((g) => g.itens.length > 0);

  return (
    <aside
      className={cn(
        "flex flex-col border-r border-border bg-card",
        isMobile ? "h-full w-full" : "hidden w-60 shrink-0 lg:flex",
      )}
    >
      <div className="flex h-14 shrink-0 items-center gap-3 border-b border-border px-4">
        {/* O nome já está escrito ao lado — o símbolo é reforço, não legenda. */}
        {marcaEhADoProduto(marca) && (
          <SimboloDoProduto nome={marca.name} decorativo className="h-8 w-8 shrink-0" />
        )}
        <div className="flex min-w-0 flex-col">
          <span className="truncate text-xs font-medium text-muted-foreground">
            {marca.name}
          </span>
          <span className="truncate text-sm font-semibold tracking-tight text-foreground">
            {t("Admin Plataforma")}
          </span>
        </div>
      </div>
      <nav
        className="flex-1 space-y-4 overflow-y-auto px-2 py-3"
        aria-label={t("Navegação plataforma")}
      >
        {grupos.map(({ grupo, itens }) => {
          const tituloId = `admin-nav-grupo-${grupo.id}`;
          return (
            <div key={grupo.id} className="space-y-1">
              <h2
                id={tituloId}
                className="px-3 text-xs font-medium text-text-subtle"
              >
                {t(grupo.label)}
              </h2>
              <ul aria-labelledby={tituloId} className="space-y-0.5">
                {itens.map((item) => {
                  const isActive =
                    pathname === item.href || pathname.startsWith(item.href + "/");
                  const Icon = item.icon;
                  return (
                    <li key={item.href}>
                      <Link
                        href={item.href}
                        aria-current={isActive ? "page" : undefined}
                        className={cn(
                          "flex items-center gap-2.5 rounded-md px-3 text-sm transition-[color,background-color] duration-fast ease-out focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring",
                          isMobile ? "min-h-10 py-2" : "py-1.5",
                          isActive
                            ? "bg-accent font-medium text-accent-foreground"
                            : "text-muted-foreground hover:bg-surface-elevated hover:text-foreground",
                        )}
                      >
                        <Icon
                          size={18}
                          weight={isActive ? "fill" : "regular"}
                          className="shrink-0"
                          aria-hidden
                        />
                        <span className="truncate">{t(item.label)}</span>
                      </Link>
                    </li>
                  );
                })}
              </ul>
            </div>
          );
        })}
      </nav>
      <div className="shrink-0 space-y-1.5 border-t border-border p-3">
        <Link
          href="/app"
          className="flex items-center gap-2 rounded-md px-2.5 py-1.5 text-xs font-medium text-muted-foreground transition-[color,background-color] duration-fast ease-out hover:bg-surface-elevated hover:text-foreground focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring"
        >
          <ArrowRight size={14} className="shrink-0" aria-hidden />
          <span>{t("Voltar pra app")}</span>
        </Link>
        <p className="truncate px-2.5 text-xs text-text-subtle" title={userEmail}>
          {userEmail}
        </p>
      </div>
    </aside>
  );
}
