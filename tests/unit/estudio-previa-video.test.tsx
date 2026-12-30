import { readFileSync } from "node:fs";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { ContentVideoPreview } from "../../estudio/apps/web/src/operations/content-video-preview";

const locale = vi.hoisted(() => ({ atual: "pt-BR" }));
vi.mock("../../estudio/apps/web/src/i18n/i18n-provider", () => ({
  useI18n: () => ({ locale: locale.atual }),
}));

const operacoes = "estudio/apps/web/src/operations/";
const original = (nome: string) => readFileSync(operacoes + nome, "utf8");

function cartao(nome: string, duracao?: (tempo: number) => void) {
  return (
    <div className="ops-content-video">
      <ContentVideoPreview name={nome} src={"/teste/" + nome} onDuration={duracao} />
    </div>
  );
}

beforeEach(() => {
  locale.atual = "pt-BR";
  vi.spyOn(HTMLMediaElement.prototype, "play").mockResolvedValue(undefined);
  vi.spyOn(HTMLMediaElement.prototype, "pause").mockImplementation(() => {});
  vi.spyOn(HTMLMediaElement.prototype, "load").mockImplementation(() => {});
});

afterEach(() => vi.restoreAllMocks());

describe("prévia com som no Estúdio", () => {
  it("usa o export quando houver e mantém o mesmo player nos dois tipos de cartão, sem autoplay no hover", () => {
    const pagina = original("content-page.tsx");
    expect(pagina).toContain("const preview = exportAsset ?? source;");
    expect(pagina.match(/<ContentVideoPreview\b/g)).toHaveLength(2);
    expect(pagina).toContain("src={assetUrl(preview.id)}");
    expect(pagina).toContain("src={assetUrl(asset.id)}");
    expect(pagina).toContain("onDuration={setDuration}");
    expect(pagina).not.toContain("currentTarget.play()");
    expect(pagina).not.toContain("#t=0.5");
    expect(pagina).toContain("<img src={assetUrl(preview.id)}");
    expect(pagina).toContain("<img src={assetUrl(asset.id)}");
    expect(original("workspace.css")).toMatch(/\.ops-content-play:focus-visible\s*\{[^}]*outline:/);
  });

  it("inicia por teclado, mantém áudio e controles e comunica a duração finita", async () => {
    const user = userEvent.setup();
    const duracao = vi.fn();
    render(cartao("primeiro.mp4", duracao));
    const video = document.querySelector("video")!;
    expect(video.muted).toBe(false);
    expect(video.autoplay).toBe(false);
    expect(video.controls).toBe(false);
    expect(video).toHaveAttribute("src", "/teste/primeiro.mp4");
    fireEvent.mouseEnter(video);
    expect(video.play).not.toHaveBeenCalled();
    Object.defineProperty(video, "duration", { configurable: true, value: Infinity });
    fireEvent.loadedMetadata(video);
    expect(duracao).not.toHaveBeenCalled();
    Object.defineProperty(video, "duration", { configurable: true, value: 6.5 });
    fireEvent.loadedMetadata(video);
    expect(duracao).toHaveBeenCalledWith(6.5);
    await user.tab();
    expect(screen.getByRole("button", { name: /primeiro.mp4/ })).toHaveFocus();
    await user.keyboard("{Enter}");
    expect(video.play).toHaveBeenCalledTimes(1);
    fireEvent.play(video);
    expect(video.controls).toBe(true);
    expect(video).toHaveFocus();
    expect(screen.queryByRole("button")).toBeNull();
  });

  it("pausa só outra prévia e não rouba o foco se quem operou já avançou", async () => {
    render(<>{cartao("primeiro.mp4")}{cartao("segundo.mp4")}<video aria-label="fora" /><input aria-label="Legenda" /></>);
    const [a, b] = document.querySelectorAll("video");
    const botao = screen.getByRole("button", { name: /segundo.mp4/ });
    botao.focus();
    fireEvent.click(botao);
    const campo = screen.getByLabelText("Legenda");
    campo.focus();
    fireEvent.play(b!);
    expect(vi.mocked(HTMLMediaElement.prototype.pause).mock.contexts).toEqual([a]);
    expect(campo).toHaveFocus();
  });

  it("permite repetir depois de falha inclusive se o erro vier após começar", async () => {
    render(cartao("erro.mp4"));
    const video = document.querySelector("video")!;
    vi.mocked(video.play).mockRejectedValueOnce(new Error("interrompido"));
    fireEvent.click(screen.getByRole("button"));
    expect(await screen.findByRole("status")).toHaveTextContent(/Não foi possível reproduzir/);
    fireEvent.click(screen.getByRole("button"));
    fireEvent.play(video);
    await waitFor(() => expect(screen.queryByRole("status")).toBeNull());
    fireEvent.error(video);
    expect(screen.getByRole("button", { name: /erro.mp4/ })).toBeEnabled();
    expect(video.controls).toBe(false);
  });

  it("segue o idioma alternativo do aplicativo Estúdio", () => {
    locale.atual = "en";
    render(cartao("cena.mp4"));
    expect(screen.getByRole("button", { name: /Play preview.*cena.mp4/ })).toBeInTheDocument();
  });
});
