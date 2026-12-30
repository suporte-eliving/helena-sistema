"use client";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { X } from "@/lib/ui/icons";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  useAdminLGPDRequests,
  type AdminLgpdFilters,
  type AdminLgpdRiskLevel,
  type AdminLgpdStatus,
  type AdminLgpdRequestType,
} from "@/hooks/useAdminLGPDRequests";
import { LgpdRiskBanner } from "@/components/admin/lgpd/LgpdRiskBanner";
import {
  LgpdRequestsTable,
  LgpdRequestsTableSkeleton,
} from "@/components/admin/lgpd/LgpdRequestsTable";
import { useT } from "@/hooks/i18n/useT";

const NONE = "__none__";

export function LgpdAdminClient() {
  const t = useT();
  const [filters, setFilters] = useState<AdminLgpdFilters>({});

  const { data, isLoading, hasNextPage, isFetchingNextPage, fetchNextPage } =
    useAdminLGPDRequests(filters);

  const rows = data?.pages.flatMap((p) => p.data ?? []) ?? [];
  const total = rows.length;

  // For the risk banner, fetch the first page without filters to count expired/at_risk
  const { data: bannerData } = useAdminLGPDRequests({});
  const bannerRows = bannerData?.pages.flatMap((p) => p.data ?? []) ?? [];

  function setStatus(val: string) {
    setFilters((prev) => ({
      ...prev,
      status: val === NONE ? undefined : (val as AdminLgpdStatus),
    }));
  }

  function setType(val: string) {
    setFilters((prev) => ({
      ...prev,
      request_type: val === NONE ? undefined : (val as AdminLgpdRequestType),
    }));
  }

  function setRisk(val: string) {
    setFilters((prev) => ({
      ...prev,
      risk_level: val === NONE ? undefined : (val as AdminLgpdRiskLevel),
    }));
  }

  function clearFilters() {
    setFilters({});
  }

  const hasActiveFilters = !!(filters.status || filters.request_type || filters.risk_level || filters.tenant_id);

  return (
    <div className="space-y-6">
      {/* Risk banner (uses unfiltered first page) */}
      <LgpdRiskBanner requests={bannerRows} />

      {/* Header */}
      <div>
        <h1 className="text-2xl font-semibold tracking-tight">{t("LGPD — Cross-tenant")}</h1>
        <p className="mt-1 text-sm text-muted-foreground tabular-nums">
          {isLoading
            ? t("Carregando...")
            : `${total} ${total !== 1 ? t("solicitações") : t("solicitação")}${hasNextPage ? "+" : ""}`}
        </p>
      </div>

      {/* Filters */}
      <div className="flex flex-col gap-3 sm:flex-row sm:flex-wrap sm:items-center">
        <Select onValueChange={setStatus} value={filters.status ?? NONE}>
          <SelectTrigger className="h-9 w-full text-sm sm:w-[160px]" aria-label={t("Filtrar por status")}>
            <SelectValue placeholder={t("Status")} />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value={NONE}>{t("Todos os status")}</SelectItem>
            <SelectItem value="received">{t("Recebido")}</SelectItem>
            <SelectItem value="processing">{t("Processando")}</SelectItem>
            <SelectItem value="pending_review">{t("Revisão")}</SelectItem>
            <SelectItem value="completed">{t("Concluído")}</SelectItem>
            <SelectItem value="failed">{t("Falhou")}</SelectItem>
          </SelectContent>
        </Select>

        <Select onValueChange={setType} value={filters.request_type ?? NONE}>
          <SelectTrigger className="h-9 w-full text-sm sm:w-[200px]" aria-label={t("Tipo")}>
            <SelectValue placeholder={t("Tipo")} />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value={NONE}>{t("Todos os tipos")}</SelectItem>
            <SelectItem value="redact">{t("Anonimização cliente")}</SelectItem>
            <SelectItem value="data_request">{t("Solicitação de dados")}</SelectItem>
            <SelectItem value="store_redact">{t("Anonimização tenant")}</SelectItem>
          </SelectContent>
        </Select>

        <Select onValueChange={setRisk} value={filters.risk_level ?? NONE}>
          <SelectTrigger className="h-9 w-full text-sm sm:w-[160px]" aria-label={t("Risco")}>
            <SelectValue placeholder={t("Risco")} />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value={NONE}>{t("Todos os riscos")}</SelectItem>
            <SelectItem value="expired">{t("Vencido")}</SelectItem>
            <SelectItem value="at_risk">{t("Crítico (<24h)")}</SelectItem>
            <SelectItem value="warning">{t("Alerta (>50%)")}</SelectItem>
            <SelectItem value="ok">OK</SelectItem>
          </SelectContent>
        </Select>

        {hasActiveFilters && (
          <Button
            type="button"
            variant="ghost"
            size="sm"
            className="h-9 gap-1 text-muted-foreground"
            onClick={clearFilters}
          >
            <X size={14} aria-hidden />
            {t("Limpar filtros")}
          </Button>
        )}
      </div>

      {/* Table */}
      {isLoading ? (
        <LgpdRequestsTableSkeleton />
      ) : (
        <LgpdRequestsTable
          data={rows}
          hasNextPage={hasNextPage}
          isFetchingNextPage={isFetchingNextPage}
          onLoadMore={() => void fetchNextPage()}
        />
      )}
    </div>
  );
}
