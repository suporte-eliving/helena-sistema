"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { Card } from "@/components/ui/card";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { useT } from "@/hooks/i18n/useT";

export function ImportDetailClient({ id }: { id: string }) {
  const t = useT();
  const [batch, setBatch] = useState<Record<string, unknown> | null>(null);
  const [rows, setRows] = useState<Array<Record<string, unknown>>>([]);
  const [onlyConflicts, setOnlyConflicts] = useState(false);

  const load = useCallback(async () => {
    const qs = onlyConflicts ? "?status=conflict" : "";
    const res = await fetch(`/api/v1/imports/${id}${qs}`);
    const json = await res.json();
    if (res.ok) {
      setBatch(json.data.batch);
      setRows(json.data.rows ?? []);
    }
  }, [id, onlyConflicts]);

  useEffect(() => {
    void load();
  }, [load]);

  if (!batch) return <div className="p-6 text-muted-foreground">{t("Carregando…")}</div>;

  return (
    <div className="mx-auto flex w-full max-w-5xl flex-col gap-6 p-4 sm:p-6">
      <header className="space-y-1">
        <Link href="/app/imports" className="text-sm text-muted-foreground underline-offset-4 hover:underline">
          ← {t("Importações")}
        </Link>
        <h1 className="text-balance text-2xl font-semibold tracking-tight">{batch.filename as string}</h1>
        <p className="text-sm tabular-nums text-muted-foreground">
          {batch.status as string} · {batch.successful_rows as number} {t("certas")} ·{" "}
          {batch.conflict_rows as number} {t("conflitos")} · {batch.failed_rows as number} {t("falhas")}
        </p>
      </header>

      <label className="flex w-fit cursor-pointer items-center gap-2 text-sm">
        <input
          type="checkbox"
          checked={onlyConflicts}
          onChange={(e) => setOnlyConflicts(e.target.checked)}
        />
        {t("Só conflitos")}
      </label>

      <Card className="overflow-hidden">
        <div className="overflow-x-auto">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead className="text-right">#</TableHead>
                <TableHead>{t("Status")}</TableHead>
                <TableHead>{t("Erro")}</TableHead>
                <TableHead>Company</TableHead>
                <TableHead>Person</TableHead>
                <TableHead>Contact</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {rows.map((r) => (
                <TableRow key={r.id as string}>
                  <TableCell className="text-right tabular-nums">{r.row_number as number}</TableCell>
                  <TableCell>{r.status as string}</TableCell>
                  <TableCell className="max-w-xs truncate text-xs">{(r.error as string) || "—"}</TableCell>
                  <TableCell className="font-mono text-xs tabular-nums">{(r.company_id as string)?.slice(0, 8) || "—"}</TableCell>
                  <TableCell className="font-mono text-xs tabular-nums">{(r.person_id as string)?.slice(0, 8) || "—"}</TableCell>
                  <TableCell className="font-mono text-xs tabular-nums">{(r.contact_id as string)?.slice(0, 8) || "—"}</TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </div>
      </Card>
    </div>
  );
}
