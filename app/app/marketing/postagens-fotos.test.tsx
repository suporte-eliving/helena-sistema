import { beforeEach, describe, expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({
  carregar: vi.fn(), drive: vi.fn(), arquivo: vi.fn(), biblioteca: vi.fn(), previa: vi.fn(),
  listar: vi.fn(), aprovacoes: vi.fn(),
}));
vi.mock("@/components/marketing/MarketingApprovalsView", () => ({ MarketingApprovalsView: () => null }));
vi.mock("@/components/marketing/MarketingPostsView", () => ({ MarketingPostsView: () => null }));
vi.mock("@/lib/organizacao/operante", () => ({ assertOrgOperante: vi.fn() }));
vi.mock("@/lib/marketing/drive", () => ({
  listMarketingDriveWorkspace: m.drive, readDriveAsset: m.arquivo,
}));
vi.mock("@/lib/marketing/previa-da-midia", () => ({
  origemDaMidia: (_org: string, row: unknown) => row, previaDaMidia: m.previa,
}));
vi.mock("@/app/app/marketing/_lib/context", () => ({
  loadMarketingWorkspaceContext: m.carregar, loadTeamMembers: async () => [],
  loadConnectionsAndDestinations: async () => ({ authorizedDestinations: [] }),
}));
vi.mock("@/app/app/marketing/_lib/queries", () => ({
  loadPostsRecords: m.listar, loadApprovalsData: m.aprovacoes,
  loadCampaignsData: async () => ({ campaigns: [] }), loadMediaLibraryData: m.biblioteca,
}));

import MarketingPostsPage from "./(editorial)/postagens/page";
import MarketingApprovalsPage from "./(editorial)/aprovacoes/page";

const org = "693bea27-3924-4987-8bcd-6434c6187a33";
const marca = "1e2ee004-a30c-4445-a577-1a82e3518499";
const outro = "8b61cbf3-af4d-4dda-97ce-6efba70d05a4";
const id = "46ae8723-2fa1-424a-b751-056bcfa6788a";
const foto = {
  id, organization_id: org, brand_id: marca, archived_at: null,
  source_kind: "upload", media_type: "image", mime_type: "image/jpeg",
  storage_bucket: "whatsapp-media", storage_path: org + "/marketing/2026-12-28/" + id + ".jpg",
  sha256_hash: "ab".repeat(32), size_bytes: 280, external_url: null,
  thumbnail_storage_path: null, thumbnail_url: null, estudio_export_ref: null, estudio_project_id: null,
  parent_asset_id: null, target_network_variant: null,
  drive_file_id: null, drive_version: null, drive_source_revision: null,
};
function preparar(data: unknown[], error: unknown = null) {
  const builder = {
    data, error, select() { return this; }, eq() { return this; }, is() { return this; },
    not() { return this; }, order() { return this; },
  };
  m.carregar.mockResolvedValue({
    ctx: {
      userId: outro, activeOrg: { id: org }, eligibleOrgs: [{ id: org }],
      selectedBrandId: marca, brands: [{ organization_id: org, id: marca, name: "Marca A" }],
    },
    db: { from: () => builder }, effectiveOrgIds: [org],
  });
}
beforeEach(() => {
  vi.clearAllMocks();
  preparar([foto]);
  m.listar.mockResolvedValue({ posts: [], total: 0 });
  m.drive.mockResolvedValue({ settings: {}, files: [] });
  m.arquivo.mockResolvedValue({ id, reviewStatus: "approved", version: "v2" });
  m.previa.mockResolvedValue("https://storage.invalid/previa");
});

async function abrir(fonte: string, versao?: string) {
  const pagina = await MarketingPostsPage({
    searchParams: Promise.resolve({ modo: "nova", midia: id, marca, fonte, versao }),
  });
  return pagina.props as Record<string, unknown>;
}

describe("Atalhos de Imagens vinculados à empresa", () => {
  it.each([
    { modo: "nova", fonte: "biblioteca" }, { editar: id },
  ])("não abre outra empresa pelo atalho antigo %#", async (params) => {
    const pagina = await MarketingPostsPage({
      searchParams: Promise.resolve({ ...params, organization_id: outro }),
    });
    expect(pagina.props).toMatchObject({ role: "alert" });
    expect(m.listar).not.toHaveBeenCalled();
    expect(m.drive).not.toHaveBeenCalled();
  });
  it("recusa revisão da aba antiga antes de carregar prévias da outra empresa", async () => {
    const pagina = await MarketingApprovalsPage({
      searchParams: Promise.resolve({ post: id, organization_id: outro }),
    });
    expect(pagina.props).toMatchObject({ role: "alert" });
    expect(m.aprovacoes).not.toHaveBeenCalled();
    expect(m.biblioteca).not.toHaveBeenCalled();
  });
  it("não substitui uma marca removida pela opção de todas as marcas", async () => {
    const pagina = await MarketingPostsPage({
      searchParams: Promise.resolve({ modo: "nova", fonte: "biblioteca", marca_inicial: outro, organization_id: org }),
    });
    expect(pagina.props).toMatchObject({ role: "alert" });
    expect(m.listar).not.toHaveBeenCalled();
    expect(m.previa).not.toHaveBeenCalled();
  });
  it("preenche a marca do atalho sem esconder a foto sem marca", async () => {
    preparar([{ ...foto, brand_id: null }]);
    const contexto = await m.carregar();
    m.carregar.mockResolvedValueOnce({ ...contexto, ctx: { ...contexto.ctx, selectedBrandId: null } });
    const pagina = await MarketingPostsPage({
      searchParams: Promise.resolve({ modo: "nova", fonte: "biblioteca", marca_inicial: marca, organization_id: org }),
    });
    expect(pagina.props).toMatchObject({
      openNewComposer: true, initialBrandId: marca, initialLibraryAsset: null,
      mediaAssets: [{ id, brandId: null }], driveUnavailable: false,
    });
  });
});

describe("Leitura por ID da fila de imagens", () => {
  const registro = { id, organizationId: org, brandId: marca, title: "Título repetido", status: "cancelled" };
  const abrirItem = (params: Partial<Record<string, string>> = {}) => MarketingPostsPage({
    searchParams: Promise.resolve({ post: id, organization_id: org, ...params }),
  });

  it.each([marca, null])("consulta só o post da empresa ativa, inclusive sem marca (%s)", async (brandId) => {
    const post = { ...registro, brandId };
    m.listar.mockResolvedValue({ posts: [post], total: 1 });
    const pagina = await abrirItem({ q: registro.title, pagina: "8" });
    expect(m.listar).toHaveBeenCalledTimes(1);
    expect(m.listar).toHaveBeenCalledWith(expect.anything(), expect.anything(), [org],
      { postId: id, limit: 1, calendar: true });
    expect(pagina.props).toMatchObject({
      posts: [post], currentPage: 1, totalCount: 1, initialSearch: "",
      initialEditingPost: null, openNewComposer: false,
    });
  });

  it.each([
    { organization_id: outro }, { post: "" }, { post: "inválido" },
    { consolidado: "1" }, { editar: outro }, { modo: "nova" },
  ])("não amplia a leitura nem abre o compositor com parâmetro incompatível %#", async (extra) => {
    const pagina = await abrirItem(extra);
    expect(pagina.props).toMatchObject({ role: "alert" });
    expect(m.listar).not.toHaveBeenCalled();
    expect(m.drive).not.toHaveBeenCalled();
  });

  it.each([
    [], [{ ...registro, id: outro }], [{ ...registro, organizationId: outro }],
    [{ ...registro, brandId: outro }], [registro, { ...registro, id: outro }],
  ].map((posts) => ({ posts })))("recusa retorno ausente, ambíguo ou fora do escopo %#", async ({ posts }) => {
    m.listar.mockResolvedValue({ posts, total: posts.length });
    const pagina = await abrirItem();
    expect(pagina.props).toMatchObject({ role: "alert" });
    expect(m.listar).toHaveBeenCalledTimes(1);
    expect(m.drive).not.toHaveBeenCalled();
    expect(m.previa).not.toHaveBeenCalled();
  });
});

describe("Postagens com fotos da biblioteca e vídeos do Drive", () => {
  it("confere empresa, marca, hash e origem antes de assinar a prévia", async () => {
    preparar([
      foto, { ...foto, id: outro, organization_id: outro }, { ...foto, id: outro, brand_id: outro },
      { ...foto, id: outro, sha256_hash: null }, { ...foto, id: outro, drive_version: "v1" },
      { ...foto, id: outro, external_url: "https://storage.invalid/extra" },
      { ...foto, id: outro, storage_path: outro + "/marketing/2026-12-28/" + id + ".jpg" },
    ]);
    const props = await abrir("biblioteca");
    expect(props).toMatchObject({ driveMode: true, openNewComposer: true,
      initialLibraryAsset: { id, brandId: marca }, initialDriveFile: null });
    expect(props.mediaAssets).toHaveLength(1);
    expect(JSON.stringify(props.mediaAssets)).not.toContain(foto.sha256_hash);
    expect(m.previa).toHaveBeenCalledOnce();
    expect(m.arquivo).not.toHaveBeenCalled();
    expect(m.biblioteca).not.toHaveBeenCalled();
  });
  it("não troca uma versão divergente por foto ou vídeo de outra revisão", async () => {
    expect(await abrir("drive", "v1")).toMatchObject({
      initialLibraryAsset: null, initialDriveFile: null, drivePrefillUnavailable: true, openNewComposer: false,
    });
    expect(await abrir("biblioteca", "v1")).toMatchObject({
      initialLibraryAsset: null, initialDriveFile: null, missingLibraryAsset: true, openNewComposer: false,
    });
    expect(await abrir("drive", "v2")).toMatchObject({
      initialLibraryAsset: null, initialDriveFile: { id, version: "v2" }, openNewComposer: true,
    });
  });
  it("permite o vídeo aprovado se a consulta de fotos falhar e informa a falha", async () => {
    preparar([], { message: "indisponível" });
    const props = await abrir("drive", "v2");
    expect(props).toMatchObject({ libraryUnavailable: true, initialDriveFile: { id }, openNewComposer: true });
    expect(m.previa).not.toHaveBeenCalled();
  });
  it("não recorre à biblioteca irrestrita se falhar a consulta do modo Drive", async () => {
    m.drive.mockRejectedValueOnce(new Error("consulta falhou"));
    expect(await abrir("biblioteca")).toMatchObject({
      driveMode: true, libraryUnavailable: true, driveUnavailable: true, openNewComposer: false,
    });
    expect(m.biblioteca).not.toHaveBeenCalled();
  });
  it("preserva a biblioteca habitual nas empresas sem Drive", async () => {
    m.drive.mockResolvedValueOnce({ settings: null, files: [] });
    m.biblioteca.mockResolvedValueOnce({ assets: [] });
    expect(await abrir("biblioteca")).toMatchObject({ driveMode: false, libraryUnavailable: false });
    expect(m.biblioteca).toHaveBeenCalledOnce();
  });
});
