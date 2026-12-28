import { z } from "zod";

// A projeção vale tanto para a coleta quanto para as duas formas de escrever o JSON.
// Somente dados estruturados: textos livres, pessoas da equipe, chaves de pagamento,
// identificadores, documentos, valores e referências de rastreio ficam de fora.
const datas = {
  created_at: z.string().datetime({ offset: true }),
  updated_at: z.string().datetime({ offset: true }),
};
const secoes = {
  erp_suppliers: z.object({
    is_active: z.boolean(),
    ...datas,
  }),
  erp_contracts: z.object({
    contract_type: z.enum(["fornecedor", "cliente", "parceria", "locacao", "licenca", "societario", "outro"]),
    start_date: z.string().date(),
    end_date: z.string().date().nullable(),
    auto_renew: z.boolean(),
    billing_cycle: z.enum(["unico", "mensal", "trimestral", "semestral", "anual"]),
    status: z.enum(["rascunho", "ativo", "suspenso", "encerrado"]),
    ...datas,
  }),
  erp_deliveries: z.object({
    status: z.enum(["pendente", "em_preparacao", "em_transito", "entregue", "atrasada", "cancelada"]),
    priority: z.enum(["baixa", "normal", "alta", "urgente"]),
    due_date: z.string().date().nullable(),
    delivered_at: z.string().datetime({ offset: true }).nullable(),
    ...datas,
  }),
};

export type SecaoErp = keyof typeof secoes;
export type ResumosErp = { [S in SecaoErp]?: z.infer<(typeof secoes)[S]>[] };

export function resumoErp(secao: string, valor: unknown) {
  if (!Object.hasOwn(secoes, secao) || !Array.isArray(valor)) return [];
  const esquema = secoes[secao as SecaoErp];
  return valor.flatMap((linha) => {
    const lida = esquema.safeParse(linha);
    return lida.success ? [lida.data] : [];
  });
}
