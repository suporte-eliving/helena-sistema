"use client";
import { useState, useSyncExternalStore } from "react";
import { useHotkeys } from "react-hotkeys-hook";
import { MagnifyingGlass } from "@/lib/ui/icons";
import { Button } from "@/components/ui/button";
import { useT } from "@/hooks/i18n/useT";
import { CommandPalette } from "@/components/shell/CommandPalette";

// O teclado não muda durante a sessão. O servidor usa o mesmo valor da hidratação inicial.
const assinarPlataforma = () => () => {};
const tecladoApple = () => /Mac|iPhone|iPad|iPod/i.test(navigator.platform);

export function SearchTrigger() {
  const apple = useSyncExternalStore(assinarPlataforma, tecladoApple, () => false);
  const t = useT();
  const [open, setOpen] = useState(false);

  // `enableOnFormTags`: o atalho precisa funcionar com o cursor dentro do
  // composer do inbox, que é onde o operador passa o dia.
  useHotkeys("mod+k", () => setOpen(true), { preventDefault: true, enableOnFormTags: true });

  return (
    <>
      <Button
        variant="outline"
        size="sm"
        className="gap-2 border-border/90 bg-surface-elevated/70 text-text-muted shadow-none hover:border-border-strong hover:bg-surface-elevated hover:text-text md:h-9 md:w-72 md:justify-between md:px-3"
        aria-keyshortcuts={apple ? "Meta+k" : "Control+k"}
        onClick={() => setOpen(true)}
      >
        <span className="flex min-w-0 items-center gap-2">
          <MagnifyingGlass size={15} aria-hidden />
          <span className="truncate text-[13px] font-normal max-md:sr-only">{t("Buscar...")}</span>
        </span>
        <kbd className="hidden rounded-sm border border-border bg-surface px-1.5 py-0.5 font-mono text-xs font-medium text-text-muted tabular-nums md:inline">
          {apple ? "⌘K" : "Ctrl+K"}
        </kbd>
      </Button>
      <CommandPalette open={open} onOpenChange={setOpen} />
    </>
  );
}
