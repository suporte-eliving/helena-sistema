import { describe, expect, it, vi } from "vitest";

import { estudioMarketingAssetIdentity } from "@/lib/channels/marketing/arquivo-do-estudio";
import { BUCKET_MIDIA_SOCIAL } from "@/lib/video-approval/types";
import { origemDaMidia, previaDaMidia } from "./previa-da-midia";

const org = "empresa-a";
const ref = "exportacao-1";
const id = estudioMarketingAssetIdentity(org, ref);
const row = {
  id: id.id,
  organization_id: org,
  estudio_export_ref: ref,
  source_kind: "estudio_export",
  media_type: "video",
  storage_bucket: BUCKET_MIDIA_SOCIAL,
  storage_path: org + "/marketing/estudio/" + id.objectKey + ".mp4",
};

function armazenamento() {
  const sign = vi.fn(async () => ({ data: { signedUrl: "/previa" }, error: null }));
  const from = vi.fn(() => ({ createSignedUrl: sign }));
  const db = { storage: { from } } as unknown as Parameters<typeof previaDaMidia>[0];
  return { from, sign, db };
}

describe("prévia da exportação registrada pelo Estúdio", () => {
  it("assina o arquivo registrado na pasta de vídeos sem assinar miniaturas arbitrárias", async () => {
    const { from, sign, db } = armazenamento();
    const origin = origemDaMidia(org, {
      ...row,
      thumbnail_storage_path: org + "/outra-origem.jpg",
    });
    expect(await previaDaMidia(db, org, origin)).toBe("/previa");
    expect(await previaDaMidia(db, org, origin, true)).toBeNull();
    expect(origin.thumbnail_storage_path).toBeNull();
    expect(from).toHaveBeenCalledWith(BUCKET_MIDIA_SOCIAL);
    expect(sign).toHaveBeenCalledWith(row.storage_path, 3600);
    expect(sign).toHaveBeenCalledTimes(1);
  });

  it.each([
    { organization_id: "empresa-b" },
    { id: "outro" },
    { source_kind: "upload" },
    { storage_bucket: "desconhecido" },
    { storage_path: org + "/arquivo-sem-vinculo.mp4" },
    { storage_path: row.storage_path + ".jpg" },
  ])("nega mídia sem identidade correspondente %j", async (change) => {
    const { from, db } = armazenamento();
    const source = origemDaMidia(org, { ...row, ...change });
    expect(await previaDaMidia(db, org, source)).toBeNull();
    expect(from).not.toHaveBeenCalled();
  });
});
