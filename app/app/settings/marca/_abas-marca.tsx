"use client";

import type { ReactNode } from "react";
import { useState } from "react";

import { useT } from "@/hooks/i18n/useT";

import { AbaDossieDaMarca } from "./_dossie";
import { AbaPersonagensDaMarca } from "./_personagens";

export function AbasDaMarca({ identidadeVisual, orgId }: { identidadeVisual: ReactNode; orgId: string }) {
  const t = useT();
  const [aba, setAba] = useState<"visual" | "dossie" | "personagens">("visual");

  return (
    <div className="flex flex-col gap-6">
      <div
        role="tablist"
        aria-label={t("Áreas da marca")}
        className="flex flex-wrap items-center gap-1 border-b border-border pb-2"
      >
        <button
          type="button"
          role="tab"
          aria-selected={aba === "visual"}
          onClick={() => setAba("visual")}
          data-testid="aba-marca-visual"
          className={`rounded-md px-3 py-1.5 text-sm font-medium transition-[color,background-color,box-shadow] duration-150 ease-out focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring ${
            aba === "visual"
              ? "bg-surface-elevated text-text shadow-xs"
              : "text-text-muted hover:text-text"
          }`}
        >
          {t("Identidade Visual")}
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={aba === "dossie"}
          onClick={() => setAba("dossie")}
          data-testid="aba-marca-dossie"
          className={`rounded-md px-3 py-1.5 text-sm font-medium transition-[color,background-color,box-shadow] duration-150 ease-out focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring ${
            aba === "dossie"
              ? "bg-surface-elevated text-text shadow-xs"
              : "text-text-muted hover:text-text"
          }`}
        >
          {t("Dossiê Estratégico (16 itens)")}
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={aba === "personagens"}
          onClick={() => setAba("personagens")}
          data-testid="aba-marca-personagens"
          className={`rounded-md px-3 py-1.5 text-sm font-medium transition-[color,background-color,box-shadow] duration-150 ease-out focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring ${
            aba === "personagens"
              ? "bg-surface-elevated text-text shadow-xs"
              : "text-text-muted hover:text-text"
          }`}
        >
          {t("Personagens e Pilares de IA")}
        </button>
      </div>

      {aba === "visual" && identidadeVisual}
      {aba === "dossie" && <AbaDossieDaMarca orgId={orgId} />}
      {aba === "personagens" && <AbaPersonagensDaMarca orgId={orgId} />}
    </div>
  );
}

