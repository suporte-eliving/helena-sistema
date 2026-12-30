import { describe, expect, it } from "vitest";
import { linkDaPublicacao } from "./link-da-publicacao";

describe("Endereço opcional da publicação", () => {
  it.each([
    "https://instagram.com/p/Exemplo_-1",
    "https://www.instagram.com/p/Exemplo_2/",
    "https://instagram.com/perfil.teste/reel/Z9_a/",
    "https://www.instagram.com/reels/Exemplo/",
    "https://www.instagram.com/stories/perfil_teste/12345/",
  ])("conserva a postagem do Instagram e elimina parâmetros em %s", (url) => {
    expect(linkDaPublicacao("instagram", url + "?origem=exemplo#fragmento")).toBe(url);
  });

  it.each([
    "https://facebook.com/loja/posts/12345",
    "https://www.facebook.com/123/posts/pfbidAbC8/",
    "https://m.facebook.com/perfil.teste/photos/6789/",
    "https://web.facebook.com/loja/photos/a.123/456",
    "https://www.facebook.com/123/videos/456/",
    "https://www.facebook.com/loja/videos/titulo/456/",
    "https://www.facebook.com/reel/123",
    "https://www.facebook.com/stories/123/AbC123/",
    "https://facebook.com/123_456",
  ])("mantém a identidade da postagem de Página em %s", (url) => {
    expect(linkDaPublicacao("facebook", url + "?ref=exemplo#rastreador")).toBe(url);
  });

  it.each([
    ["permalink.php?id=456&story_fbid=123&ref=outra", "permalink.php?story_fbid=123&id=456"],
    ["story.php?story_fbid=pfbidABc123&id=456#", "story.php?story_fbid=pfbidABc123&id=456"],
    ["photo.php?fbid=567&set=a.90&type=3", "photo.php?fbid=567"],
    ["photo/?ref=feed&fbid=567", "photo/?fbid=567"],
    ["watch/?v=789&t=30", "watch/?v=789"],
    ["video.php?v=789&ref=outra", "video.php?v=789"],
  ])("recria somente os identificadores necessários de %s", (entrada, esperado) => {
    const base = "https://www.facebook.com/";
    const resultado = linkDaPublicacao("facebook-page", base + entrada);
    expect(resultado).toBe(base + esperado);
    expect(linkDaPublicacao("facebook-pages", resultado)).toBe(resultado);
  });

  it.each([
    undefined, null, 123, {}, "", "instagram.com/p/exemplo", "http://www.instagram.com/p/exemplo",
    "https://instagram.com/", "https://instagram.com/p/", "https://instagram.com/stories/perfil/",
    "https://instagram.com/stories/perfil/sem-numero/", "https://www.instagram.com/p/codigo/extra",
    "https://instagram.com/accounts/login/", "https://www.facebook.com/loja/posts/123",
    "https://sub.instagram.com/p/exemplo", "https://instagram.com.invalido.test/p/exemplo",
    "https://exemplo.test@www.instagram.com/p/1", "https://instagram.com@exemplo.test/p/1",
    "https://www.instagram.com:8443/p/exemplo", "https://www.instagram.com./p/abc",
    "https://instagram.com/foo/../p/x", "https://instagram.com/%2e%2e/p/x",
    "https://instagram.com/p/x%2Fy", "https://insta\ngram.com/p/exemplo",
    "https://instagram.com\\p\\exemplo", "https:////instagram.com/p/exemplo",
  ])("omite um link inválido do Instagram sem lançar uma exceção %#", (valor) => {
    expect(linkDaPublicacao("instagram", valor)).toBeNull();
  });

  it.each([
    "https://www.instagram.com/p/abc", "https://facebook.com/loja", "https://facebook.com/loja/posts/",
    "https://www.facebook.com/l.php?u=https://exemplo.test/", "https://l.facebook.com/123/posts/456",
    "https://www.facebook.com.exemplo.test/loja/posts/123", "https://www.facebook.com/loja/posts/123/extra",
    "https://www.facebook.com/photo.php?ref=sem-id", "https://facebook.com/photo.php?fbid=123&fbid=789",
    "https://facebook.com/permalink.php?id=123", "https://facebook.com/story.php?story_fbid=123",
    "https://facebook.com/permalink.php?id=123&story_fbid=456&%69d=789",
    "https://facebook.com/watch/?v=outro", "https://facebook.com/video.php?v=123%26ref%3Dextra",
    "https://facebook.com:81/pagina/posts/123", "https://exemplo.test@facebook.com/pagina/posts/123",
  ])("recusa endereço alheio, incompleto ou ambíguo de Página %#", (valor) => {
    expect(linkDaPublicacao("facebook", valor)).toBeNull();
  });

  it("normaliza o domínio, a porta padrão e o alias da rede sem alterar links HTTPS de outros canais", () => {
    expect(linkDaPublicacao(" Instagram ", " HTTPS://INSTAGRAM.COM:443/p/AbC/ ")).toBe("https://instagram.com/p/AbC/");
    const fora = "https://www.linkedin.com/feed/update/urn:li:share:123?ref=amostra";
    expect(linkDaPublicacao("linkedin", fora)).toBe(fora);
  });
});
