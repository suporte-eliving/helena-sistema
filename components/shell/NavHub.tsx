import type { ModuloOpcional } from "@/lib/instalacao/modulos";
import type { CapacidadeDaOrganizacao } from "@/lib/organizacao/capacidades";
import type { InterfaceSettings } from "@/lib/navigation/interface";
import Link from "next/link";

import { Card } from "@/components/ui/card";
import type { Role } from "@/lib/auth/types";
import { permissaoDaCapacidade } from "@/lib/extensions/capacidades";
import { portasLegiveis } from "@/lib/extensions/portas-legiveis";
import { localize, type ExtensionManifest } from "@/lib/extensions/manifest";
import type { ExtensionGuideView } from "@/lib/extensions/view";
import { traduzir } from "@/lib/i18n/dicionario";
import { IDIOMA_PADRAO, type Idioma } from "@/lib/i18n/idiomas";
import { hubSections, type NavGroupId } from "@/lib/navigation/registry";
import { BookOpen, CaretRight, Lightbulb, ListChecks, Warning } from "@/lib/ui/icons";

interface NavHubProps {
  interfaceSettings?: InterfaceSettings;
  /**
   * Módulos opcionais ligados na instalação. OBRIGATÓRIO: quando era opcional,
   * ausente queria dizer "não filtra", e o hub de IA mostrava a porta de um
   * módulo desligado — o clique dava 404 (revisão do #1573, B1).
   */
  modulosLigados: readonly ModuloOpcional[];
  /** Capacidades que a organização ligou. Ausente = o hub não filtra por capacidade. */
  capacidadesLigadas?: readonly CapacidadeDaOrganizacao[];
  group: NavGroupId;
  /**
   * Grupos adicionais exibidos antes das seções do grupo principal (ex.: em
   * `/app/settings`, `canais` e `ia` aparecem reunidos em Configurações).
   */
  extraGroups?: readonly NavGroupId[];
  isPlatformAdmin: boolean;
  role: Role | null;
  title: string;
  subtitle: string;
  extensionGuides?: ExtensionGuideView[];
  extensionsUnavailable?: boolean;
  /**
   * Idioma da interface. `traduzir` é pura — roda em Server Component sem
   * provider. O default mantém os demais hubs (ex.: /app/ai) como estão até
   * que a página deles passe o locale; o que não tem entrada no dicionário
   * degrada para pt-BR, que é o comportamento de antes.
   */
  locale?: Idioma;
}

const EXTENSION_ICONS: Record<ExtensionManifest["display"]["icon"], typeof ListChecks> = {
  ListChecks,
  BookOpen,
  Lightbulb,
};

/**
 * Vitrine de um grupo do registro de navegação.
 *
 * O sidebar carrega o uso diário; o hub carrega o inventário — todas as telas
 * do grupo, cada uma com a frase que explica para que serve. Era isso que
 * faltava: telas como Conhecimento e Credenciais existiam só como aba dentro de
 * `/app/ai`, invisíveis para quem ainda não estava lá.
 *
 * As seções vêm do campo `section` do registro e são a JORNADA de quem usa o
 * grupo (montar → ensinar → acompanhar), não uma taxonomia técnica. Reordenar a
 * jornada é reordenar o array do registro.
 */
/**
 * `aria-labelledby` separa múltiplos ids por ESPAÇO — então um id com espaço
 * ("hub-ia-Ensinar o agente") vira três referências quebradas e a seção fica sem
 * rótulo acessível. O slug é o que mantém a região anunciável.
 */
function slug(texto: string): string {
  return texto
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "");
}

export function NavHub({
  group,
  extraGroups,
  isPlatformAdmin,
  role,
  title,
  subtitle,
  interfaceSettings,
  modulosLigados,
  capacidadesLigadas,
  locale = IDIOMA_PADRAO,
  extensionGuides = [],
  extensionsUnavailable = false,
}: NavHubProps) {
  const grupos = extraGroups && extraGroups.length > 0 ? [...extraGroups, group] : [group];
  const secoes = grupos.flatMap((groupId) =>
    hubSections(
      groupId,
      isPlatformAdmin,
      role,
      interfaceSettings,
      modulosLigados,
      capacidadesLigadas,
    ).map((secao) => ({ groupId, ...secao })),
  );

  const extensionCardCount = extensionGuides.reduce(
    (total, guide) => total + (guide.manifest.contributions.crm_cards?.length ?? 0),
    0,
  );

  return (
    <div className="mx-auto flex h-full w-full max-w-6xl flex-col gap-8 px-5 py-6 sm:px-6 sm:py-8">
      <header className="space-y-1.5 border-b border-border pb-5">
        <h1 className="text-2xl font-semibold tracking-tight text-text">
          {traduzir(title, locale)}
        </h1>
        {subtitle && (
          <p className="max-w-2xl text-sm leading-relaxed text-text-muted">
            {traduzir(subtitle, locale)}
          </p>
        )}
      </header>

      {secoes.map(({ groupId, section, items }) => (
        <section
          key={`${groupId}-${section}`}
          aria-labelledby={`hub-${groupId}-${slug(section)}`}
          className="space-y-3.5"
        >
          <div className="flex items-center gap-2">
            <h2
              id={`hub-${groupId}-${slug(section)}`}
              className="text-xs font-semibold tracking-wider text-text-muted uppercase"
            >
              {traduzir(section, locale)}
            </h2>
            <span
              aria-hidden
              className="inline-flex h-5 min-w-5 items-center justify-center rounded-full bg-surface-elevated px-1.5 text-[11px] font-medium tabular-nums text-text-subtle"
            >
              {items.length}
            </span>
          </div>
          <div className="grid grid-cols-1 gap-3.5 md:grid-cols-2 lg:grid-cols-3">
            {items.map((item) => {
              const Icon = item.icon;
              return (
                <Link
                  key={item.href}
                  href={item.href}
                  className="group block rounded-lg focus-visible:ring-2 focus-visible:ring-accent-500 focus-visible:ring-offset-2 focus-visible:outline-hidden"
                >
                  <Card className="flex h-full items-start gap-3.5 rounded-lg border border-border bg-surface p-4 shadow-xs transition-[border-color,box-shadow,transform] duration-150 ease-out motion-safe:group-hover:-translate-y-0.5 group-hover:border-border-strong group-hover:shadow-sm group-active:translate-y-0">
                    <span
                      aria-hidden
                      className="mt-0.5 flex h-9 w-9 shrink-0 items-center justify-center rounded-md bg-surface-elevated p-2 text-accent transition-colors duration-150 group-hover:bg-accent-soft"
                    >
                      <Icon size={18} weight="duotone" aria-hidden />
                    </span>
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center justify-between gap-2">
                        <h3 className="text-sm font-semibold text-text transition-colors duration-150 group-hover:text-accent">
                          {traduzir(item.label, locale)}
                        </h3>
                        <CaretRight
                          size={15}
                          weight="bold"
                          aria-hidden
                          className="shrink-0 text-text-subtle opacity-0 transition-[opacity,transform] duration-150 ease-out motion-safe:group-hover:translate-x-0.5 group-hover:text-accent group-hover:opacity-100 motion-safe:group-focus-visible:translate-x-0.5 group-focus-visible:opacity-100"
                        />
                      </div>
                      <p className="mt-1 text-xs leading-relaxed text-text-muted">
                        {traduzir(item.description, locale)}
                      </p>
                    </div>
                  </Card>
                </Link>
              );
            })}
          </div>
        </section>
      ))}

      {group === "crm" && (extensionGuides.length > 0 || extensionsUnavailable) ? (
        <section aria-labelledby="hub-crm-orientacoes-instaladas" className="space-y-3.5">
          <div className="flex flex-wrap items-end justify-between gap-2">
            <div>
              <div className="flex items-center gap-2">
                <h2
                  id="hub-crm-orientacoes-instaladas"
                  className="text-xs font-semibold tracking-wider text-text-muted uppercase"
                >
                  {traduzir("Orientações instaladas", locale)}
                </h2>
                {!extensionsUnavailable && extensionCardCount > 0 ? (
                  <span
                    aria-hidden
                    className="inline-flex h-5 min-w-5 items-center justify-center rounded-full bg-surface-elevated px-1.5 text-[11px] font-medium tabular-nums text-text-subtle"
                  >
                    {extensionCardCount}
                  </span>
                ) : null}
              </div>
              <p className="mt-1 text-xs text-text-muted">
                {traduzir(
                  "Guias adicionados depois da instalação, sem acesso aos dados do CRM.",
                  locale,
                )}
              </p>
            </div>
            <Link
              href="/app/extensions"
              className="inline-flex items-center gap-1 text-xs font-medium text-accent underline-offset-4 hover:underline focus-visible:rounded-sm focus-visible:ring-2 focus-visible:ring-accent-500 focus-visible:outline-hidden"
            >
              {traduzir("Gerenciar extensões", locale)}
              <CaretRight size={13} weight="bold" aria-hidden />
            </Link>
          </div>

          {extensionsUnavailable ? (
            <Card className="flex items-start gap-3.5 rounded-lg border-warning/40 bg-warning-bg p-4 shadow-xs">
              <span
                aria-hidden
                className="mt-0.5 flex h-9 w-9 shrink-0 items-center justify-center rounded-md bg-warning/15 p-2 text-warning-fg"
              >
                <Warning size={18} weight="duotone" aria-hidden />
              </span>
              <div className="min-w-0">
                <h3 className="text-sm font-semibold text-text">
                  {traduzir("Não foi possível conferir as orientações instaladas", locale)}
                </h3>
                <p className="mt-1 text-xs leading-relaxed text-text-muted">
                  {traduzir(
                    "Abra Extensões para tentar novamente e ver o estado registrado no servidor.",
                    locale,
                  )}
                </p>
              </div>
            </Card>
          ) : (
            <div className="grid grid-cols-1 gap-3.5 md:grid-cols-2 lg:grid-cols-3">
              {extensionGuides.flatMap((guide) =>
                // `?? []`: módulo de DADOS não contribui card; ele aparece na ficha do contato,
                // não no hub. Sem a guarda, o hub quebraria ao encontrar um instalado.
                (guide.manifest.contributions.crm_cards ?? []).map((contribution) => {
                  const Icon = EXTENSION_ICONS[contribution.icon];
                  const compact = guide.configuration.density === "compact";
                  return (
                    <Link
                      key={`${guide.installation_id}:${contribution.id}`}
                      href={`/app/extensions/${encodeURIComponent(guide.installation_id)}?card=${encodeURIComponent(contribution.id)}`}
                      data-testid={`extension-contribution-${guide.installation_id}-${contribution.id}`}
                      className="group block rounded-lg focus-visible:ring-2 focus-visible:ring-accent-500 focus-visible:ring-offset-2 focus-visible:outline-hidden"
                    >
                      <Card
                        className={`flex h-full items-start gap-3.5 rounded-lg border border-border bg-surface shadow-xs transition-[border-color,box-shadow,transform] duration-150 ease-out motion-safe:group-hover:-translate-y-0.5 group-hover:border-border-strong group-hover:shadow-sm group-active:translate-y-0 ${compact ? "p-3" : "p-4"}`}
                      >
                        <span
                          aria-hidden
                          className="mt-0.5 flex h-9 w-9 shrink-0 items-center justify-center rounded-md bg-surface-elevated p-2 text-accent transition-colors duration-150 group-hover:bg-accent-soft"
                        >
                          <Icon size={18} weight="duotone" aria-hidden />
                        </span>
                        <div className="min-w-0 flex-1">
                          <div className="flex items-start justify-between gap-2">
                            <div className="min-w-0">
                              <p className="truncate text-[11px] font-medium tracking-wide text-text-muted uppercase">
                                {localize(guide.manifest.display.title, locale).text}
                              </p>
                              <h3 className="mt-0.5 text-sm font-semibold text-text transition-colors duration-150 group-hover:text-accent">
                                {localize(contribution.title, locale).text}
                              </h3>
                            </div>
                            <CaretRight
                              size={15}
                              weight="bold"
                              aria-hidden
                              className="mt-1 shrink-0 text-text-subtle opacity-0 transition-[opacity,transform] duration-150 ease-out motion-safe:group-hover:translate-x-0.5 group-hover:text-accent group-hover:opacity-100 motion-safe:group-focus-visible:translate-x-0.5 group-focus-visible:opacity-100"
                            />
                          </div>
                          {guide.configuration.show_description ? (
                            <p className="mt-1 text-xs leading-relaxed text-text-muted">
                              {localize(contribution.description, locale).text}
                            </p>
                          ) : null}
                          {localize(contribution.title, locale).fallback ||
                          (guide.configuration.show_description &&
                            localize(contribution.description, locale).fallback) ? (
                            <p className="mt-1 text-[11px] text-warning-fg">
                              {traduzir("Texto disponível em português.", locale)}
                            </p>
                          ) : null}
                          <p className="mt-2 text-[11px] text-text-subtle">
                            {portasLegiveis(
                              [permissaoDaCapacidade(contribution.action.capability)],
                              (texto) => traduzir(texto, locale),
                            )}
                          </p>
                        </div>
                      </Card>
                    </Link>
                  );
                }),
              )}
            </div>
          )}
        </section>
      ) : null}
    </div>
  );
}
