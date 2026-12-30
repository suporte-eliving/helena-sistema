"use client";

import Link from "next/link";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { useEffect, useMemo, useState } from "react";

import { pollMarketingOperationalHealthAction } from "@/app/app/marketing/actions";
import type { MarketingOrgSummary } from "@/app/app/marketing/_lib/types";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { useT } from "@/hooks/i18n/useT";
import type {
  MarketingBrandRecord,
  MarketingOperationalHealth,
} from "@/lib/channels/marketing/contracts";
import {
  Buildings,
  CalendarBlank,
  ChartBar,
  CheckCircle,
  CircleNotch,
  ClipboardText,
  Clock,
  Flag,
  Inbox,
  Megaphone,
  Palette,
  PaperPlaneTilt,
  PlugsConnected,
  Sparkle,
  Warning,
} from "@/lib/ui/icons";
import { cn } from "@/lib/utils";

interface SubAreaTab {
  href: string;
  label: string;
  icon: typeof Megaphone;
}

const SUBAREA_TABS: readonly SubAreaTab[] = [
  { href: "/app/marketing/operacao", label: "Visão geral", icon: Megaphone },
  { href: "/app/marketing/calendario", label: "Calendário", icon: CalendarBlank },
  { href: "/app/marketing/postagens", label: "Postagens", icon: PaperPlaneTilt },
  { href: "/app/marketing/campanhas", label: "Campanhas", icon: Flag },
  { href: "/app/marketing/aprovacoes", label: "Aprovações", icon: ClipboardText },
  { href: "/app/marketing/midias", label: "Mídias", icon: Palette },
  { href: "/app/marketing/desempenho", label: "Desempenho", icon: ChartBar },
  { href: "/app/marketing/interacoes", label: "Interações", icon: Inbox },
  { href: "/app/marketing/contas", label: "Contas", icon: PlugsConnected },
  { href: "/app/marketing/marca", label: "Marca e custos", icon: Sparkle },
] as const;

const STATUS_BADGE_LABELS = {
  healthy: "Fila saudável",
  degraded: "Fila requer atenção",
  critical: "Ação imediata na fila",
} as const;

function temEntregasAtivas(health: MarketingOperationalHealth) {
  return health.queuedCount > 0 ||
    health.stuckSendingCount > 0 ||
    health.awaitingReconciliationCount > 0;
}

export interface MarketingAreaHeaderProps {
  activeOrg: MarketingOrgSummary;
  eligibleOrgs: MarketingOrgSummary[];
  brands: MarketingBrandRecord[];
  initialHealth: MarketingOperationalHealth;
}

export function MarketingAreaHeader({
  activeOrg,
  eligibleOrgs,
  brands,
  initialHealth,
}: MarketingAreaHeaderProps) {
  const t = useT();
  const pathname = usePathname();
  const router = useRouter();
  const searchParams = useSearchParams();

  const selectedBrandId = searchParams.get("marca") ?? "all";
  const consolidatedMode = eligibleOrgs.length > 1 && searchParams.get("consolidado") === "1";

  const orgId = activeOrg.id;
  const origem = useMemo(
    () => ({ orgId, consolidatedMode, initialHealth }),
    [orgId, consolidatedMode, initialHealth],
  );
  const [leitura, setLeitura] = useState<{
    origem: typeof origem;
    health: MarketingOperationalHealth | null;
  } | null>(null);
  const [consulta, setConsulta] = useState<typeof origem | null>(null);
  const polling = consulta === origem;
  const indisponivel = leitura?.origem === origem && !leitura.health;
  const health = (leitura?.origem === origem && leitura.health) || initialHealth;
  // Se houve falha, manter as tentativas até uma resposta confiável.
  const hasActiveDeliveries = indisponivel || temEntregasAtivas(health);

  useEffect(() => {
    if (!hasActiveDeliveries) return;
    let active = true;
    let busy = false;
    const timer = window.setInterval(async () => {
      if (!active || busy) return;
      busy = true;
      setConsulta(origem);
      try {
        const res = await pollMarketingOperationalHealthAction({
          orgIdDaAba: origem.orgId,
          consolidated: origem.consolidatedMode,
        });
        if (active) {
          const leituraAtual = res.ok && res.data.orgId === origem.orgId ? res.data.health : null;
          if (leituraAtual && !temEntregasAtivas(leituraAtual)) {
            window.clearInterval(timer);
          }
          setLeitura({ origem, health: leituraAtual });
        }
      } catch {
        if (active) setLeitura({ origem, health: null });
      } finally {
        busy = false;
        if (active) setConsulta(null);
      }
    }, 15_000);
    return () => {
      active = false;
      window.clearInterval(timer);
    };
  }, [hasActiveDeliveries, origem]);

  const querySuffix = useMemo(() => {
    const params = new URLSearchParams();
    if (selectedBrandId && selectedBrandId !== "all") params.set("marca", selectedBrandId);
    if (consolidatedMode) params.set("consolidado", "1");
    const str = params.toString();
    return str ? `?${str}` : "";
  }, [selectedBrandId, consolidatedMode]);

  function handleBrandChange(nextBrandId: string) {
    const params = new URLSearchParams(searchParams.toString());
    if (!nextBrandId || nextBrandId === "all") params.delete("marca");
    else params.set("marca", nextBrandId);
    const qs = params.toString();
    router.push(qs ? `${pathname}?${qs}` : pathname);
  }

  function handleToggleConsolidated() {
    const params = new URLSearchParams(searchParams.toString());
    if (consolidatedMode) params.delete("consolidado");
    else params.set("consolidado", "1");
    const qs = params.toString();
    router.push(qs ? `${pathname}?${qs}` : pathname);
  }

  return (
    <div className="shrink-0 border-b bg-card">
      <div className="flex flex-col gap-3 px-4 py-3 sm:px-6">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex min-w-0 flex-wrap items-center gap-2.5">
            <div className="flex min-w-0 items-center gap-2 rounded-lg border bg-background px-3 py-1.5">
              <Buildings size={16} className="shrink-0 text-primary" aria-hidden />
              <div className="min-w-0">
                <div className="truncate text-sm font-semibold text-foreground">
                  {activeOrg.displayName}
                </div>
                <div className="flex items-center gap-1 text-[11px] text-muted-foreground">
                  <Clock size={12} aria-hidden />
                  <span>{t("Fuso IANA:")}</span>
                  <code className="font-mono text-[11px] text-foreground">{activeOrg.timezone}</code>
                </div>
              </div>
            </div>

            <div className="flex items-center gap-2">
              <label htmlFor="marketing-seletor-marca" className="sr-only">
                {t("Selecionar marca ou unidade editorial")}
              </label>
              <select
                id="marketing-seletor-marca"
                value={selectedBrandId}
                onChange={(e) => handleBrandChange(e.target.value)}
                aria-label={t("Selecionar marca ou unidade editorial")}
                className="h-9 max-w-[220px] rounded-md border bg-background px-2.5 text-xs font-medium text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-hidden"
              >
                <option value="all">{t("Todas as marcas / unidades")}</option>
                {brands.map((b) => (
                  <option key={b.id} value={b.id}>
                    {b.name}
                  </option>
                ))}
              </select>
            </div>

            {eligibleOrgs.length > 1 && (
              <Button
                type="button"
                size="sm"
                variant={consolidatedMode ? "default" : "outline"}
                onClick={handleToggleConsolidated}
                className="h-9 text-xs"
              >
                {consolidatedMode
                  ? t("Visão consolidada ativa")
                  : t("Visão consolidada multi-empresa")}
              </Button>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <div
              role="status"
              aria-live="polite"
              className={cn(
                "inline-flex items-center gap-2 rounded-full border px-3 py-1 text-xs font-medium",
                !indisponivel && health.status === "healthy" &&
                  "border-emerald-500/30 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300",
                (indisponivel || health.status === "degraded") &&
                  "border-amber-500/40 bg-amber-500/10 text-amber-700 dark:text-amber-300",
                !indisponivel && health.status === "critical" &&
                  "border-destructive/40 bg-destructive/10 text-destructive",
              )}
            >
              {polling ? (
                <CircleNotch size={14} className="animate-spin" aria-hidden />
              ) : !indisponivel && health.status === "healthy" ? (
                <CheckCircle size={14} weight="fill" aria-hidden />
              ) : (
                <Warning size={14} weight="fill" aria-hidden />
              )}
              <span>{indisponivel ? t("Não foi possível atualizar a fila.") : t(STATUS_BADGE_LABELS[health.status])}</span>
              {!indisponivel && health.queuedCount > 0 && (
                <span className="rounded-md bg-background/80 px-1.5 py-0.5 font-mono text-[11px] text-foreground">
                  {health.queuedCount} {t("na fila")}
                </span>
              )}
            </div>
          </div>
        </div>

        {consolidatedMode && eligibleOrgs.length > 1 && (
          <div className="flex flex-wrap items-center gap-1.5 rounded-md border border-dashed bg-muted/30 px-3 py-1.5 text-xs">
            <span className="font-medium text-muted-foreground">
              {t("Empresas incluídas na consolidação:")}
            </span>
            {eligibleOrgs.map((org) => (
              <Badge key={org.id} variant="secondary" className="text-[11px] font-normal">
                {org.displayName} ({org.timezone})
              </Badge>
            ))}
          </div>
        )}
      </div>

      <nav
        aria-label={t("Subáreas de Marketing")}
        className="flex w-full items-center gap-1 overflow-x-auto border-t px-4 py-1.5 sm:px-6"
      >
        {SUBAREA_TABS.map((tab) => {
          const isActive =
            tab.href === "/app/marketing/operacao"
              ? pathname === "/app/marketing/operacao"
              : pathname === tab.href || pathname.startsWith(`${tab.href}/`);
          const Icon = tab.icon;
          return (
            <Link
              key={tab.href}
              href={`${tab.href}${querySuffix}`}
              aria-current={isActive ? "page" : undefined}
              className={cn(
                "inline-flex shrink-0 items-center gap-1.5 rounded-md px-3 py-1.5 text-xs font-medium transition-colors focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-hidden",
                isActive
                  ? "bg-primary text-primary-foreground shadow-xs"
                  : "text-muted-foreground hover:bg-accent/60 hover:text-foreground",
              )}
            >
              <Icon size={15} weight={isActive ? "fill" : "regular"} aria-hidden />
              <span>{t(tab.label)}</span>
            </Link>
          );
        })}
      </nav>
    </div>
  );
}
