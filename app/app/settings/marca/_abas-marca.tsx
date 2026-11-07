"use client";

import type { ReactNode } from "react";
import { useState } from "react";

import { useT } from "@/hooks/i18n/useT";

import { AbaDossieDaMarca } from "./_dossie";
import { AbaPersonagensDaMarca } from "./_personagens";

export function AbasDaMarca({ identidadeVisual }: { identidadeVisual: ReactNode }) {
  const t = useT();
  const [aba, setAba] = useState<"visual" | "dossie" | "personagens">("visual");

  return (
    <div className="flex flex-col gap-6">
      <nav
        aria-label={t("Áreas da marca")}
        className="flex flex-wrap items-center gap-1 border-b border-border pb-2"
      >
        <button
          type="button"
          onClick={() => setAba("visual")}
          data-testid="aba-marca-visual"
          className={`rounded-md px-3 py-1.5 text-sm font-medium transition-colors ${
            aba === "visual"
              ? "bg-surface-elevated text-text shadow-xs"
              : "text-text-muted hover:text-text"
          }`}
        >
          {t("Identidade Visual")}
        </button>
        <button
          type="button"
          onClick={() => setAba("dossie")}
          data-testid="aba-marca-dossie"
          className={`rounded-md px-3 py-1.5 text-sm font-medium transition-colors ${
            aba === "dossie"
              ? "bg-surface-elevated text-text shadow-xs"
              : "text-text-muted hover:text-text"
          }`}
        >
          {t("Dossiê Estratégico (16 itens)")}
        </button>
        <button
          type="button"
          onClick={() => setAba("personagens")}
          data-testid="aba-marca-personagens"
          className={`rounded-md px-3 py-1.5 text-sm font-medium transition-colors ${
            aba === "personagens"
              ? "bg-surface-elevated text-text shadow-xs"
              : "text-text-muted hover:text-text"
          }`}
        >
          {t("Personagens e Pilares de IA")}
        </button>
      </nav>

      {aba === "visual" && identidadeVisual}
      {aba === "dossie" && <AbaDossieDaMarca />}
      {aba === "personagens" && <AbaPersonagensDaMarca />}
    </div>
  );
}

