// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { ComponentProps } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { destinoInstagramDeTeste } from "@/lib/channels/marketing/fixtures/destino-instagram";
import { traduzir } from "@/lib/i18n/dicionario";
import { MarketingPostsView } from "./MarketingPostsView";

const m = vi.hoisted(() => ({ salvar: vi.fn(), mover: vi.fn(), atualizar: vi.fn(), espanhol: false }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: m.atualizar }) }));
vi.mock("@/hooks/i18n/useT", () => ({ useT: () => (texto: string) => m.espanhol ? traduzir(texto, "es") : texto }));
vi.mock("@/hooks/i18n/useLocaleDeData", () => ({ useTagDeIdioma: () => "pt-BR" }));
vi.mock("@/app/app/marketing/actions", () => ({
  createSignedMediaUploadAction: vi.fn(), registerMediaAssetAction: vi.fn(),
}));
vi.mock("@/app/app/marketing/workflow-actions", () => ({
  transitionMarketingPostWorkflowAction: m.mover, saveMarketingPostDraftAction: m.salvar,
  duplicateMarketingPostAction: vi.fn(),
}));

const perfil = destinoInstagramDeTeste("conexao", "perfil");
const hora = "2027-04-15T17:15:00Z";
type Props = ComponentProps<typeof MarketingPostsView>;
function dados(status: string, entregas: string[]) {
  const post = {
    id: "foto", organizationId: "empresa", title: "Primeira foto", content: "Conteúdo",
    status, entryKind: "post", revision: 1, tags: [], mediaItems: [], targets: [], targetOverrides: {},
    scheduledAt: hora, updatedAt: hora, scheduledTimezone: "America/Sao_Paulo", approvalRequired: true,
    deliveries: entregas.map((estado, i) => ({
      id: "alvo-" + i, revision: 1, platform: perfil.platform, provider: perfil.provider, status: estado,
    })),
  };
  return {
    ctx: { userId: "gestor", activeOrg: { id: "empresa", timezone: "America/Sao_Paulo", role: "manager" },
      selectedBrandId: null, brands: [], consolidatedMode: false },
    posts: [post], totalCount: 1, currentPage: 1, pageSize: 20, initialSearch: "",
    initialStatusFilter: "all", initialKindFilter: "all", initialCampaignFilter: "all",
    authorizedDestinations: [], mediaAssets: [], driveFiles: [], members: [], campaigns: [],
    initialEditingPost: null, initialDriveFile: null, prefilledDate: null, openNewComposer: false,
  } as unknown as Props;
}

afterEach(() => { cleanup(); m.espanhol = false; vi.clearAllMocks(); });

describe("Link de mídia no editor de postagens", () => {
  function abrirLink(url: string) {
    const props = dados("draft", []);
    render(<MarketingPostsView {...props} posts={[]} initialEditingPost={props.posts[0]!} />);
    fireEvent.click(screen.getByRole("button", { name: "Endereço externo" }));
    preencher("Endereço público seguro (HTTPS)", url);
  }

  function preencher(nome: string, value: string) {
    fireEvent.change(screen.getByLabelText(nome), { target: { value } });
  }

  function anexar() {
    fireEvent.click(screen.getByRole("button", { name: "Anexar" }));
  }

  async function salvar() {
    m.salvar.mockResolvedValueOnce({ ok: true, data: { postId: "foto", revision: 2, status: "draft" } });
    fireEvent.click(screen.getByTitle("Salvar rascunho"));
    await screen.findByText(/Rascunho salvo com sucesso/);
    expect(m.salvar).toHaveBeenCalledOnce();
    expect(m.mover).not.toHaveBeenCalled();
    return m.salvar.mock.calls[0]![0].payload.media_items;
  }

  it("retém a ordem, a extensão real do caminho e as medidas individuais no rascunho", async () => {
    const primeira = "https://midia.invalid/Foto.JpEg?nome=outra.png";
    const segunda = "https://midia.invalid/Foto.pNg#outra.jpg";
    abrirLink(primeira);
    preencher("Largura em pixels", "1080");
    preencher("Altura em pixels", "1920");
    anexar();
    fireEvent.click(screen.getByRole("button", { name: "Endereço externo" }));
    preencher("Endereço público seguro (HTTPS)", segunda);
    anexar();
    const fotos = await salvar();
    expect(fotos).toEqual([
      expect.objectContaining({ type: "image", order: 0, url: primeira, mime_type: "image/jpeg", width: 1080, height: 1920 }),
      expect.objectContaining({ type: "image", order: 1, url: segunda, mime_type: "image/png" }),
    ]);
    expect(fotos[1]).not.toHaveProperty("width");
    expect(fotos[1]).not.toHaveProperty("height");
  });

  it("exige o formato explícito se o endereço não tem extensão e remove o aviso após anexar", async () => {
    const url = "https://midia.invalid/obter?nome=aparente.jpg";
    abrirLink(url);
    anexar();
    expect(screen.getByText("Selecione o formato da imagem para continuar.")).toBeTruthy();
    preencher("Formato da imagem", "image/png");
    anexar();
    expect(screen.queryByText("Selecione o formato da imagem para continuar.")).toBeNull();
    expect(await salvar()).toEqual([expect.objectContaining({ type: "image", url, mime_type: "image/png" })]);
  });

  it("não transfere medidas e formato a outro link nem anexa um par incompleto", async () => {
    const url = "https://midia.invalid/segunda";
    abrirLink("https://midia.invalid/primeira");
    preencher("Formato da imagem", "image/jpeg");
    preencher("Largura em pixels", "1080");
    anexar();
    expect(screen.getByText(/Informe a largura e a altura em pixels/)).toBeTruthy();
    preencher("Endereço público seguro (HTTPS)", url);
    expect((screen.getByLabelText("Largura em pixels") as HTMLInputElement).value).toBe("");
    expect((screen.getByLabelText("Formato da imagem") as HTMLSelectElement).value).toBe("");
    preencher("Formato da imagem", "image/webp");
    anexar();
    expect(await salvar()).toEqual([expect.objectContaining({ type: "image", url, mime_type: "image/webp" })]);
  });

  it.each(["video", "document"])("não transporta metadados de foto para %s", async (tipo) => {
    const url = tipo === "video" ? "https://midia.invalid/ensaio.mp4" : "https://midia.invalid/folha.pdf";
    abrirLink(url);
    preencher("Largura em pixels", "1080");
    preencher("Altura em pixels", "1920");
    fireEvent.change(document.querySelector("#ext-media-type")!, { target: { value: tipo } });
    expect(screen.queryByLabelText("Largura em pixels")).toBeNull();
    anexar();
    const [arquivo] = await salvar();
    expect(arquivo).toMatchObject({ type: tipo, url });
    expect(arquivo).not.toHaveProperty("width");
    expect(arquivo).not.toHaveProperty("height");
    expect(arquivo).not.toHaveProperty("mime_type");
  });

  it("preserva a restrição ao Drive", () => {
    render(<MarketingPostsView {...dados("draft", [])} openNewComposer driveMode />);
    expect(screen.queryByRole("button", { name: "Endereço externo" })).toBeNull();
    expect(screen.queryByLabelText("Formato da imagem")).toBeNull();
  });
});

describe("Prévia da foto por conta do Instagram", () => {
  function abrir(texto?: string, video = false, misto = false, externa = false, altura = 1920, webp = false) {
    const props = dados("draft", []);
    const post = props.posts[0]!;
    post.content = "Legenda geral da amostra";
    post.targets = [{ ...perfil, account_type: "business", content_type: "story" }];
    post.mediaItems = externa
      ? [{ type: "image", url: webp ? "https://midia.invalid/foto.webp" : "https://midia.invalid/foto.jpg",
          mime_type: webp ? "image/webp" : "image/jpeg", width: 1080, height: altura }]
      : [{ type: video ? "video" : "image", asset_id: "imagem" }];
    post.targetOverrides = { "conexao:perfil": { custom_content: texto } };
    if (misto) {
      post.targetOverrides["conexao:perfil"]!.media_items = [
        { type: "video", asset_id: "video" }, { type: "image", asset_id: "imagem" },
      ];
    }
    props.authorizedDestinations = [{
      connectionId: perfil.connection_id, remoteDestinationId: perfil.destination_id, grantId: "acesso",
      organizationId: "empresa", network: perfil.platform, providerId: perfil.provider, displayName: "Conta de teste",
      grantEnabled: true, connectionEnabled: true, connectionState: "active",
      remoteStatus: "ACTIVE", minRole: "manager", allowedUserIds: [],
    }] as unknown as Props["authorizedDestinations"];
    render(<MarketingPostsView {...props} posts={[]} initialEditingPost={post} />);
    fireEvent.click(screen.getByRole("tab", { name: /Instagram/ }));
  }

  it("antecipa a recusa de um Story por link 4:5 e permite usar essa foto no Feed", () => {
    abrir("", false, false, true, 1350);
    expect(screen.getByText("Use uma foto vertical de proporção 9:16 no Story.")).toBeTruthy();
    fireEvent.change(screen.getByLabelText("Formato de publicação nesta rede"), { target: { value: "feed" } });
    expect(screen.queryByText("Use uma foto vertical de proporção 9:16 no Story.")).toBeNull();
    expect(m.mover).not.toHaveBeenCalled();
  });

  it("avisa em espanhol sobre a proporção da foto externa de Story", () => {
    m.espanhol = true;
    abrir("", false, false, true, 1350);
    expect(screen.getByText("Usa una foto vertical con relación de aspecto 9:16 en la historia.")).toBeTruthy();
    expect(screen.queryByText("Use uma foto vertical de proporção 9:16 no Story.")).toBeNull();
    expect(m.mover).not.toHaveBeenCalled();
  });

  it("sinaliza WebP no destino Instagram e ainda permite guardar o rascunho", async () => {
    abrir("", false, false, true, 1920, true);
    expect(screen.getByText(/Exporte em JPEG ou PNG/)).toBeTruthy();
    m.salvar.mockResolvedValueOnce({ ok: true, data: { postId: "foto", revision: 2, status: "draft" } });
    fireEvent.click(screen.getByTitle("Salvar rascunho"));
    await screen.findByText(/Rascunho salvo com sucesso/);
    expect(m.salvar).toHaveBeenCalledOnce();
    expect(m.mover).not.toHaveBeenCalled();
  });

  it("distingue a proporção declarada de um link e remove o aviso ao escolher Feed", () => {
    abrir("", false, false, true);
    expect(screen.getByText(/Link externo\. O Story usa as dimensões informadas/)).toBeTruthy();
    expect(screen.queryByText(/a Helena confere a proporção/)).toBeNull();
    fireEvent.change(screen.getByLabelText("Formato de publicação nesta rede"), { target: { value: "feed" } });
    expect(screen.queryByText(/Link externo\. O Story/)).toBeNull();
    expect(m.mover).not.toHaveBeenCalled();
  });

  it("avisa em espanhol quando a proporção é apenas declarada", () => {
    m.espanhol = true;
    abrir("", false, false, true);
    expect(screen.getByText(/Enlace externo\. La historia usa las dimensiones indicadas/)).toBeTruthy();
  });

  it("preserva uma legenda explicitamente vazia ao abrir uma Story e permite herdar a mestre", () => {
    abrir("");
    expect(screen.getByText(/a Helena confere a proporção/)).toBeTruthy();
    expect(screen.queryByText("Legenda geral da amostra")).toBeNull();
    expect(screen.getAllByText("Sem legenda neste destino")).toHaveLength(2);
    const reel = screen.getByRole("option", { name: /Reels/ }) as HTMLOptionElement;
    expect(reel.disabled).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: "Usar legenda mestre" }));
    expect(screen.getByText("Legenda geral da amostra")).toBeTruthy();
    expect(screen.getByText(/Use uma única foto no Story/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Não usar legenda" }));
    expect(screen.queryByText(/Use uma única foto no Story/)).toBeNull();
    expect(screen.queryByText("Legenda geral da amostra")).toBeNull();
  });

  it("apagar a variação mantém o vazio na prévia e no rascunho", async () => {
    abrir("Texto de teste");
    fireEvent.change(screen.getByLabelText("Legenda adaptada exclusivamente para este destino"),
      { target: { value: "" } });
    expect(screen.queryByText("Legenda geral da amostra")).toBeNull();
    m.salvar.mockResolvedValueOnce({ ok: true, data: { postId: "foto", revision: 2, status: "draft" } });
    fireEvent.click(screen.getByTitle("Salvar rascunho"));
    await screen.findByText(/Rascunho salvo com sucesso/);
    expect(m.salvar).toHaveBeenCalledWith(expect.objectContaining({
      payload: expect.objectContaining({ content: "Legenda geral da amostra",
        target_overrides: { "conexao:perfil": { custom_content: "" } } }),
    }));
    expect(m.mover).not.toHaveBeenCalled();
  });

  it("avisa na prévia e só oferece Feed para a variação que combina vídeo e foto", () => {
    abrir("", true, true);
    const aviso = /Use o Feed para publicar fotos e vídeos juntos/;
    expect(screen.getByText(aviso)).toBeTruthy();
    const formato = screen.getByLabelText("Formato de publicação nesta rede") as HTMLSelectElement;
    expect(Array.from(formato.options).filter((op) => !op.disabled).map((op) => op.value)).toEqual(["feed"]);
    fireEvent.change(formato, { target: { value: "feed" } });
    expect(screen.queryByText(aviso)).toBeNull();
    expect(m.mover).not.toHaveBeenCalled();
  });

  it("continua oferecendo Reel para vídeo", () => {
    abrir(undefined, true);
    expect((screen.getByRole("option", { name: /Reels/ }) as HTMLOptionElement).disabled).toBe(false);
    expect(screen.queryByText(/Use uma única foto no Story/)).toBeNull();
  });
});

describe("Postagens e cancelamento", () => {
  it.each(["cancelled", "canceled"])("distingue %s de rascunho ou envio na fila", (status) => {
    render(<MarketingPostsView {...dados(status, [status, status])} initialStatusFilter="canceled" />);
    const lista = within(screen.getByRole("article"));
    expect(lista.getAllByText("Cancelado")).toHaveLength(3);
    expect(lista.queryByText(/Na fila|Rascunho|Programado:/)).toBeNull();
    expect(lista.queryByRole("button", { name: "Cancelar" })).toBeNull();
    expect(lista.queryByRole("button", { name: /Repetir/ })).toBeNull();
    expect((screen.getByLabelText("Status") as HTMLSelectElement).value).toBe("cancelled");
  });

  it("mostra o estado de cada entrega sem cancelar a publicação parcial", () => {
    render(<MarketingPostsView {...dados("partial", ["published", "cancelled", "failed"])} />);
    const lista = within(screen.getByRole("article"));
    for (const texto of ["Falha parcial", "Publicado", "Cancelado", "Falhou"]) {
      expect(lista.getByText(texto)).toBeTruthy();
    }
    expect(lista.queryByText(/Na fila|Rascunho|Programado:/)).toBeNull();
  });

  it("só cancela após confirmação, mantém a edição e não dispara salvamento", async () => {
    const props = dados("scheduled", ["queued"]);
    render(<MarketingPostsView {...props} initialEditingPost={props.posts[0]!} />);
    const editor = within(screen.getByRole("region", { name: "Compositor editorial multicanal" }));
    fireEvent.change(editor.getByLabelText("Título de identificação"), { target: { value: "Alteração local" } });
    for (const comando of ["Salvar rascunho", "Enviar para aprovação", "Aprovar revisão atual"]) {
      const botao = editor.getByTitle(comando) as HTMLButtonElement;
      expect(botao.disabled).toBe(true);
      fireEvent.click(botao);
    }
    expect(editor.queryByTitle("Publicar agora")).toBeNull();
    expect(editor.getByText(/A versão agendada continua na fila/)).toBeTruthy();
    fireEvent.click(editor.getByRole("button", { name: "Cancelar agendamento" }));
    const dialogo = within(await screen.findByRole("dialog"));
    expect(dialogo.getByText("Primeira foto")).toBeTruthy();
    fireEvent.click(dialogo.getByText("Manter agendamento"));
    expect(m.mover).not.toHaveBeenCalled();
    expect(m.salvar).not.toHaveBeenCalled();
    m.mover.mockResolvedValueOnce({ ok: true, data: { status: "cancelled" } });
    fireEvent.click(editor.getByRole("button", { name: "Cancelar agendamento" }));
    fireEvent.click(await screen.findByText("Confirmar cancelamento"));
    expect(await screen.findByText(/Agendamento cancelado e entregas pendentes/)).toBeTruthy();
    expect(m.mover).toHaveBeenCalledOnce();
    expect(m.mover).toHaveBeenCalledWith({
      postId: "foto", expectedRevision: 1, operation: "cancel", expectedScheduledFor: hora, expectedUpdatedAt: hora, confirmCancel: true,
    });
    expect(m.salvar).not.toHaveBeenCalled();
    expect(m.atualizar).toHaveBeenCalledOnce();
    expect(screen.getByDisplayValue("Alteração local")).toBeTruthy();
    // O aviso chega antes do fim da transição assíncrona. Só há um novo clique
    // possível quando o compositor sair do estado pendente e habilitar o botão.
    await waitFor(() => {
      expect((editor.getByTitle("Salvar rascunho") as HTMLButtonElement).disabled).toBe(false);
    });
    m.salvar.mockResolvedValueOnce({ ok: false, error: "Falha ao salvar as alterações." });
    fireEvent.click(editor.getByTitle("Salvar rascunho"));
    expect(m.salvar).toHaveBeenCalledOnce();
    expect(m.salvar).toHaveBeenCalledWith(expect.objectContaining({
      postId: "foto", expectedRevision: 1, payload: expect.objectContaining({ title: "Alteração local" }),
    }));
    expect(await screen.findByText("Falha ao salvar as alterações.")).toBeTruthy();
    expect(m.atualizar).toHaveBeenCalledOnce();
    expect(m.mover).toHaveBeenCalledOnce();
    expect(screen.getByDisplayValue("Alteração local")).toBeTruthy();
  });

  it("também exige confirmação na lista e não anuncia êxito sem recibo de cancelamento", async () => {
    render(<MarketingPostsView {...dados("scheduled", ["queued"])} />);
    fireEvent.click(screen.getByTitle("Cancelar agendamento"));
    expect(m.mover).not.toHaveBeenCalled();
    m.mover.mockResolvedValueOnce({ ok: true, data: { status: "scheduled" } });
    fireEvent.click(await screen.findByText("Confirmar cancelamento"));
    expect(await screen.findByText(/Não foi possível confirmar o cancelamento/)).toBeTruthy();
    expect(screen.queryByText(/Agendamento cancelado e entregas pendentes/)).toBeNull();
    expect(m.mover).toHaveBeenCalledOnce();
    expect(m.salvar).not.toHaveBeenCalled();
  });
});

describe("Vínculo da fila, contas e horário da postagem", () => {
  function formulario() {
    const props = dados("approved", []);
    const post = props.posts[0]!;
    post.approvedRevision = post.revision;
    post.crosspostPolicy = "explicit_only";
    post.scheduledLocalAt = "2099-04-15T14:15";
    post.mediaItems = [{ type: "image", asset_id: "foto-local" }];
    post.targets = [{ ...perfil, account_type: "business", content_type: "feed" }];
    props.authorizedDestinations = [{
      connectionId: perfil.connection_id, remoteDestinationId: perfil.destination_id, grantId: "acesso",
      organizationId: "empresa", network: perfil.platform, networkLabel: "Instagram", providerId: perfil.provider,
      accountType: "business", displayName: "Loja", grantEnabled: true, connectionEnabled: true,
      connectionState: "account_connected", remoteStatus: "ACTIVE", minRole: "manager", allowedUserIds: [],
    }] as unknown as Props["authorizedDestinations"];
    return { props, post };
  }

  function comHistorico() {
    const { props, post } = formulario();
    const destino = props.authorizedDestinations[0]!;
    post.status = "partial";
    post.brandId = "marca-a";
    destino.brandId = post.brandId;
    const segundaConta = { ...destino, remoteDestinationId: "outro-perfil", grantId: "outro", displayName: "Outra loja" };
    props.authorizedDestinations.push(segundaConta);
    post.deliveries = [destino, segundaConta].map((conta, i) => ({
      id: "comprovante-" + i, postId: post.id, revision: post.revision,
      platform: conta.network, provider: conta.providerId,
      connectionId: conta.connectionId, destinationId: conta.remoteDestinationId,
      status: i === 0 ? "published" : "failed", attempts: 1, scheduledAt: hora,
      remotePostId: null, remotePostUrl: null, lastError: null, publishedAt: null, reconciledAt: null,
    }));
    return { props, post, destino, segundaConta };
  }

  it("atribui cada resultado à conta certa mesmo sem a marca aberta no compositor", () => {
    const { props } = comHistorico();
    render(<MarketingPostsView {...props} />);
    const lista = within(screen.getByRole("article"));
    expect(within(lista.getByText("Destino 1 · Loja").parentElement!).getByText("Publicado")).toBeTruthy();
    expect(within(lista.getByText("Destino 2 · Outra loja").parentElement!).getByText("Falhou")).toBeTruthy();
  });

  it("distingue nomes iguais e mantém o número da conta em outra revisão", () => {
    const { props, post, destino, segundaConta } = comHistorico();
    segundaConta.displayName = destino.displayName;
    post.revision = 2;
    post.deliveries.push({ ...post.deliveries[0]!, id: "mais-recente", revision: post.revision });
    render(<MarketingPostsView {...props} />);
    const lista = within(screen.getByRole("article"));
    expect(lista.getAllByText("Destino 1 · Loja")).toHaveLength(2);
    expect(lista.getByText("Destino 2 · Loja")).toBeTruthy();
    expect(lista.queryByText(/Destino 3/)).toBeNull();
  });

  it.each(["outra empresa", "outro post consolidado", "outra marca", "outra rede", "outro provedor",
    "sem vínculo", "sem autorização pessoal", "sem conexão", "nome técnico"])(
    "conserva o estado sem resolver o nome da conta para %s", (caso) => {
      const { props, post, destino } = comHistorico();
      destino.displayName = "Conta confidencial";
      if (caso === "outra empresa") destino.organizationId = "outra";
      if (caso === "outro post consolidado") post.organizationId = "outra";
      if (caso === "outra marca") destino.brandId = "marca-b";
      if (caso === "outra rede") post.deliveries[0]!.platform = "outra-rede";
      if (caso === "outro provedor") post.deliveries[0]!.provider = "outro-provedor";
      if (caso === "sem vínculo") destino.grantEnabled = false;
      if (caso === "sem autorização pessoal") destino.allowedUserIds = ["outro-gestor"];
      if (caso === "sem conexão") destino.connectionEnabled = false;
      if (caso === "nome técnico") destino.displayName = destino.remoteDestinationId;
      render(<MarketingPostsView {...props} />);
      const lista = within(screen.getByRole("article"));
      expect(within(lista.getByText("Destino 1").parentElement!).getByText("Publicado")).toBeTruthy();
      expect(lista.queryByText(/Conta confidencial|Destino 1 ·/)).toBeNull();
    },
  );

  it("traduz o aviso geral e a explicação de cada entrega para espanhol", () => {
    const { props, post } = comHistorico();
    m.espanhol = true;
    post.lastError = "Confira o resultado na rede antes de tentar publicar novamente.";
    post.deliveries[1]!.lastError = "Confira a conexão da conta selecionada.";
    render(<MarketingPostsView {...props} />);
    const lista = within(screen.getByRole("article"));
    expect(lista.getByText("Comprueba el resultado en la red social antes de volver a publicar.")).toBeTruthy();
    expect(lista.getByText("Comprueba la conexión de la cuenta seleccionada.")).toBeTruthy();
    expect(lista.queryByText(/^Confira/)).toBeNull();
  });

  it("mantém a marca inicial no seletor e identifica os formatos aceitos na conta", () => {
    const { props } = formulario();
    props.ctx.brands = [
      { organization_id: "empresa", id: "marca", name: "Loja local" },
      { organization_id: "outra", id: "externa", name: "Fora da empresa" },
    ] as unknown as Props["ctx"]["brands"];
    props.authorizedDestinations[0]!.brandId = "marca";
    render(<MarketingPostsView {...props} posts={[]} totalCount={0} initialBrandId="marca" openNewComposer />);
    expect((screen.getByLabelText("Marca / Unidade") as HTMLSelectElement).value).toBe("marca");
    expect(screen.queryByText("Fora da empresa")).toBeNull();
    expect(screen.getByText("Imagem única · Carrossel · Story · Vídeos")).toBeTruthy();
    const conta = screen.getByRole("checkbox", { name: /Loja/ }) as HTMLInputElement;
    expect(conta.disabled).toBe(false);
    fireEvent.click(conta);
    expect(conta.checked).toBe(true);
    expect(screen.queryByText("Criar primeira postagem")).toBeNull();
  });

  it("respeita o estado da consulta do Drive sem mostrar lista vazia após erro", () => {
    render(<MarketingPostsView {...dados("draft", [])} openNewComposer driveMode driveUnavailable libraryUnavailable />);
    fireEvent.click(screen.getByRole("button", { name: "Fotos da biblioteca e vídeos do Drive" }));
    expect(screen.getByText("Falha ao consultar a biblioteca do Drive.")).toBeTruthy();
    expect(screen.queryByText("Nenhum vídeo aprovado foi encontrado.")).toBeNull();
    expect(screen.getByText("Não foi possível consultar a biblioteca de mídias.")).toBeTruthy();
    expect(screen.queryByText("Nenhuma mídia disponível para esta empresa e marca.")).toBeNull();
  });

  it("distingue a primeira postagem de uma busca sem resultado", () => {
    const props = dados("draft", []);
    const { unmount } = render(<MarketingPostsView {...props} posts={[]} totalCount={0} />);
    expect(screen.getByText("Criar primeira postagem")).toBeTruthy();
    unmount();
    render(<MarketingPostsView {...props} posts={[]} totalCount={0} initialSearch="inexistente" />);
    expect(screen.queryByText("Criar primeira postagem")).toBeNull();
    expect(screen.getByText("Altere os filtros ou confira os rascunhos.")).toBeTruthy();
  });

  it("mostra a restrição da segunda conta mesmo quando a prévia está na primeira", () => {
    const { props, post } = formulario();
    props.authorizedDestinations.push({ ...props.authorizedDestinations[0]!,
      remoteDestinationId: "segundo", grantId: "segundo", displayName: "Outra loja" });
    post.targets.push({ ...post.targets[0]!, destination_id: "segundo", content_type: "story" });
    post.targetOverrides = { "conexao:segundo": { custom_content: "Legenda na Story" } };
    render(<MarketingPostsView {...props} posts={[]} initialEditingPost={post} />);
    expect(screen.getByText(/Use uma única foto no Story/)).toBeTruthy();
    fireEvent.click(screen.getByTitle("Agendar no fuso selecionado"));
    expect(m.salvar).not.toHaveBeenCalled();
    expect(m.mover).not.toHaveBeenCalled();
  });

  it.each(["", "2001-04-15T14:15"])("recusa horário %s antes de gravar até com dispensa de revisão", (valor) => {
    const { props, post } = formulario();
    post.approvalRequired = false;
    render(<MarketingPostsView {...props} posts={[]} initialEditingPost={post} />);
    const campo = screen.getByLabelText("Data e horário local do agendamento");
    fireEvent.change(campo, { target: { value: valor } });
    fireEvent.click(screen.getByTitle("Agendar no fuso selecionado"));
    expect(screen.getByText(valor ? "Escolha um horário no futuro." : "Informe o novo horário.")).toBeTruthy();
    expect(document.activeElement).toBe(campo);
    expect(m.salvar).not.toHaveBeenCalled();
    expect(m.mover).not.toHaveBeenCalled();
  });

  it.each([true, false])("reagenda sem cancelar, salvar nem aprovar de novo (revisão obrigatória %s)", async (obrigatoria) => {
    const { props, post } = formulario();
    post.status = "scheduled";
    post.approvalRequired = obrigatoria;
    post.scheduledAt = "2099-04-15T17:15:00Z";
    render(<MarketingPostsView {...props} posts={[]} initialEditingPost={post} />);
    const campo = screen.getByLabelText("Data e horário local do agendamento");
    expect(screen.queryByTitle("Publicar agora")).toBeNull();
    const alterar = () => fireEvent.click(screen.getByTitle("Reagendar item editorial"));
    fireEvent.change(campo, { target: { value: "" } });
    alterar();
    expect(m.mover).not.toHaveBeenCalled();
    fireEvent.change(campo, { target: { value: "2099-04-16T10:30" } });
    m.mover.mockResolvedValueOnce({ ok: true, data: { status: "scheduled", scheduledFor: "2099-04-16T13:30:00.000Z", updatedAt: "2027-06-30T10:20:30.123456Z" } });
    alterar();
    expect(await screen.findByText(/Publicação agendada com sucesso para 2099-04-16T10:30/)).toBeTruthy();
    expect(m.mover).toHaveBeenCalledExactlyOnceWith({
      postId: post.id, operation: "reschedule", expectedRevision: post.revision,
      expectedScheduledFor: post.scheduledAt, expectedUpdatedAt: post.updatedAt, localDateTime: "2099-04-16T10:30", timeZone: "America/Sao_Paulo",
    });
    fireEvent.change(campo, { target: { value: "2099-04-17T11:00" } });
    m.mover.mockResolvedValueOnce({ ok: true, data: { status: "scheduled", scheduledFor: post.scheduledAt } });
    alterar();
    expect(await screen.findByText(/Não foi possível confirmar o horário/)).toBeTruthy();
    expect(m.mover).toHaveBeenLastCalledWith(expect.objectContaining({
      expectedScheduledFor: "2099-04-16T13:30:00.000Z", expectedUpdatedAt: "2027-06-30T10:20:30.123456Z", operation: "reschedule",
    }));
    expect(m.salvar).not.toHaveBeenCalled();
  });

  it.each(["edição", "sem aprovação", "outra empresa", "sem versão"])("impede reagendar com %s", (caso) => {
    const { props, post } = formulario();
    post.status = "scheduled";
    if (caso === "sem aprovação") post.approvedRevision = null;
    if (caso === "sem versão") post.updatedAt = "";
    if (caso === "outra empresa") post.organizationId = "outra";
    render(<MarketingPostsView {...props} posts={[]} initialEditingPost={post} />);
    if (caso === "edição") fireEvent.change(screen.getByLabelText("Título de identificação"), {
      target: { value: "Alterado" },
    });
    const botao = screen.getByTitle("Reagendar item editorial") as HTMLButtonElement;
    expect(botao.disabled).toBe(true);
    fireEvent.click(botao);
    expect(m.mover).not.toHaveBeenCalled();
    expect(m.salvar).not.toHaveBeenCalled();
  });

  it("mantém a revisão aprovada ao solicitar um novo horário válido", async () => {
    const { props, post } = formulario();
    render(<MarketingPostsView {...props} posts={[]} initialEditingPost={post} />);
    fireEvent.change(screen.getByLabelText("Data e horário local do agendamento"),
      { target: { value: "2099-04-16T10:30" } });
    m.mover.mockResolvedValueOnce({ ok: true, data: { status: "scheduled", scheduledFor: "2099-04-16T13:30:00.000Z", updatedAt: "2027-06-30T10:20:30.123456Z" } });
    fireEvent.click(screen.getByTitle("Agendar no fuso selecionado"));
    expect(await screen.findByText(/Publicação agendada com sucesso para 2099-04-16T10:30/)).toBeTruthy();
    expect(m.salvar).not.toHaveBeenCalled();
    expect(m.mover).toHaveBeenCalledTimes(1);
    expect(m.mover).toHaveBeenCalledWith({
      postId: post.id, operation: "schedule", expectedRevision: post.revision,
      localDateTime: "2099-04-16T10:30", timeZone: "America/Sao_Paulo",
    });
  });
});

describe("Cancelar e salvar uma revisão da postagem", () => {
  function abrirEdicao() {
    const props = dados("scheduled", ["queued", "queued"]);
    const post = props.posts[0]!;
    post.approvedRevision = 1;
    post.crosspostPolicy = "explicit_only";
    post.mediaItems = [
      { type: "image", asset_id: "11111111-1111-4111-8111-111111111111", alt_text: "Um" },
      { type: "image", asset_id: "22222222-2222-4222-8222-222222222222", alt_text: "Dois" },
    ];
    post.scheduledLocalAt = "2099-01-01T00:00";
    props.ctx.activeOrg.displayName = "Empresa de ensaio";
    render(<MarketingPostsView {...props} posts={[]} initialEditingPost={post} />);
    const titulo = screen.getByLabelText("Título de identificação");
    fireEvent.change(titulo, { target: { value: "Alteração local" } });
    const pedir = () => fireEvent.click(screen.getByRole("button", { name: "Cancelar e salvar como rascunho" }));
    return { pedir, titulo };
  }

  it("explica o efeito nas contas, permite desistir e envia uma única edição confirmada", async () => {
    const { pedir } = abrirEdicao();
    pedir();
    const dialogo = within(await screen.findByRole("dialog"));
    expect(dialogo.getByText(/Esta versão sairá da fila em todas as contas/)).toBeTruthy();
    expect(dialogo.getByText(/sem horário nem aprovação/)).toBeTruthy();
    expect(dialogo.getByText(/Empresa de ensaio/)).toBeTruthy();
    expect(dialogo.getByText("Primeira foto")).toBeTruthy();
    expect(dialogo.getByText(/Alteração local · v2/)).toBeTruthy();
    fireEvent.click(dialogo.getByText("Manter agendamento"));
    expect(m.salvar).not.toHaveBeenCalled();
    expect(m.mover).not.toHaveBeenCalled();

    m.salvar.mockResolvedValueOnce({ ok: true, data: { postId: "foto", revision: 2, status: "draft" } });
    pedir();
    fireEvent.click(await screen.findByText("Confirmar e salvar rascunho"));
    expect(await screen.findByText(/Alterações salvas como novo rascunho, sem publicação/)).toBeTruthy();
    expect(m.salvar).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      organizationId: "empresa", postId: "foto", expectedRevision: 1,
      cancelarESalvar: {
        confirmCancel: true, expectedScheduledFor: hora, expectedUpdatedAt: hora,
        preservar: ["due_at", "tags", "media_items", "targets", "target_overrides"],
      },
      payload: expect.objectContaining({ title: "Alteração local", scheduled_local_at: null }),
    }));
    expect(m.mover).not.toHaveBeenCalled();
    expect(m.atualizar).toHaveBeenCalledOnce();
    await waitFor(() => expect((screen.getByLabelText("Data e horário local do agendamento") as HTMLInputElement).value).toBe(""));
  });

  it("impede confirmação com título vazio e conserva a edição quando o servidor recusa a reserva", async () => {
    const { titulo, pedir } = abrirEdicao();
    fireEvent.change(titulo, { target: { value: " " } });
    pedir();
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.getByText("Informe um título.")).toBeTruthy();
    expect(m.salvar).not.toHaveBeenCalled();
    fireEvent.change(titulo, { target: { value: "Em revisão" } });
    m.salvar.mockResolvedValueOnce({ ok: false, error: "Versão alterada durante a edição" });
    pedir();
    fireEvent.click(await screen.findByText("Confirmar e salvar rascunho"));
    expect(await screen.findByText("Versão alterada durante a edição")).toBeTruthy();
    expect(m.salvar).toHaveBeenCalledOnce();
    expect(m.atualizar).not.toHaveBeenCalled();
    expect(m.mover).not.toHaveBeenCalled();
    expect(screen.getByDisplayValue("Em revisão")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Cancelar agendamento" })).toBeTruthy();
  });

  it("não anuncia sucesso nem tenta cancelar separadamente quando não recebe resposta", async () => {
    const { pedir } = abrirEdicao();
    m.salvar.mockRejectedValueOnce(new Error("Interrupção simulada"));
    pedir();
    fireEvent.click(await screen.findByText("Confirmar e salvar rascunho"));
    expect(await screen.findByText(/Gravação não confirmada/)).toBeTruthy();
    expect(m.salvar).toHaveBeenCalledOnce();
    expect(m.atualizar).not.toHaveBeenCalled();
    expect(m.mover).not.toHaveBeenCalled();
    expect(screen.getByDisplayValue("Alteração local")).toBeTruthy();
  });

  it("identifica na trilha a revisão da entrega antiga sem confundir o estado atual", () => {
    const props = dados("draft", ["cancelled"]);
    props.posts[0]!.revision = 2;
    render(<MarketingPostsView {...props} />);
    const lista = within(screen.getByRole("article"));
    expect(lista.getByText("Versão anterior · v1")).toBeTruthy();
    expect(lista.getByText("Cancelado")).toBeTruthy();
    expect(lista.getByText("Rascunho")).toBeTruthy();
    expect(lista.queryByRole("button", { name: /Repetir/ })).toBeNull();
  });

  it("usa o instante confirmado, ignora o horário local obsoleto e preserva o instante ao mudar o fuso", () => {
    abrirEdicao();
    const data = screen.getByLabelText("Data e horário local do agendamento") as HTMLInputElement;
    const fuso = screen.getByLabelText("Fuso horário IANA explícito");
    expect(data.value).toBe("2027-04-15T14:15");
    fireEvent.change(fuso, { target: { value: "UTC" } });
    expect(data.value).toBe("2027-04-15T17:15");
    fireEvent.change(fuso, { target: { value: "America/Sao_Paulo" } });
    expect(data.value).toBe("2027-04-15T14:15");
    expect(m.salvar).not.toHaveBeenCalled();
    expect(m.mover).not.toHaveBeenCalled();
  });
});
