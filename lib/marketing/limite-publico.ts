import { createHash } from "node:crypto";
import { checkRateLimit } from "@/lib/ai/dispatcher/rate-limit";
import { fail } from "@/lib/api/wrappers";
import { ipDoCliente } from "@/lib/http/ip-do-cliente";

/** Não inclua o endereço, o link ou os dados do cliente na chave de log do limitador. */
export async function limitarAcessoEditorial(
  req: Pick<Request, "headers">,
  uso: "leitura" | "decisao" | "midia" | "evento",
) {
  const origem = createHash("sha256").update(ipDoCliente(req.headers) ?? "sem-ip").digest("hex");
  const porMinuto = { leitura: 120, decisao: 15, midia: 600, evento: 600 };
  const limite = await checkRateLimit("marketing:" + uso + ":" + origem, porMinuto[uso], 60);
  if (!limite.allowed) {
    return fail("rate_limited", "Muitas solicitações. Aguarde um minuto antes de tentar novamente.", 429);
  }
  return null;
}
