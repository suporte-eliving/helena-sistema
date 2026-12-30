import { z } from "zod";

// A primeira confirmação inclui o lançamento. A RPC anterior devolvia apenas
// sale_id e ja_finalizada ao repetir a chamada durante uma atualização.
const fechamento = z.object({
  sale_id: z.string().uuid(),
  ja_finalizada: z.boolean().optional(),
  stock_debited: z.number().int().nonnegative().optional(),
  number: z.number().int().positive().optional(),
  currency: z.string().length(3).optional(),
  total_cents: z.number().int().positive().optional(),
  entry_id: z.string().uuid().optional(),
  commissions_created: z.number().int().nonnegative().optional(),
});
const reversao = z.object({
  sale_id: z.string().uuid(),
  ja_estornada: z.boolean().optional(),
  stock_returned: z.literal(true).optional(),
  stock_units_returned: z.number().int().positive().optional(),
  estornada: z.boolean().optional(),
});

export function reciboDeFechamento(valor: unknown, venda: string) {
  const r = fechamento.safeParse(valor);
  if (!r.success || r.data.sale_id !== venda) return null;
  if (!r.data.ja_finalizada && (!r.data.entry_id || !r.data.total_cents || !r.data.number)) return null;
  return r.data;
}

export function reciboDeEstorno(valor: unknown, venda: string) {
  const r = reversao.safeParse(valor);
  if (!r.success || r.data.sale_id !== venda) return null;
  if (Boolean(r.data.ja_estornada) === Boolean(r.data.estornada)) return null;
  if (r.data.stock_returned && !r.data.ja_estornada && !r.data.stock_units_returned) return null;
  if (r.data.stock_units_returned && !r.data.stock_returned) return null;
  return r.data;
}

const recusas = {
  appointment_human_confirmation_required: "Confirme o atendimento na agenda com sua conta antes de finalizar a comanda.",
  appointment_not_started: "O horário do atendimento ainda não chegou. Confira a agenda antes de finalizar a comanda.",
  comanda_sem_valor: "A comanda precisa de um total maior que zero. Confira os itens e o desconto.",
  conta_inativa_ou_invalida: "Escolha uma forma de pagamento ligada a uma conta ativa desta organização.",
  moeda_da_conta_divergente: "Escolha uma conta na mesma moeda da comanda.",
} as const;

export function recusaNoFechamento(mensagem: string) {
  if (!Object.hasOwn(recusas, mensagem)) return null;
  const motivo = mensagem as keyof typeof recusas;
  return { motivo, texto: recusas[motivo] };
}
