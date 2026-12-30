import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  abaImagem,
  estadoImagem,
  filtrarImagens,
  fotoValida,
  LinhaImagem,
  marcasDaFila,
  PreviaImagem,
  type ImagemEditorial,
} from "./_imagens";

const frente = { url: "https://fotos.invalid/frente.png", alt: "Fachada da loja" };
const verso = { url: "https://fotos.invalid/verso.png", alt: "Balcão de atendimento" };
const agendada: ImagemEditorial = {
  id: "d896fd0a-664c-4db4-9b28-1dc1f8fa2f11",
  title: "Inauguração | Café & Pão",
  status: "scheduled",
  scheduledFor: "2030-01-01T01:05:00.000Z",
  timeZone: "America/Sao_Paulo",
  brand: "Padaria São José",
  caption: "Venha conhecer o espaço",
  updatedAt: "2029-11-15T17:30:00.000Z",
  images: [frente],
  destinations: ["Instagram"],
};

function previa(alteracoes: Partial<ImagemEditorial> = {}, es = false) {
  return <PreviaImagem post={{ ...agendada, ...alteracoes }} empresa="Loja de teste" es={es} />;
}

afterEach(cleanup);

describe("Classificação das imagens de Marketing", () => {
  it.each([
    ["draft", "draft"],
    ["review", "pending_approval"],
    ["approved", "other"],
    ["scheduled", "scheduled_approved"],
    ["processing", "other"],
    ["published", "published"],
    ["changes_requested", "rejected"],
    ["failed", "failed"],
    ["partial", "failed"],
    ["cancelled", "cancelled"],
    ["unknown", "other"],
  ] as const)("classifica %s na aba %s mesmo quando há uma data preenchida", (status, aba) => {
    const post = { ...agendada, status };
    expect(estadoImagem(post)).toBe(status);
    expect(abaImagem(post)).toBe(aba);
  });

  it.each([
    { caso: "sem horário", scheduledFor: null, requiresReconciliation: false },
    { caso: "data inválida", scheduledFor: "hora-inexistente", requiresReconciliation: false },
    { caso: "entrega awaiting_reconciliation", scheduledFor: agendada.scheduledFor, requiresReconciliation: true },
  ])("mantém em conferência um agendamento com $caso", ({ scheduledFor, requiresReconciliation }) => {
    const post = { ...agendada, scheduledFor, requiresReconciliation };
    expect(estadoImagem(post)).toBe("unknown");
    expect(abaImagem(post)).toBe("other");
    const { container } = render(previa(post));
    expect(screen.getByText("Em conferência")).toBeTruthy();
    expect(screen.getByText("Confira a entrega antes de reenviar")).toBeTruthy();
    expect(container.querySelector("time")).toBeNull();
    expect(screen.queryByText("Agendado")).toBeNull();
    expect(screen.queryByRole("button")).toBeNull();
  });

  it("ordena por instante real e depois por atualização, sem alterar a lista de origem", () => {
    const cedo = { ...agendada, id: "cedo", scheduledFor: "2030-01-01T02:00:00+03:00" };
    const pendente = { ...agendada, id: "pendente", scheduledFor: "2029-10-01T00:00:00Z",
      requiresReconciliation: true, updatedAt: "2029-12-18T11:00:00Z" };
    const antigo = { ...agendada, id: "antigo", status: "draft", scheduledFor: null };
    const itens = [antigo, agendada, pendente, cedo];
    expect(filtrarImagens(itens, "")).toEqual([cedo, agendada, pendente, antigo]);
    expect(itens).toEqual([antigo, agendada, pendente, cedo]);
  });

  it("separa IDs de marcas homônimas, sem marca e registros antigos sem o novo campo", () => {
    const primeira = { ...agendada, brandId: "2f69a9fb-1131-4402-a5a2-735712f2c7a4" };
    const segunda = { ...primeira, id: "segunda", brandId: "685b4119-eb44-4f2c-b901-41845cd845cf" };
    const livre = { ...agendada, id: "livre", brand: null, brandId: null };
    const itens = [primeira, segunda, livre, agendada];
    expect(marcasDaFila(itens)).toEqual({
      opcoes: [[primeira.brandId, primeira.brand], [segunda.brandId, segunda.brand]], semMarca: true,
    });
    expect(filtrarImagens(itens, "sao jose", primeira.brandId)).toEqual([primeira]);
    expect(filtrarImagens(itens, "", segunda.brandId)).toEqual([segunda]);
    expect(filtrarImagens(itens, "", "none")).toEqual([livre]);
    expect(filtrarImagens(itens, "")).toHaveLength(4);
  });

  it("busca sem acentos no título, legenda, marca, destinos e segunda foto", () => {
    const post = { ...agendada, images: [frente, verso] };
    for (const termo of ["  INAUGURACAO ", "espaco", "sao jose", "instagram", "balcao"]) {
      expect(filtrarImagens([post], termo)).toEqual([post]);
    }
    expect(filtrarImagens([post], "sem correspondência")).toEqual([]);
  });
});

describe("Prévia de imagens na fila", () => {
  it("abre a postagem cancelada por identidade sem horário e conserva a busca para ID antigo", () => {
    const orgId = "685b4119-eb44-4f2c-b901-41845cd845cf";
    const post = { ...agendada, status: "cancelled" };
    const { container, rerender } = render(
      <PreviaImagem post={post} empresa="Loja" orgId={orgId} es={false} />,
    );
    const href = () => screen.getByRole("link", { name: "Ver postagem" }).getAttribute("href");
    expect(href()).toBe("/app/marketing/postagens?post=" + post.id + "&organization_id=" + orgId);
    expect(container.querySelector("time")).toBeNull();
    expect(screen.getByText("Cancelado")).toBeTruthy();
    rerender(<PreviaImagem post={{ ...post, id: "antigo" }} empresa="Loja" orgId={orgId} es={false} />);
    expect(href()).toBe("/app/marketing/postagens?q=" + encodeURIComponent(post.title));
  });

  it.each([
    ["draft", "postagens?editar="],
    ["changes_requested", "postagens?editar="],
    ["review", "aprovacoes?post="],
  ])("preserva a empresa da fila no link de %s", (status, destino) => {
    const orgId = "685b4119-eb44-4f2c-b901-41845cd845cf";
    render(<PreviaImagem post={{ ...agendada, status }} empresa="Loja" orgId={orgId} es={false} />);
    expect(screen.getByRole("link").getAttribute("href"))
      .toBe("/app/marketing/" + destino + agendada.id + "&organization_id=" + orgId);
  });

  it("exibe a virada do ano no fuso da grade e mantém o mesmo instante UTC", () => {
    const { container, rerender } = render(previa());
    const hora = () => container.querySelector("time");
    expect(hora()?.getAttribute("datetime")).toBe(agendada.scheduledFor);
    expect(hora()?.textContent).toMatch(/31.*2029.*22:05/);
    rerender(previa({ timeZone: "UTC" }));
    expect(hora()?.getAttribute("datetime")).toBe(agendada.scheduledFor);
    const textoUTC = hora()?.textContent;
    expect(textoUTC).toMatch(/01.*2030.*01:05/);
    rerender(previa({ timeZone: "Fuso/Inexistente" }));
    expect(hora()?.textContent).toBe(textoUTC);
  });

  it("abre a imagem pelo item de fila e mostra o horário local na miniatura", () => {
    const selecionar = vi.fn();
    const { container } = render(
      <LinhaImagem post={agendada} es={false} ativa={false} selecionar={selecionar} />,
    );
    fireEvent.click(screen.getByRole("button", { name: /Inauguração/, pressed: false }));
    expect(selecionar).toHaveBeenCalledTimes(1);
    expect(container.querySelector("time")?.textContent).toContain("22:05");
    expect(screen.getByText("Agendado")).toBeTruthy();
  });

  it.each([
    ["draft", "Editar postagem", "/app/marketing/postagens?editar="],
    ["changes_requested", "Editar postagem", "/app/marketing/postagens?editar="],
    ["review", "Revisar postagem", "/app/marketing/aprovacoes?post="],
  ] as const)("abre o registro %s correto sem comandos de aprovação de vídeo", (status, nome, rota) => {
    const { container } = render(previa({ status, destinations: [] }));
    expect(screen.getByRole("link", { name: nome }).getAttribute("href")).toBe(rota + agendada.id);
    expect(screen.getByText("Sem horário confirmado")).toBeTruthy();
    expect(screen.getByText("Sem destino")).toBeTruthy();
    expect(container.querySelector("time,video,iframe")).toBeNull();
    expect(screen.queryByRole("button")).toBeNull();
  });

  it("não apresenta a aprovação isolada como um agendamento, inclusive em espanhol", () => {
    const { container } = render(previa({ status: "approved" }, true));
    expect(screen.getByText("Aprobado")).toBeTruthy();
    expect(screen.getByText("Sin horario confirmado")).toBeTruthy();
    expect(container.querySelector("time")).toBeNull();
    const link = screen.getByRole("link", { name: "Ver publicación" });
    expect(link.getAttribute("href")).toBe("/app/marketing/postagens?q=" + encodeURIComponent(agendada.title));
    expect(screen.queryByRole("button")).toBeNull();
  });

  it("avisa quando a legenda varia por destino sem apresentar a legenda geral como definitiva", () => {
    render(previa({ variesByDestination: true, destinations: ["Instagram", "Facebook"] }));
    expect(screen.getByText("A legenda varia por destino.")).toBeTruthy();
    expect(screen.queryByText(agendada.caption)).toBeNull();
    expect(screen.getByText("Instagram · Facebook")).toBeTruthy();
    expect(screen.getByRole("img", { name: frente.alt })).toBeTruthy();
  });

  it("permite percorrer duas fotos e mantém a outra disponível se uma prévia falhar", () => {
    const { rerender } = render(previa({ images: [frente, verso] }));
    expect(screen.getByRole("img", { name: frente.alt }).getAttribute("src")).toBe(frente.url);
    fireEvent.click(screen.getByRole("button", { name: "Imagem 2", pressed: false }));
    expect(screen.getByRole("button", { name: "Imagem 2", pressed: true })).toBeTruthy();
    const imagem = screen.getByRole("img", { name: verso.alt });
    expect(imagem.getAttribute("src")).toBe(verso.url);
    expect(imagem.getAttribute("referrerpolicy")).toBe("no-referrer");
    fireEvent.error(imagem);
    expect(screen.getByText("Prévia indisponível")).toBeTruthy();
    expect(screen.getByText(agendada.caption)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Imagem 1" }));
    expect(screen.getByRole("img", { name: frente.alt })).toBeTruthy();
    expect(screen.queryByText("Prévia indisponível")).toBeNull();
    const renovada = "https://fotos.invalid/verso-renovado.png";
    rerender(previa({ images: [frente, { ...verso, url: renovada }] }));
    fireEvent.click(screen.getByRole("button", { name: "Imagem 2" }));
    expect(screen.getByRole("img", { name: verso.alt }).getAttribute("src")).toBe(renovada);
    expect(screen.getAllByRole("button")).toHaveLength(2);
    expect(screen.queryByRole("button", { name: /Aprovar|Agendar|Publicar|Reprovar/i })).toBeNull();
  });

  it.each([null, "http://fotos.invalid/sem-tls.png", "data:text/plain,imagem"])(
    "preserva legenda e link de revisão se não houver URL utilizável (%s)",
    (url) => {
      const { container } = render(previa({ status: "review", images: [{ alt: frente.alt, url }] }, true));
      expect(container.querySelector("img")).toBeNull();
      expect(screen.getByText("Vista previa no disponible")).toBeTruthy();
      expect(screen.getByText(agendada.caption)).toBeTruthy();
      expect(screen.getByRole("link", { name: "Revisar publicación" }).getAttribute("href"))
        .toBe("/app/marketing/aprovacoes?post=" + agendada.id);
    },
  );
});

describe("Imagens assinadas da instalação ativa", () => {
  const local = "http://127.0.0.1:54431";
  const arquivo = "/storage/v1/object/sign/midias/foto.png?token=teste";

  it("acompanha a porta configurada e só usa HTTP em homologação local", () => {
    expect(fotoValida(local + arquivo, "127.0.0.1", local)).toBe(true);
    expect(fotoValida(local + arquivo, "localhost", local + "/")).toBe(true);
    expect(fotoValida(local + arquivo, "helena.example", local)).toBe(false);
    expect(fotoValida(local + arquivo, "127.0.0.1", undefined)).toBe(false);
    expect(fotoValida(local + arquivo, "127.0.0.1", "http://127.0.0.1:54321")).toBe(false);
  });

  it("rejeita origens e caminhos indevidos mesmo na máquina de teste", () => {
    expect(fotoValida(local + "/api/privada", "127.0.0.1", local)).toBe(false);
    expect(fotoValida("http://externa.invalid" + arquivo, "localhost", "http://externa.invalid")).toBe(false);
    expect(fotoValida("http://nome@127.0.0.1:54431" + arquivo, "localhost", local)).toBe(false);
    expect(fotoValida("https://conta.example/foto.png", "helena.example", undefined)).toBe(true);
  });
});
