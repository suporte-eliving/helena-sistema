// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { ComponentProps } from "react";
import { renderToString } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";

import MarketingApprovalsPage from "@/app/app/marketing/(editorial)/aprovacoes/page";
import { destinoInstagramDeTeste } from "@/lib/channels/marketing/fixtures/destino-instagram";
import { MarketingApprovalsView } from "./MarketingApprovalsView";

const mocks = vi.hoisted(() => ({
  transition: vi.fn(), refresh: vi.fn(), contexto: vi.fn(), revisoes: vi.fn(), biblioteca: vi.fn(),
}));
vi.mock("@/app/app/marketing/_lib/context", () => ({ loadMarketingWorkspaceContext: mocks.contexto }));
vi.mock("@/app/app/marketing/_lib/queries", () => ({
  loadApprovalsData: mocks.revisoes, loadMediaLibraryData: mocks.biblioteca,
}));
vi.mock("@/lib/marketing/previa-da-midia", () => ({
  urlPublicaDaMidia: (url?: string) => url?.startsWith("https://media.invalid/") ? url : null,
}));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: mocks.refresh }) }));
vi.mock("@/hooks/i18n/useT", () => ({ useT: () => (s: string) => s }));
vi.mock("@/hooks/i18n/useLocaleDeData", () => ({ useTagDeIdioma: () => "pt-BR" }));
vi.mock("@/app/app/marketing/workflow-actions", () => ({
  transitionMarketingPostWorkflowAction: mocks.transition,
  addMarketingPostCommentAction: vi.fn(), createExternalApprovalLinkAction: vi.fn(), revokeExternalApprovalLinkAction: vi.fn(),
}));

const data = "2026-01-12T10:00:00.000Z";
type Props = ComponentProps<typeof MarketingApprovalsView>;
function props(postId: string | null = "alvo", revision = 7): Props {
  const post = {
    id: "alvo", revision, status: "review", organizationId: "empresa", title: "Peça escolhida",
    content: "Revisar o texto", targets: [], mediaItems: [], tags: [], approvedRevision: null,
    createdAt: data, updatedAt: data, approvalRequired: true,
  };
  return {
    ctx: { activeOrg: { id: "empresa", timezone: "UTC" } },
    posts: [{ ...post, id: "outra", title: "Outra peça", revision: 2 }, post],
    initialPostId: postId, versionsByPost: {}, commentsByPost: {}, linksByPost: {}, renderedAtIso: data,
    page: 1, pages: 2, unavailable: false,
  } as unknown as Props;
}

afterEach(() => { cleanup(); vi.clearAllMocks(); });
describe("Revisão de Marketing no PC", () => {
  it("não aprova a primeira peça no lugar de um endereço desatualizado", () => {
    render(<MarketingApprovalsView {...props("ausente")} />);
    expect(screen.getByRole("alert").textContent).toContain("indisponível");
    expect(screen.queryByRole("button", { name: /Aprovar revisão/ })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: /Peça escolhida/ }));
    expect(screen.getByRole("button", { name: /Aprovar revisão v7/ })).toBeTruthy();
    expect(mocks.transition).not.toHaveBeenCalled();
  });
  it("requer seleção explícita se a revisão mudar durante a leitura", () => {
    const view = render(<MarketingApprovalsView {...props()} />);
    expect(screen.getByRole("button", { name: /Aprovar revisão v7/ })).toBeTruthy();
    view.rerender(<MarketingApprovalsView {...props("alvo", 8)} />);
    expect(screen.queryByRole("button", { name: /Aprovar revisão/ })).toBeNull();
    expect(mocks.transition).not.toHaveBeenCalled();
  });
  it("envia a versão lida e não a de outra postagem", async () => {
    mocks.transition.mockResolvedValue({ ok: true, data: { status: "approved" } });
    render(<MarketingApprovalsView {...props()} />);
    fireEvent.click(screen.getByRole("button", { name: /Aprovar revisão v7/ }));
    await waitFor(() => expect(mocks.refresh).toHaveBeenCalledTimes(1));
    expect(mocks.transition).toHaveBeenCalledWith(expect.objectContaining({
      postId: "alvo", expectedRevision: 7, operation: "approve",
    }));
  });
  it("não permite decidir na empresa errada ou com consulta incompleta", () => {
    const entrada = props();
    entrada.ctx.activeOrg.id = "outra empresa";
    const view = render(<MarketingApprovalsView {...entrada} />);
    expect(screen.getByRole("alert").textContent).toContain("Troque para a empresa");
    expect(screen.queryByRole("button", { name: /Aprovar revisão/ })).toBeNull();
    view.rerender(<MarketingApprovalsView {...props()} unavailable />);
    expect(screen.queryByRole("button", { name: /Aprovar revisão/ })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Tentar novamente" }));
    expect(mocks.refresh).toHaveBeenCalledTimes(1);
  });
});

describe("O conteúdo aprovado corresponde ao destino", () => {
  const foto = "7dc30cc4-e309-4a4f-a825-cb3c15ceb538";
  const comum = "9d7a3b4b-78b2-4f3d-9a10-a150f50b2f16";
  const conexao = "693bea27-3924-4987-8bcd-6434c6187a33";
  const canal = { ...destinoInstagramDeTeste(conexao, "perfil-a"), content_type: "feed" } as const;
  const arquivo = {
    id: foto, brandId: "marca", organizationId: "empresa", mediaType: "image",
    storagePath: "empresa/marketing/a.jpg", resolvedPreviewUrl: "https://media.invalid/a.jpg",
  };
  const principal = {
    ...arquivo, brandId: null, id: comum, storagePath: "empresa/marketing/b.jpg",
    resolvedPreviewUrl: "https://media.invalid/b.jpg",
  };
  const pedido = () => screen.getByRole("button", { name: /Aprovar revisão v7/ });
  type Post = Props["posts"][number];

  async function abrir(biblioteca: unknown[], alteracao: Partial<Post> = {}) {
    const entrada = props();
    const post: Post = {
      ...entrada.posts[1]!, brandId: "marca", targets: [canal],
      mediaItems: [{ asset_id: comum, type: "image" }],
      targetOverrides: {
        [`${conexao}:perfil-a`]: {
          custom_content: "Legenda exclusiva", first_comment: "Comentário do perfil A",
          media_items: [{ type: "image", asset_id: foto, alt_text: "Imagem escolhida no perfil A" }],
        },
      },
      ...alteracao,
    };
    mocks.contexto.mockResolvedValue({
      ctx: { ...entrada.ctx, selectedBrandId: "marca", estudioEnabled: false },
      db: {}, effectiveOrgIds: ["empresa", "outra"],
    });
    mocks.revisoes.mockResolvedValue({ ...entrada, posts: [post], total: 1, pageSize: 10 });
    mocks.biblioteca.mockResolvedValue({ assets: biblioteca });
    render(await MarketingApprovalsPage({ searchParams: Promise.resolve({ post: post.id }) }));
  }

  function hidratar(caso: "pronta" | "pendente" | "outra origem" | "quebrada") {
    const entrada = props();
    entrada.posts[1]!.mediaItems = [arquivo, principal].map((item) => ({
      type: "image" as const, asset_id: item.id, url: item.resolvedPreviewUrl,
    }));
    const tela = <MarketingApprovalsView {...entrada} />;
    const container = document.createElement("div");
    const pagina = new DOMParser().parseFromString(renderToString(tela), "text/html");
    container.append(...Array.from(pagina.body.childNodes));
    document.body.appendChild(container);
    const imagens = container.querySelectorAll("img");
    expect(imagens).toHaveLength(2);
    imagens.forEach((img, i) => {
      // A primeira terminou antes da hidratação. A segunda varia sem emitir evento artificial.
      const pronta = i === 0 || caso !== "pendente";
      const integra = pronta && !(i === 1 && caso === "quebrada");
      Object.defineProperties(img, {
        complete: { value: pronta },
        currentSrc: { value: i === 1 && caso === "outra origem" ? arquivo.resolvedPreviewUrl : img.src },
        naturalWidth: { value: integra ? 512 : 0 },
        naturalHeight: { value: integra ? 512 : 0 },
      });
    });
    render(tela, { container, hydrate: true });
    expect(container.querySelector("img")).toBe(imagens[0]);
    return imagens;
  }

  it("confere as prévias já carregadas antes da hidratação sem aprovar automaticamente", async () => {
    hidratar("pronta");
    expect(pedido()).toBeEnabled();
    expect(mocks.transition).not.toHaveBeenCalled();
    mocks.transition.mockResolvedValue({ ok: true, data: { status: "approved" } });
    fireEvent.click(pedido());
    await waitFor(() => expect(mocks.transition).toHaveBeenCalledTimes(1));
    expect(mocks.transition).toHaveBeenCalledWith(expect.objectContaining({
      operation: "approve", postId: "alvo", expectedRevision: 7,
    }));
  });

  it("aguarda a última mídia mesmo quando outra já foi carregada no HTML inicial", () => {
    const imagens = hidratar("pendente");
    expect(pedido()).toBeDisabled();
    fireEvent.load(imagens[1]!);
    expect(pedido()).toBeEnabled();
    expect(mocks.transition).not.toHaveBeenCalled();
  });

  it.each(["outra origem", "quebrada"] as const)("bloqueia a decisão para foto com %s na montagem", (caso) => {
    hidratar(caso);
    expect(pedido()).toBeDisabled();
    if (caso === "quebrada") expect(screen.getByText(/Há mídia indisponível/)).toBeInTheDocument();
    fireEvent.click(pedido());
    expect(mocks.transition).not.toHaveBeenCalled();
  });

  it("mostra a substituição e a mídia geral apenas nos respectivos destinos", async () => {
    await abrir([principal, arquivo], { targets: [canal, { ...canal, destination_id: "perfil-b" }] });
    expect(mocks.biblioteca).toHaveBeenCalledWith(
      expect.anything(), expect.objectContaining({ selectedBrandId: null }), ["empresa"],
    );
    expect(screen.getByText("Legenda exclusiva")).toBeInTheDocument();
    expect(screen.getByText(/Comentário do perfil A/)).toBeInTheDocument();
    const imagens = document.querySelectorAll("img");
    expect(imagens).toHaveLength(2);
    expect(imagens[0]).toHaveAttribute("src", arquivo.resolvedPreviewUrl);
    expect(imagens[1]).toHaveAttribute("src", principal.resolvedPreviewUrl);
    expect(pedido()).toBeDisabled();
    fireEvent.load(imagens[0]!);
    expect(pedido()).toBeDisabled();
    fireEvent.load(imagens[1]!);
    expect(pedido()).toBeEnabled();
  });

  it("resolve a foto específica mesmo quando não há mídia geral e exige que carregue", async () => {
    await abrir([arquivo], { mediaItems: [] });
    const imagem = screen.getByAltText("Imagem escolhida no perfil A");
    expect(imagem).toHaveAttribute("src", arquivo.resolvedPreviewUrl);
    fireEvent.error(imagem);
    expect(pedido()).toBeDisabled();
    expect(screen.getByRole("button", { name: "Solicitar ajustes" })).toBeEnabled();
    fireEvent.click(pedido());
    expect(mocks.transition).not.toHaveBeenCalled();
  });

  it.each([
    { organizationId: "outra" }, { brandId: "marca-externa" }, { mediaType: "video" },
    { resolvedPreviewUrl: null },
  ])("recusa foto inválida sem substituí-la pela geral %#", async (mudanca) => {
    await abrir([principal, { ...arquivo, ...mudanca }]);
    expect(document.querySelector("img")).toBeNull();
    expect(pedido()).toBeDisabled();
    expect(mocks.transition).not.toHaveBeenCalled();
  });

  it("não troca um arquivo de biblioteca por uma URL declarada no destino", async () => {
    await abrir([principal, arquivo], {
      targetOverrides: {
        instagram: { media_items: [{ type: "image", asset_id: foto, url: "https://media.invalid/intrusa.jpg" }] },
      },
    });
    expect(document.querySelector("img")).toBeNull();
    expect(pedido()).toBeDisabled();
  });
});
