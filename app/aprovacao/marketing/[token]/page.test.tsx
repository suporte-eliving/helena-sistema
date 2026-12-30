import { Suspense } from "react";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import Pagina from "./page";

vi.mock("@/hooks/i18n/useLocaleDeData", () => ({ useTagDeIdioma: () => "pt-BR" }));
vi.mock("@/hooks/i18n/useT", () => ({ useT: () => (texto: string) => texto }));
const pedir = vi.fn();
const ver = (title: string, decidida = false) => new Response(JSON.stringify({
  data: {
    brand: { accent: "#185844", accentFg: "white" },
    organizationDisplayName: title,
    reviewerLabel: "Pessoa de teste",
    alreadyDecided: decidida,
    decision: decidida ? "approved" : null,
    canDecide: !decidida, canApprove: !decidida,
    post: {
      title, content: "Foto da biblioteca", revision: 3, networkLabels: ["Instagram"],
      scheduledTimezone: "America/Sao_Paulo",
      mediaPreviews: [{ type: "image", url: "/exemplo.jpg", altText: "Foto inteira" }],
    },
  },
}));
const tela = (token: string) =>
  <Suspense fallback={<p>Abrindo</p>}><Pagina params={Promise.resolve({ token })} /></Suspense>;
async function abrir(token: string) {
  let revisao!: ReturnType<typeof render>;
  const elemento = tela(token);
  await act(async () => { revisao = render(elemento); });
  return async (novo: string) => {
    const proxima = tela(novo);
    await act(async () => { revisao.rerender(proxima); });
  };
}
const aprovar = () => screen.getByRole("button", { name: "Aprovar versão atual" });
const metodos = () => pedir.mock.calls.map(([, opts]) => opts.method);

beforeEach(() => { pedir.mockReset(); vi.stubGlobal("fetch", pedir); });
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

describe("Revisão externa de uma imagem", () => {
  it("isola anotações ao mudar de link e mostra a foto sem cortar", async () => {
    pedir.mockResolvedValueOnce(ver("Empresa Alfa")).mockResolvedValueOnce(ver("Empresa Beta"));
    const mudarPara = await abrir("teste-alfa");
    await screen.findByText("Empresa Alfa", { selector: "h1" });
    expect(screen.getByRole("img", { name: "Foto inteira" })).toHaveClass("object-contain");
    fireEvent.change(screen.getByRole("textbox"), { target: { value: "Ajuste da primeira empresa" } });
    await mudarPara("teste-beta");
    await screen.findByText("Empresa Beta", { selector: "h1" });
    expect(screen.getByRole("textbox")).toHaveValue("");
    expect(screen.queryByText("Empresa Alfa")).toBeNull();
    expect(metodos()).toEqual(["GET", "GET"]);
  });

  it("ignora a resposta de uma revisão antiga que chegou por último", async () => {
    let resolver!: (res: Response) => void;
    pedir.mockReturnValueOnce(new Promise((resolve) => { resolver = resolve; }))
      .mockResolvedValueOnce(ver("Segunda"));
    const mudarPara = await abrir("primeiro");
    await waitFor(() => expect(pedir).toHaveBeenCalledTimes(1));
    await mudarPara("segundo");
    await screen.findByRole("heading", { name: "Segunda" });
    expect(pedir.mock.calls[0]![1].signal.aborted).toBe(true);
    await act(async () => { resolver(ver("Primeira")); });
    expect(screen.queryByText("Primeira")).toBeNull();
    expect(screen.getByRole("heading", { name: "Segunda" })).toBeInTheDocument();
  });

  it.each([true, false])("reconsulta uma vez após perder o recibo, decisão gravada = %s", async (salva) => {
    pedir.mockResolvedValueOnce(ver("Postagem")).mockRejectedValueOnce(new Error("interrompido"))
      .mockResolvedValueOnce(ver("Postagem", salva));
    await abrir("teste");
    await screen.findByRole("heading", { name: "Postagem" });
    await act(async () => { fireEvent.click(aprovar()); });
    if (salva) {
      await screen.findByText("Versão aprovada");
      expect(screen.queryByRole("button", { name: "Aprovar versão atual" })).toBeNull();
    } else {
      await screen.findByText(/Não foi possível confirmar a decisão/);
      expect(aprovar()).toBeEnabled();
    }
    expect(metodos()).toEqual(["GET", "POST", "GET"]);
  });
});
