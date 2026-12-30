---
impacto: exige_acao
secao: corrigido
titulo: A confirmação no caixa exige pagamento efetivo e recibo vinculado
---

A autorização de cartão no PagBank e o encerramento de um checkout ainda sem pagamento na Stripe não dão baixa. No Asaas, a confirmação anterior ao crédito não entra no caixa. Para novos registros da Stripe, o Helena usa a referência comum do PaymentIntent. O histórico permanece intacto.

No checkout genérico, se faltar a moeda, vale a da conta de recebimento. Stripe e Mercado Pago precisam informar a moeda. PagBank e Asaas usam reais. Consulte os exemplos no [guia de webhooks](../docs/integracao/webhooks-pagamento.md).

## Requer atenção

Se você usa checkout próprio, envie o estado explícito do pagamento e a moeda. No Asaas, habilite a notificação de recebimento. Antes de ativar a mudança na Stripe, confira os recibos antigos por sessão, fatura e cobrança quando houver vários avisos do mesmo pagamento.

Se faltar a referência, se os recibos divergirem ou se aparecer “Aguardando conferência no caixa” em Faturamento, abra Gateways de Pagamento e compare os lançamentos com o extrato do provedor. Não cobre nem registre outra entrada enquanto houver dúvida.
