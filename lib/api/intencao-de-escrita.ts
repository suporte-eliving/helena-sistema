import { createHmac, timingSafeEqual } from "node:crypto";
import type { SupabaseClient } from "@supabase/supabase-js";

import { hashDaColuna, hashDoCorpo, hashLido, TTL_MS } from "@/lib/api/idempotency";
import { fail, ok } from "@/lib/api/wrappers";
import { env } from "@/lib/env";
import { logger } from "@/lib/logger";

type Entrada = {
  req: Request;
  db: SupabaseClient;
  organizationId: string;
  actorId: string;
  endpoint: string;
  alvo?: string;
  corpo: unknown;
  requestId: string;
  status?: 200 | 201;
  /** A consulta usa a sessão atual, a organização e o alvo da ação autorizada. */
  reler: (id: string) => PromiseLike<{ data: { id: string } | null; error: unknown }>;
};

type Linha = {
  id: string;
  request_hash: unknown;
  status_code: number | null;
  response_body: unknown;
  expires_at: string | Date;
};

type Intencao =
  | { resposta: Response }
  | {
      reservar: () => Promise<Response | null>;
      confirmar: (id: string) => Promise<void>;
    };

const SEM_CHAVE: Intencao = {
  reservar: async () => null,
  confirmar: async () => undefined,
};

const UUID_V4 = /^[\da-f]{8}-[\da-f]{4}-4[\da-f]{3}-[89ab][\da-f]{3}-[\da-f]{12}$/i;
const COLUNAS = "id, request_hash, status_code, response_body, expires_at";

// O PostgREST entrega ISO e o driver pg entrega Date. Converter Date em
// texto antes de verificar a assinatura descartaria os milissegundos.
function validadeEmMs(valor: string | Date): number {
  return typeof valor === "string" ? Date.parse(valor) : valor.getTime();
}

/**
 * Reserva antes da primeira escrita. Para estas operações, perder a resposta
 * depois de gravar não torna uma nova tentativa segura. Por isso a reserva
 * incerta dura a janela inteira e nunca é liberada no catch.
 *
 * A RLS da tabela de chaves é por empresa. O recibo guarda só o identificador
 * e a assinatura do servidor. Qualquer replay exige validar a assinatura e
 * consultar de novo o recurso pelas permissões atuais, sem usar service role.
 */
export async function prepararIntencao(entrada: Entrada): Promise<Intencao> {
  const { req, db, organizationId, actorId, endpoint, alvo, corpo, requestId, status = 200 } = entrada;
  const chave = req.headers?.get("Idempotency-Key") ?? null;
  if (chave === null) return SEM_CHAVE;
  if (!UUID_V4.test(chave)) {
    return { resposta: fail("validation_failed", "Idempotency-Key deve ser um UUID v4.", 422, { requestId }) };
  }

  const escopo = hashDoCorpo([organizationId, actorId, endpoint, alvo ?? null, chave.toLowerCase()]);
  const hash = hashDoCorpo(corpo);
  const incerta = () => fail("idempotency_in_progress",
    "Não foi possível confirmar a operação. Confira o resultado antes de repetir.", 409, { requestId });
  const assinar = (linhaId: string, id: string, validade: number) =>
    createHmac("sha256", env.INTERNAL_SECRET)
      .update(JSON.stringify(["helena/escrita/v1", escopo, hash, linhaId, id, status, validade]))
      .digest("hex");

  const ler = async (): Promise<Linha | null> => {
    const { data, error } = await db.from("idempotency_keys").select(COLUNAS)
      .eq("organization_id", organizationId).eq("endpoint", endpoint).eq("key", escopo).maybeSingle();
    if (error) throw error;
    return data as Linha | null;
  };

  async function conferir(linha: Linha): Promise<Response> {
    if (hashLido(linha.request_hash) !== hash) {
      return fail("idempotency_conflict", "Esta chave de idempotência já foi usada com outro conteúdo.", 409, { requestId });
    }
    const recibo = linha.response_body as { id?: unknown; assinatura?: unknown } | null;
    if (linha.status_code !== status || !recibo || typeof recibo.id !== "string" ||
      typeof recibo.assinatura !== "string" || !/^[a-f0-9]{64}$/.test(recibo.assinatura)) return incerta();
    const assinatura = assinar(linha.id, recibo.id, validadeEmMs(linha.expires_at));
    if (!timingSafeEqual(Buffer.from(assinatura, "hex"), Buffer.from(recibo.assinatura, "hex"))) return incerta();
    const { data, error } = await entrada.reler(recibo.id);
    if (error || !data || data.id !== recibo.id) return incerta();
    return ok(data, { requestId, status });
  }

  let anterior: Linha | null;
  try {
    anterior = await ler();
    if (anterior && !(validadeEmMs(anterior.expires_at) <= Date.now())) {
      return { resposta: await conferir(anterior) };
    }
  } catch {
    return { resposta: incerta() };
  }

  let reserva: { id: string; expiracao: string } | undefined;
  return {
    async reservar() {
      if (reserva) return incerta();
      const expiracao = new Date(Date.now() + TTL_MS).toISOString();
      const valores = {
        request_hash: hashDaColuna(hash), status_code: null, response_body: null, expires_at: expiracao,
      };
      try {
        const tabela = db.from("idempotency_keys");
        const gravar = anterior
          ? tabela.update(valores).eq("organization_id", organizationId).eq("endpoint", endpoint)
              .eq("key", escopo).eq("id", anterior.id).eq("expires_at", anterior.expires_at)
          : tabela.insert({ ...valores, organization_id: organizationId, endpoint, key: escopo });
        const { data, error } = await gravar.select("id").maybeSingle();
        if (error?.code === "23505") {
          const outra = await ler();
          return outra && validadeEmMs(outra.expires_at) > Date.now() ? await conferir(outra) : incerta();
        }
        if (error || !data?.id) return incerta();
        reserva = { id: data.id, expiracao };
        return null;
      } catch {
        return incerta();
      }
    },
    async confirmar(id) {
      if (!reserva || !id) return;
      // O efeito já foi confirmado pela tabela de origem. Uma indisponibilidade
      // do recibo conserva a reserva, sem induzir o cliente a repetir a ação.
      try {
        const validade = Date.now() + TTL_MS;
        const assinatura = assinar(reserva.id, id, validade);
        const { data, error } = await db.from("idempotency_keys")
          .update({ status_code: status, response_body: { id, assinatura }, expires_at: new Date(validade).toISOString() })
          .eq("organization_id", organizationId).eq("endpoint", endpoint).eq("key", escopo)
          .eq("id", reserva.id).eq("expires_at", reserva.expiracao).eq("request_hash", hashDaColuna(hash))
          .is("status_code", null).select("id").maybeSingle();
        if (!error && data?.id === reserva.id) return;
      } catch {
        // §7.3. Não repetir o efeito se falhar somente a confirmação do recibo.
      }
      logger.warn("Não foi possível registrar o recibo de operação concluída.", { requestId, endpoint });
    },
  };
}
