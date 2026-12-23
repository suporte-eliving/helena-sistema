"use client";

import { useLocaleDeData } from "@/hooks/i18n/useLocaleDeData";

import type { Locale } from "date-fns";
import Link from "next/link";
import { formatDistanceToNow } from "date-fns";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { TenantBadge } from "@/components/admin/inbox/TenantBadge";
import type {
  AdminLgpdRequest,
  AdminLgpdRiskLevel,
  AdminLgpdStatus,
  AdminLgpdRequestType,
} from "@/hooks/useAdminLGPDRequests";
import { contagemDoPrazo } from "@/lib/lgpd/contagem-do-prazo";
import { useT } from "@/hooks/i18n/useT";

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function shortId(id: string): string {
  return id.slice(0, 8);
}

function relativeDate(iso: string, locale: Locale): string {
  try {
    return formatDistanceToNow(new Date(iso), { addSuffix: true, locale: locale });
  } catch {
    return iso;
  }
}

// A frase da coluna "Vence em" é `contagemDoPrazo`, de `lib/lgpd/`: ela decide um
// número de compliance e mora com a aritmética de `due_at`. Aqui ficava, e
// ancorava no INSTANTE — o que fazia a coluna dizer "12h em atraso" às nove da
// manhã do dia em que o prazo vencia. Causa e medição no cabeçalho de lá.

const TYPE_LABELS: Record<AdminLgpdRequestType, string> = {
  redact: "Anonimização cliente",
  data_request: "Solicitação de dados",
  store_redact: "Anonimização tenant",
};

const STATUS_LABELS: Record<AdminLgpdStatus, string> = {
  received: "Recebido",
  processing: "Processando",
  completed: "Concluído",
  failed: "Falhou",
  pending_review: "Revisão",
};

const STATUS_VARIANT: Record<
  AdminLgpdStatus,
  "info" | "neutral" | "success" | "error" | "warning"
> = {
  received: "neutral",
  processing: "info",
  completed: "success",
  failed: "error",
  pending_review: "warning",
};

const RISK_VARIANT: Record<
  AdminLgpdRiskLevel,
  "error" | "warning" | "success" | "neutral"
> = {
  expired: "error",
  at_risk: "error",
  warning: "warning",
  ok: "success",
};

const RISK_LABELS: Record<AdminLgpdRiskLevel, string> = {
  expired: "Vencido",
  at_risk: "Crítico",
  warning: "Alerta",
  ok: "OK",
};

// ---------------------------------------------------------------------------
// Skeleton
// ---------------------------------------------------------------------------

export function LgpdRequestsTableSkeleton() {
  const t = useT();
  return (
    <div className="overflow-x-auto rounded-lg border bg-card">
      <Table>
        <TableHeader>
          <TableRow>
            {["ID", t("Tipo"), "Tenant", t("Recebido em"), t("Vence em"), t("Risco"), t("Status"), ""].map(
              (h) => (
                <TableHead key={h} className="normal-case tracking-normal">{h}</TableHead>
              ),
            )}
          </TableRow>
        </TableHeader>
        <TableBody>
          {Array.from({ length: 8 }).map((_, i) => (
            <TableRow key={i}>
              {Array.from({ length: 8 }).map((__, j) => (
                <TableCell key={j}>
                  <Skeleton className="h-4 w-full" />
                </TableCell>
              ))}
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Empty state
// ---------------------------------------------------------------------------

function EmptyState() {
  const t = useT();
  return (
    <div className="flex flex-col items-center justify-center rounded-lg border border-dashed py-16 text-center">
      <p className="text-sm font-medium text-muted-foreground">
        {t("Nenhuma solicitação encontrada")}
      </p>
      <p className="mt-1 text-xs text-muted-foreground">{t("Ajuste os filtros para ver solicitações.")}</p>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Table
// ---------------------------------------------------------------------------

interface LgpdRequestsTableProps {
  data: AdminLgpdRequest[];
  hasNextPage?: boolean;
  isFetchingNextPage?: boolean;
  onLoadMore?: () => void;
}

export function LgpdRequestsTable({
  data,
  hasNextPage,
  isFetchingNextPage,
  onLoadMore,
}: LgpdRequestsTableProps) {
  const localeDaData = useLocaleDeData();
  const t = useT();
  if (data.length === 0) return <EmptyState />;

  return (
    <div className="space-y-3">
      <div className="overflow-x-auto rounded-lg border bg-card">
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead className="w-[96px] normal-case tracking-normal">ID</TableHead>
              <TableHead className="normal-case tracking-normal">{t("Tipo")}</TableHead>
              <TableHead className="w-[160px] normal-case tracking-normal">Tenant</TableHead>
              <TableHead className="w-[130px] normal-case tracking-normal">{t("Recebido em")}</TableHead>
              <TableHead className="w-[130px] normal-case tracking-normal">{t("Vence em")}</TableHead>
              <TableHead className="w-[90px] normal-case tracking-normal">{t("Risco")}</TableHead>
              <TableHead className="w-[110px] normal-case tracking-normal">{t("Status")}</TableHead>
              <TableHead className="w-[64px]">
                <span className="sr-only">{t("Ações")}</span>
              </TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {data.map((row) => (
              <TableRow key={row.id}>
                <TableCell className="font-mono text-xs text-muted-foreground tabular-nums">
                  #{shortId(row.id)}
                </TableCell>
                <TableCell className="text-sm">
                  {t(TYPE_LABELS[row.request_type] ?? row.request_type)}
                </TableCell>
                <TableCell>
                  {row.tenant_name && row.tenant_slug ? (
                    <TenantBadge name={row.tenant_name} slug={row.tenant_slug} size="sm" />
                  ) : (
                    <span className="text-xs text-muted-foreground">—</span>
                  )}
                </TableCell>
                <TableCell className="text-xs text-muted-foreground whitespace-nowrap tabular-nums">
                  {relativeDate(row.received_at, localeDaData)}
                </TableCell>
                <TableCell className="text-xs whitespace-nowrap tabular-nums">
                  {contagemDoPrazo(row.due_at, row.status, t)}
                </TableCell>
                <TableCell>
                  <Badge variant={RISK_VARIANT[row.risk_level]}>
                    {t(RISK_LABELS[row.risk_level])}
                  </Badge>
                </TableCell>
                <TableCell>
                  <Badge variant={STATUS_VARIANT[row.status]}>
                    {t(STATUS_LABELS[row.status] ?? row.status)}
                  </Badge>
                </TableCell>
                <TableCell className="text-right">
                  <Button asChild variant="ghost" size="sm" className="h-7 px-2 text-xs">
                    <Link href={`/admin/lgpd/requests/${row.id}`}>{t("Ver")}</Link>
                  </Button>
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </div>

      {hasNextPage && (
        <div className="flex justify-center">
          <Button
            variant="outline"
            size="sm"
            disabled={isFetchingNextPage}
            onClick={onLoadMore}
          >
            {isFetchingNextPage ? t("Carregando...") : t("Carregar mais")}
          </Button>
        </div>
      )}
    </div>
  );
}
