import type { ReactNode } from "react";
import { InboxList } from "./_components/InboxList";

/**
 * 3-column layout: list (360px fixed) | thread (flex) | side panel (320px fixed)
 * List is always visible. Thread+side are rendered by child pages via `children`.
 */
export default function AdminInboxLayout({ children }: { children: ReactNode }) {
  return (
    <div className="flex h-[calc(100dvh-7.5rem)] min-h-[520px] w-full flex-col overflow-hidden rounded-lg border border-border bg-card md:flex-row">
      {/* ── Conversation list — 320px/360px no desktop, topo compacto no mobile ── */}
      <aside className="flex max-h-64 w-full shrink-0 flex-col border-b border-border md:h-full md:max-h-none md:w-[320px] md:border-r md:border-b-0 lg:w-[360px]">
        <InboxList />
      </aside>

      {/* ── Thread + side panel area ── */}
      <div className="flex min-h-0 min-w-0 flex-1 overflow-hidden">
        {children}
      </div>
    </div>
  );
}
