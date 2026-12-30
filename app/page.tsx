import Link from "next/link";
import { redirect } from "next/navigation";

import { LogotipoDoProduto } from "@/components/branding/MarcaDoProduto";
import { Button } from "@/components/ui/button";
import { marcaEhADoProduto } from "@/lib/branding";
import { marcaDaSaida } from "@/lib/branding/saida";
import { idiomaDoVisitante } from "@/lib/i18n/idiomaAnonimo";
import { traduzir } from "@/lib/i18n/dicionario";
import { createClient } from "@/lib/supabase/server";

/**
 * A página inicial pública.
 *
 * Quem tem sessão segue direto para o painel, como sempre foi. Quem não tem vê
 * uma página que diz o que o produto é e leva à política de privacidade e aos
 * termos — sem pedir login. A verificação de um app que pede dados de conta
 * Google exige exatamente isso: o revisor abre o endereço principal sem entrar e
 * precisa ver o nome do produto, o que ele faz e o link da política.
 *
 * `/` já é caminho público no `proxy` (`lib/auth/public-paths.ts`), então nada
 * lá muda. O nome vem da marca resolvida (`marcaDaSaida`: banco acima do
 * `.env`), nunca de texto fixo: uma imagem serve todas as marcas.
 *
 * `getUser()` e nunca `getSession()`: o redirecionamento só vale para sessão que
 * o servidor de autenticação confirmou.
 */
export const dynamic = "force-dynamic";

export default async function HomePage() {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (user) redirect("/app");

  const marca = await marcaDaSaida(null);
  const idioma = await idiomaDoVisitante(null);
  const t = (texto: string) => traduzir(texto, idioma);
  const ehMarcaDoProduto = marcaEhADoProduto({ name: marca.nome, logoUrl: marca.logoUrl });

  return (
    <div
      className="flex min-h-dvh flex-col bg-bg text-text"
      style={{
        backgroundImage:
          "radial-gradient(ellipse 80% 45% at 50% -10%, color-mix(in oklab, var(--color-accent-soft) 55%, transparent), transparent 70%)",
      }}
    >
      <header className="sticky top-0 z-20 border-b border-border/90 bg-surface/95 backdrop-blur-md">
        <div className="mx-auto flex h-16 w-full max-w-4xl items-center justify-between gap-4 px-6">
          {marca.logoUrl || marca.logoDarkUrl ? (
            <div
              className={
                marca.logoDarkUrl
                  ? "flex min-w-0 items-center rounded-md"
                  : "flex min-w-0 items-center rounded-md dark:bg-white dark:px-2.5 dark:py-1 dark:shadow-sm"
              }
            >
              {marca.logoUrl ? (
                // eslint-disable-next-line @next/next/no-img-element
                <img
                  src={marca.logoUrl}
                  alt={marca.nome}
                  className={
                    marca.logoDarkUrl
                      ? "h-8 w-auto max-w-[11rem] object-contain dark:hidden"
                      : "h-8 w-auto max-w-[11rem] object-contain"
                  }
                />
              ) : (
                <p className="truncate text-base font-semibold tracking-tight text-text dark:hidden">
                  {marca.nome}
                </p>
              )}
              {marca.logoDarkUrl ? (
                // eslint-disable-next-line @next/next/no-img-element
                <img
                  src={marca.logoDarkUrl}
                  alt={marca.nome}
                  className="hidden h-8 w-auto max-w-[11rem] object-contain dark:block"
                />
              ) : null}
            </div>
          ) : ehMarcaDoProduto ? (
            <LogotipoDoProduto nome={marca.nome} className="h-9 w-auto" />
          ) : (
            <p className="truncate text-base font-semibold tracking-tight text-text">{marca.nome}</p>
          )}
          <Button asChild size="default">
            <Link href="/login">{t("Entrar")}</Link>
          </Button>
        </div>
      </header>

      <main className="mx-auto flex w-full max-w-4xl flex-1 flex-col justify-center px-6 py-16 sm:py-24">
        <div className="max-w-2xl space-y-8">
          <div className="space-y-4">
            <h1 className="text-4xl font-semibold tracking-tight text-text sm:text-5xl">
              {marca.nome}
            </h1>
            <p className="text-lg leading-relaxed text-text-muted sm:text-xl">
              {t("Atendimento e vendas pelo WhatsApp, com agentes de inteligência artificial.")}
            </p>
          </div>

          <div className="space-y-5 border-t border-border/80 pt-8 text-base leading-relaxed text-text">
            <p>
              {t("O")} {marca.nome}{" "}
              {t(
                "reúne em um só lugar as conversas com os clientes, o funil de vendas, a agenda de atendimentos e agentes de inteligência artificial que respondem, qualificam o interesse e passam a conversa para uma pessoa quando é preciso.",
              )}
            </p>

            <p className="text-text-muted">
              {t("Quando a empresa conecta o Google Agenda, o")} {marca.nome}{" "}
              {t(
                "mostra a ocupação da agenda e cria, altera e cancela os agendamentos pedidos pela própria pessoa. Quando conecta o Google Ads, devolve ao anúncio as vendas que ele trouxe. O uso dos dados do Google está descrito na",
              )}{" "}
              <Link
                href="/legal/privacy#dados-do-google"
                className="font-medium text-accent underline underline-offset-4 transition-colors duration-fast ease-out hover:text-accent-hover"
              >
                {t("Política de Privacidade")}
              </Link>
              .
            </p>
          </div>

          <div className="pt-2">
            <Button asChild size="lg">
              <Link href="/login">{t("Fazer login")}</Link>
            </Button>
          </div>
        </div>
      </main>

      <footer className="border-t border-border/90 bg-surface">
        <nav className="mx-auto flex w-full max-w-4xl flex-wrap items-center justify-between gap-x-6 gap-y-2 px-6 py-5 text-sm text-text-muted">
          <span className="font-medium text-text">{marca.nome}</span>
          <div className="flex flex-wrap items-center gap-x-6 gap-y-2">
            <Link
              href="/legal/privacy"
              className="underline-offset-4 transition-colors duration-fast ease-out hover:text-text hover:underline"
            >
              {t("Política de Privacidade")}
            </Link>
            <Link
              href="/legal/terms"
              className="underline-offset-4 transition-colors duration-fast ease-out hover:text-text hover:underline"
            >
              {t("Termos de Uso")}
            </Link>
          </div>
        </nav>
      </footer>
    </div>
  );
}
