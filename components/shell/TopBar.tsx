"use client";
import { useEffect } from "react";
import { AlertsBell } from "./AlertsBell";
import { AvisoDePropostaEmDestaque } from "./AvisoDePropostaEmDestaque";
import { MobileSidebar } from "./MobileSidebar";
import { TenantSwitcher } from "./TenantSwitcher";
import { UserMenu } from "./UserMenu";
import { SearchTrigger } from "./SearchTrigger";

export function TopBar() {
  // A barra e o Maestro são irmãos. Avise se o destino do portal surgir ou sair.
  useEffect(() => {
    const avisar = () => {
      window.dispatchEvent(new Event("maestro:topbar"));
    };
    avisar();
    return avisar;
  }, []);

  return (
    <header className="sticky top-[var(--faixas-de-cima,0px)] z-20 flex h-14 items-center justify-between gap-2 border-b border-border/90 bg-surface/95 px-3 shadow-xs backdrop-blur-md transition-[background-color,border-color] duration-fast ease-out md:gap-4 md:px-6">
      <div className="flex min-w-0 shrink-0 items-center gap-1.5 md:gap-2">
        <MobileSidebar />
        <TenantSwitcher />
      </div>
      <div className="flex min-w-0 flex-1 items-center justify-center md:max-w-md">
        <SearchTrigger />
      </div>
      <div className="flex shrink-0 items-center gap-1 md:gap-1.5">
        <div id="maestro-topbar" className="empty:hidden" />
        <AlertsBell />
        <AvisoDePropostaEmDestaque />
        <span aria-hidden className="mx-1 hidden h-5 w-px bg-border md:block" />
        <UserMenu />
      </div>
    </header>
  );
}
