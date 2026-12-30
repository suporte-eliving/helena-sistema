"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { Input } from "@/components/ui/input";
import { useT } from "@/hooks/i18n/useT";

interface BatchRow {
  id: string;
  filename: string;
  status: string;
  total_rows: number;
  successful_rows: number;
  failed_rows: number;
  conflict_rows: number;
  created_at: string;
  completed_at: string | null;
}

export function ImportsListClient() {
  const t = useT();
  const [rows, setRows] = useState<BatchRow[]>([]);
  const [file, setFile] = useState<File | null>(null);
  const [uploading, setUploading] = useState(false);
  const [message, setMessage] = useState<string | null>(null);

  const load = useCallback(async () => {
    const res = await fetch("/api/v1/imports");
    const json = await res.json();
    setRows(Array.isArray(json.data) ? json.data : []);
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  async function upload() {
    if (!file) return;
    setUploading(true);
    setMessage(null);
    const fd = new FormData();
    fd.set("file", file);
    const res = await fetch("/api/v1/imports", { method: "POST", body: fd });
    const json = await res.json();
    setUploading(false);
    if (!res.ok) {
      setMessage(json.error?.message ?? t("Falha na importação."));
      return;
    }
    setMessage(
      t("Lote processado") +
        `: ${json.data.successful_rows} ok, ${json.data.conflict_rows} conflitos, ${json.data.failed_rows} falhas.`,
    );
    setFile(null);
    void load();
  }

  return (
    <div className="mx-auto flex w-full max-w-5xl flex-col gap-6 p-4 sm:p-6">
      <header className="space-y-1">
        <h1 className="text-balance text-2xl font-semibold tracking-tight">{t("Importações")}</h1>
        <p className="max-w-2xl text-sm text-muted-foreground">
          {t("CSV ou XLSX com empresa, CNPJ, pessoa, cargo, telefone e e-mail.")}
        </p>
      </header>

      <Card className="flex flex-wrap items-end gap-3 p-4">
        <div className="grid gap-1.5">
          <label htmlFor="import-file" className="text-sm font-medium">{t("Arquivo")}</label>
          <Input
            id="import-file"
            type="file"
            accept=".csv,.xlsx,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet,text/csv"
            onChange={(e) => setFile(e.target.files?.[0] ?? null)}
          />
        </div>
        <Button disabled={!file || uploading} onClick={() => void upload()}>
          {uploading ? t("Importando…") : t("Importar")}
        </Button>
        {message ? (
          <p role="status" className="w-full text-sm tabular-nums text-muted-foreground">
            {message}
          </p>
        ) : null}
      </Card>

      <Card className="overflow-hidden">
        <div className="overflow-x-auto">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>{t("Arquivo")}</TableHead>
                <TableHead>{t("Status")}</TableHead>
                <TableHead className="text-right">{t("Linhas")}</TableHead>
                <TableHead className="text-right">{t("Sucesso")}</TableHead>
                <TableHead className="text-right">{t("Conflitos")}</TableHead>
                <TableHead className="text-right">{t("Falhas")}</TableHead>
                <TableHead className="text-right">{t("Data")}</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {rows.length === 0 ? (
                <TableRow>
                  <TableCell colSpan={7} className="text-muted-foreground">
                    {t("Nenhuma importação ainda.")}
                  </TableCell>
                </TableRow>
              ) : (
                rows.map((b) => (
                  <TableRow key={b.id}>
                    <TableCell className="font-medium">
                      <Link className="underline-offset-4 hover:underline" href={`/app/imports/${b.id}`}>
                        {b.filename}
                      </Link>
                    </TableCell>
                    <TableCell>{b.status}</TableCell>
                    <TableCell className="text-right tabular-nums">{b.total_rows}</TableCell>
                    <TableCell className="text-right tabular-nums">{b.successful_rows}</TableCell>
                    <TableCell className="text-right tabular-nums">{b.conflict_rows}</TableCell>
                    <TableCell className="text-right tabular-nums">{b.failed_rows}</TableCell>
                    <TableCell className="text-right text-xs tabular-nums text-muted-foreground">
                      {new Date(b.created_at).toLocaleString()}
                    </TableCell>
                  </TableRow>
                ))
              )}
            </TableBody>
          </Table>
        </div>
      </Card>
    </div>
  );
}
