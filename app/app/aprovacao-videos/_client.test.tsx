import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { AprovacaoVideosClient } from "./_client";

vi.mock("next/navigation", () => ({
  useRouter: () => ({ replace: vi.fn(), push: vi.fn(), prefetch: vi.fn() }),
  useSearchParams: () => new URLSearchParams(),
}));

vi.mock("@/lib/i18n/IdiomaProvider", () => ({
  useIdioma: () => "pt-BR",
}));

vi.mock("@/hooks/i18n/useT", () => ({
  useT: () => (texto: string) => texto,
}));

describe("AprovacaoVideosClient", () => {
  const originalFetch = global.fetch;

  beforeEach(() => {
    const sampleVideo = {
      id: "11111111-1111-4111-8111-111111111111",
      organization_id: "685b4119-eb44-4f2c-b901-41845cd845cf",
      source_id: "22222222-2222-4222-8222-222222222222",
      drive_file_id: "1RZumzHYOVwZlvv18kmwmuYc59HZqRkvX",
      drive_file_name: "VID-RAF-PUB-001_v01.mp4",
      drive_md5: null,
      drive_web_view_link: "https://drive.google.com/file/d/1RZumzHYOVwZlvv18kmwmuYc59HZqRkvX/view",
      drive_thumbnail_link: null,
      size_bytes: 25530541,
      drive_srt_file_id: null,
      drive_caption_file_id: null,
      character_name: "Rafael",
      title: "VID-RAF-PUB-001 — Antissabotagem 90s",
      caption_instagram: "Legenda teste IG",
      caption_tiktok: "Legenda teste TT",
      srt_content: null,
      status: "pending_approval",
      publish_mode: "auto_grid",
      target_accounts: [],
      tiktok_options: {},
      scheduled_for: null,
      approved_by: null,
      approved_at: null,
      rejected_reason: null,
      published_at: null,
      last_error: null,
      retry_count: 0,
      next_retry_at: null,
      created_at: "2026-11-20T15:00:00.000Z",
      updated_at: "2026-11-20T15:00:00.000Z",
      jobs: [],
    };

    const source = {
      id: "22222222-2222-4222-8222-222222222222",
      status: "disconnected",
      accountEmail: "eliving.oficial@gmail.com",
      rootFolderId: "1yAKjrk6A2ObADIwLTTz7M8zawRcuym7q",
      rootFolderName: "eLiving_Escala_200_Prontos",
      dailyLimit: 4,
      timezone: "America/Sao_Paulo",
      publishSlots: ["09:00", "11:30", "14:00", "16:30"],
      interleaveCharacters: true,
      defaultTargets: [],
      characterTargets: {},
      defaultTiktokOptions: {
        privacyLevel: "PUBLIC_TO_EVERYONE",
        allowComment: true,
        allowDuet: true,
        allowStitch: true,
        videoMadeWithAi: false,
      },
      lastSyncAt: "2026-11-20T15:00:00.000Z",
      lastSyncError: null,
    };

    global.fetch = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.startsWith("/api/v1/videos/config")) {
        return new Response(
          JSON.stringify({
            data: {
              googleOAuthConfigured: false,
              callbackPath: "/api/v1/videos/drive/callback",
              source,
              socialAccounts: [],
            },
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      return new Response(
        JSON.stringify({
          data: {
            items: [sampleVideo],
            countsByStatus: {
              pending_approval: 200,
              approved: 0,
              scheduled: 0,
              publishing: 0,
              published: 0,
              rejected: 0,
              failed: 0,
            },
            countsByCharacter: { Rafael: 50, Alex: 50, "Dr. Vital": 50, Sirlene: 50 },
            source,
            socialAccounts: [],
          },
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    }) as typeof fetch;
  });

  afterEach(() => {
    global.fetch = originalFetch;
    cleanup();
  });

  it("renderiza a fila de videos e o player de revisao sem erro de runtime", async () => {
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={qc}>
        <AprovacaoVideosClient />
      </QueryClientProvider>,
    );

    expect(await screen.findByDisplayValue("VID-RAF-PUB-001 — Antissabotagem 90s")).toBeTruthy();
    expect(screen.getByTitle("VID-RAF-PUB-001 — Antissabotagem 90s").tagName).toBe("IFRAME");
    expect(screen.getByText("Aprovar na grade")).toBeTruthy();
  });
});
