"use client";

import Link from "next/link";

import { useAuth } from "@/hooks/auth/AuthProvider";
import { useT } from "@/hooks/i18n/useT";
import { blocosVisiveis } from "@/lib/ajuda/hub";
import { destinosDaInterface } from "@/lib/navigation/interface";

export function AjudaConteudo() {
  const t = useT();
  const { user, activeOrg } = useAuth();
  // O mesmo contexto enriquecido pelo layout e a mesma régua do Sidebar.
  // Arrays vazios são intencionais: undefined desligaria esses filtros.
  const destinos = destinosDaInterface(
    activeOrg?.interface_settings,
    user.is_platform_admin && !user.support,
    activeOrg?.role ?? null,
    activeOrg?.modulos_ligados ?? [],
    activeOrg?.capacidades_ligadas ?? [],
  );
  // A leitura de Atualização aceita plataforma também em suporte; não é o
  // bypass de papel dos atalhos regulares (settings/atualizacao/page.tsx).
  const blocos = blocosVisiveis(user.is_platform_admin, destinos);

  return (
    <div className="mx-auto flex h-full w-full max-w-5xl flex-col gap-6 p-4 sm:p-6">
      <header className="space-y-1">
        <h1 className="text-balance text-2xl font-semibold tracking-tight">{t("Ajuda")}</h1>
        <p className="max-w-2xl text-sm text-muted-foreground">
          {t(
            "O caminho para cada tarefa, e onde ir quando algo não sai como esperado.",
          )}
        </p>
      </header>

      <div className="grid gap-6 md:grid-cols-2">
        {blocos.map((bloco) => (
          <section key={bloco.titulo} className="flex flex-col gap-2">
            <h2 className="text-sm font-semibold text-foreground">
              {t(bloco.titulo)}
            </h2>
            <ul className="flex flex-col divide-y divide-border overflow-hidden rounded-lg border border-border bg-surface">
              {bloco.itens.map((item) => (
                <li key={item.href}>
                  <Link
                    href={item.href}
                    data-testid={`ajuda-${item.href.replace(/\//g, "-")}`}
                    className="flex min-h-11 flex-col gap-0.5 p-3 transition-colors duration-150 ease-out hover:bg-muted/50 focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
                  >
                    <span className="text-sm font-medium">{t(item.texto)}</span>
                    <span className="text-xs text-muted-foreground">{t(item.detalhe)}</span>
                  </Link>
                </li>
              ))}
            </ul>
          </section>
        ))}
      </div>
    </div>
  );
}
