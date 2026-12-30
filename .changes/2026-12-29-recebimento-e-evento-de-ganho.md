---
impacto: exige_acao
secao: corrigido
titulo: Um pagamento confirmado não abre outra comanda ao reativar a opção do funil
---

O caixa identifica o aviso de ganho gerado pelo próprio recebimento. Se a configuração do funil mudar durante a conferência, a baixa permanece no caixa para revisão. Quando o negócio é reaberto e ganho novamente, a fila descarta o aviso anterior à data do novo fechamento. Um novo ganho manual segue a regra atual do funil.

## Requer atenção

Aplique a migração 9246 antes de atualizar o aplicativo e o serviço que processa a fila. Antes de reativar a abertura automática de comandas, confira as baixas antigas com processamento pendente. A migração não associa avisos antigos a pagamentos por aproximação.
