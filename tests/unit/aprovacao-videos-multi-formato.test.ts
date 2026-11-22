import { describe, expect, it } from "vitest";

import { resolverContasDestino } from "@/lib/video-approval/schedule";
import {
  chaveUnicaDestinoVideo,
  resolverPlacementDoAlvo,
  videoTargetAccountSchema,
  type VideoTargetAccount,
} from "@/lib/video-approval/types";

describe("Aprovação de Vídeos — Multi-Formato (Reels Fixo + Story 24h + TikTok)", () => {
  const todosAtivos: VideoTargetAccount[] = [
    {
      platform: "instagram",
      accountId: "ig_acc_1",
      label: "@conta.ig",
      contentType: "reel",
      instagramContentType: "reel",
      shareToFeed: true,
    },
    {
      platform: "instagram",
      accountId: "ig_acc_1",
      label: "@conta.ig",
      contentType: "story",
      instagramContentType: "story",
    },
    {
      platform: "facebook",
      accountId: "fb_page_1",
      label: "Página Oficial",
      contentType: "reel",
      shareToFeed: true,
    },
    {
      platform: "facebook",
      accountId: "fb_page_1",
      label: "Página Oficial",
      contentType: "story",
    },
    {
      platform: "tiktok",
      accountId: "tt_acc_1",
      label: "@conta.tiktok",
      contentType: "video",
    },
  ];

  it("preserva simultaneamente Reels Fixo e Story 24h na mesma conta de Instagram e Facebook sem colisão", () => {
    const resolvidos = resolverContasDestino(
      { character_name: "Geral", target_accounts: [] },
      { defaultTargets: todosAtivos, characterTargets: {} },
    );

    expect(resolvidos).toHaveLength(5);
    expect(resolvidos.map(chaveUnicaDestinoVideo)).toEqual([
      "instagram:ig_acc_1:reel",
      "instagram:ig_acc_1:story",
      "facebook:fb_page_1:reel",
      "facebook:fb_page_1:story",
      "tiktok:tt_acc_1:video",
    ]);

    const igReel = resolvidos.find(
      (c) => c.platform === "instagram" && resolverPlacementDoAlvo(c) === "reel",
    );
    const fbReel = resolvidos.find(
      (c) => c.platform === "facebook" && resolverPlacementDoAlvo(c) === "reel",
    );
    expect(igReel?.shareToFeed).toBe(true);
    expect(fbReel?.shareToFeed).toBe(true);
  });

  it("respeita a desmarcação individual: ao desativar Story do Instagram, mantém Reels do Instagram e os demais formatos", () => {
    const semStoryInstagram = todosAtivos.filter(
      (c) => chaveUnicaDestinoVideo(c) !== "instagram:ig_acc_1:story",
    );

    const resolvidos = resolverContasDestino(
      { character_name: "Geral", target_accounts: semStoryInstagram },
      { defaultTargets: todosAtivos, characterTargets: {} },
    );

    expect(resolvidos).toHaveLength(4);
    expect(resolvidos.map(chaveUnicaDestinoVideo)).toEqual([
      "instagram:ig_acc_1:reel",
      "facebook:fb_page_1:reel",
      "facebook:fb_page_1:story",
      "tiktok:tt_acc_1:video",
    ]);
  });

  it("mantém retrocompatibilidade total com alvos antigos gravados apenas com instagramContentType", () => {
    const legado = videoTargetAccountSchema.parse({
      platform: "instagram",
      accountId: "ig_legado",
      instagramContentType: "reel",
    });

    const resolvidos = resolverContasDestino(
      { character_name: "Geral", target_accounts: [legado] },
      { defaultTargets: [], characterTargets: {} },
    );

    expect(resolvidos).toHaveLength(1);
    expect(resolvidos[0]?.contentType).toBe("reel");
    expect(resolvidos[0]?.shareToFeed).toBe(true);
  });
});
