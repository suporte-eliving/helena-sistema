/** Os consumidores montam /v1 por operação. Conexão e envio precisam da mesma raiz. */
export function raizDaApiZernio(): string {
  const valor = process.env.ZERNIO_API_BASE_URL?.trim();
  if (!valor) return "https://zernio.com/api";
  const erro = "Confira o endereço configurado para a API da Zernio.";
  // Uma configuração inválida nunca deve recorrer à conta pública do provedor.
  // A mensagem também evita repetir o endereço ou dados incorporados por engano.
  if (!/^https?:\/\/[^/?#\\\s]/i.test(valor) || /[?#\\\s]/.test(valor)) throw new Error(erro);
  let url: URL;
  try {
    url = new URL(valor);
  } catch {
    throw new Error(erro);
  }
  if (url.username || url.password || !url.hostname) throw new Error(erro);
  const caminho = url.pathname.replace(/\/+$/, "").replace(/\/v1$/, "").replace(/\/+$/, "");
  if (/\/v\d+$/i.test(caminho)) throw new Error(erro);
  return url.origin + caminho;
}
