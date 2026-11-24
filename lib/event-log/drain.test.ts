import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/env", () => ({ env: {} }));

const handlersMock = vi.fn();
const dispatchMock = vi.fn();
vi.mock("@/lib/event-log/dispatcher", () => ({
  getRegisteredHandlers: () => handlersMock(),
  dispatchEvent: (row: unknown) => dispatchMock(row),
}));

import { drainEventLog } from "./drain";

interface RecordedQuery {
  table: string;
  op: "select" | "update" | "insert";
  filters: Array<[string, string, unknown]>;
  payload?: Record<string, unknown>;
}

function makeFilteringAdmin(processingRows: Array<Record<string, unknown>>) {
  const calls: RecordedQuery[] = [];

  const from = (table: string) => {
    const rec: RecordedQuery = { table, op: "select", filters: [] };
    const chain: Record<string, unknown> = {
      select: () => {
        if (rec.op === "select") calls.push(rec);
        return chain;
      },
      update: (payload: Record<string, unknown>) => {
        rec.op = "update";
        rec.payload = payload;
        calls.push(rec);
        return chain;
      },
      insert: (payload: Record<string, unknown>) => {
        rec.op = "insert";
        rec.payload = payload;
        calls.push(rec);
        return chain;
      },
      eq: (col: string, val: unknown) => {
        rec.filters.push(["eq", col, val]);
        return chain;
      },
      neq: (col: string, val: unknown) => {
        rec.filters.push(["neq", col, val]);
        return chain;
      },
      lt: (col: string, val: unknown) => {
        rec.filters.push(["lt", col, val]);
        return chain;
      },
      in: (col: string, val: unknown) => {
        rec.filters.push(["in", col, val]);
        return chain;
      },
      or: (val: unknown) => {
        rec.filters.push(["or", "", val]);
        return chain;
      },
      order: () => chain,
      limit: () => chain,
      maybeSingle: () => chain,
      then: (resolve: (value: unknown) => void) => {
        if (rec.op === "insert") {
          resolve({ error: null });
          return;
        }
        if (rec.op === "update") {
          const id = rec.filters.find(([op, col]) => op === "eq" && col === "id")?.[2];
          resolve({ data: [{ id: id ?? "updated" }], error: null });
          return;
        }
        if (table === "agent_inbox_items") {
          resolve({ data: null, error: null });
          return;
        }
        const isStaleProcessingSelect = rec.filters.some(
          ([op, col, val]) => op === "eq" && col === "status" && val === "processing",
        );
        if (isStaleProcessingSelect) {
          const typeFilter = rec.filters.find(([op, col]) => op === "in" && col === "event_type")?.[2] as
            | string[]
            | undefined;
          const matched = typeFilter
            ? processingRows.filter((r) => typeFilter.includes(String(r.event_type)))
            : processingRows;
          resolve({ data: matched, error: null });
          return;
        }
        resolve({ data: [], error: null });
      },
    };
    return chain;
  };

  return { admin: { from } as never, calls };
}

describe("lib/event-log/drain — reaper de processing respeita handledTypes", () => {
  beforeEach(() => {
    handlersMock.mockReset();
    dispatchMock.mockReset();
    handlersMock.mockReturnValue([
      { key: "media_derive_v1", events: ["media.derive_requested"] },
      { key: "followup_v1", events: ["message.received"] },
    ]);
  });

  it("filtra processing vencido com .in('event_type', handledTypes) e nunca invade ai_agent.dispatch_requested", async () => {
    const staleDispatch = {
      id: "ev-dispatch-stale",
      organization_id: "org-1",
      event_type: "ai_agent.dispatch_requested",
      attempts: 4,
    };
    const staleHandled = {
      id: "ev-media-stale",
      organization_id: "org-1",
      event_type: "media.derive_requested",
      attempts: 0,
    };

    const { admin, calls } = makeFilteringAdmin([staleDispatch, staleHandled]);
    const summary = await drainEventLog(admin);

    const staleQuery = calls.find(
      (c) =>
        c.table === "event_log" &&
        c.op === "select" &&
        c.filters.some(([op, col, val]) => op === "eq" && col === "status" && val === "processing"),
    );
    expect(staleQuery).toBeDefined();
    expect(staleQuery?.filters).toContainEqual([
      "in",
      "event_type",
      ["media.derive_requested", "message.received"],
    ]);

    const reapedIds = calls
      .filter((c) => c.table === "event_log" && c.op === "update")
      .map((c) => c.filters.find(([op, col]) => op === "eq" && col === "id")?.[2]);

    expect(reapedIds).toEqual(["ev-media-stale"]);
    expect(reapedIds).not.toContain("ev-dispatch-stale");
    expect(summary.dead).toBe(0);
    expect(calls.filter((c) => c.table === "agent_inbox_items" && c.op === "insert")).toHaveLength(0);
  });
});
