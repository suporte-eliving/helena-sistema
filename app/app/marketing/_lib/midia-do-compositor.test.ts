import { describe, expect, it } from "vitest";

import { linkDaBiblioteca, midiaDisponivel, referenciaDaBiblioteca, selecionarMidiaInicial } from "./midia-do-compositor";
import type { MarketingMediaAssetRecord, MarketingWorkspaceContext } from "./types";

const ctx = {
  activeOrg: { id: "empresa" }, selectedBrandId: "marca",
  brands: [{ id: "marca", organization_id: "empresa" }],
} as unknown as MarketingWorkspaceContext;
const asset = {
  id: "arquivo", organizationId: "empresa", brandId: "marca", mediaType: "image", mimeType: "image/png",
  sourceKind: "upload", storagePath: "empresa/marketing/foto.png", storageBucket: "whatsapp-media",
  resolvedPreviewUrl: "https://crm.invalid/previa", coverUrl: "https://crm.invalid/capa",
  width: 1080, height: 1080, altText: "Foto",
} as MarketingMediaAssetRecord;
const params = Object.fromEntries(new URL(linkDaBiblioteca(asset), "https://crm.invalid").searchParams);
describe("Biblioteca e compositor", () => {
  it("leva o arquivo exato e sua marca, sem gravar a prévia assinada ou o caminho", () => {
    expect(params).toEqual({ modo: "nova", fonte: "biblioteca", midia: "arquivo", marca: "marca" });
    expect(selecionarMidiaInicial(ctx, params, [{ ...asset, id: "outro" }, asset], true)).toBe(asset);
    const ref = referenciaDaBiblioteca(asset, 2);
    expect(ref).toMatchObject({ asset_id: "arquivo", type: "image", alt_text: "Foto", order: 2 });
    expect(ref).not.toHaveProperty("url");
    expect(ref).not.toHaveProperty("storage_path");
    expect(ref).not.toHaveProperty("cover_url");
  });
  it("aceita o endereço anterior para um ativo sem marca e sem modo Drive", () => {
    const semMarca = { ...asset, brandId: null };
    expect(selecionarMidiaInicial({ ...ctx, selectedBrandId: null }, { modo: "nova", midia: asset.id }, [semMarca], true)).toBe(semMarca);
  });
  it.each([
    { organizationId: "outra" }, { brandId: "outra" }, { storagePath: "outra/marketing/foto.png" }, { storageBucket: null },
  ])("não anexa mídia de outra empresa, outra marca ou sem arquivo %#", (campos) => {
    const item = { ...asset, ...campos };
    expect(midiaDisponivel(ctx, item)).toBe(false);
    expect(selecionarMidiaInicial(ctx, params, [item], true)).toBeNull();
  });
  it("não substitui uma versão do Drive nem sobrescreve um rascunho em edição", () => {
    expect(selecionarMidiaInicial(ctx, params, [asset], false)).toBeNull();
    expect(selecionarMidiaInicial(ctx, { ...params, versao: "v1" }, [asset], true)).toBeNull();
    expect(selecionarMidiaInicial(ctx, { ...params, editar: "rascunho" }, [asset], true)).toBeNull();
    expect(selecionarMidiaInicial(ctx, { ...params, marca: "inexistente" }, [asset], true)).toBeNull();
    expect(selecionarMidiaInicial(ctx, params, [asset, asset], true)).toBeNull();
  });
});
