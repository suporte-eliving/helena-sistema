"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useT } from "@/hooks/i18n/useT";

interface TabItem {
  label: string;
  href: string;
  disabled: boolean;
}

interface TabNavProps {
  basePath: string;
  tabs: TabItem[];
}

export function TabNav({ basePath, tabs }: TabNavProps) {
  const t = useT();
  const pathname = usePathname();

  return (
    <nav className="flex gap-1 overflow-x-auto border-b border-border" aria-label={t("Tenants")}>
      {tabs.map((tab) => {
        const href = basePath + tab.href;
        // Overview matches exactly; others match as prefix
        const isActive = tab.href === ""
          ? pathname === basePath || pathname === basePath + "/"
          : pathname.startsWith(href);

        if (tab.disabled) {
          return (
            <span
              key={tab.label}
              aria-disabled="true"
              className="-mb-px inline-flex shrink-0 cursor-not-allowed items-center border-b-2 border-transparent px-4 py-2.5 text-sm font-medium whitespace-nowrap text-muted-foreground"
            >
              {t(tab.label)}
              <span className="ml-1.5 text-xs font-normal text-text-subtle">
                {t("em breve")}
              </span>
            </span>
          );
        }

        return (
          <Link
            key={tab.label}
            href={href}
            aria-current={isActive ? "page" : undefined}
            className={[
              "-mb-px inline-flex shrink-0 items-center border-b-2 px-4 py-2.5 text-sm font-medium whitespace-nowrap transition-[color,border-color] duration-fast ease-out focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring",
              isActive
                ? "border-accent text-foreground"
                : "border-transparent text-muted-foreground hover:border-border-strong hover:text-foreground",
            ].join(" ")}
          >
            {t(tab.label)}
          </Link>
        );
      })}
    </nav>
  );
}
