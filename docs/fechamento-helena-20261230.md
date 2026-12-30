# Helena ERP e CRM · versão para revisão de 30/12/2026

A branch `codex/helena-fechamento-20261230` reúne a base `2f38a5310`, o receptor da eLiving.Play, o piloto comercial do NewLauncher e os ajustes de interface. O envio desta branch ao GitHub preserva a versão da `main`. A publicação do serviço e a aplicação de migrações são etapas separadas.

## O que conferir

- [eLiving.Play](integracao-eliving-play.md) recebe nove tipos de evento no perfil de homologação `play-hml`. Deixar as variáveis `ELIVING_PLAY_*` de integração em branco na produção. O aluno continua usando o site dos cursos.
- [NewLauncher](integracao-newlauncher-comercial.md) valida pedidos, baixas financeiras e recibos apenas em ambiente local. A empresa dedicada ao piloto fica fora da rotina de vencimentos de TV, inclusive quando o funil padrão existe. Manter `NEWLAUNCHER_SALES_PILOT` vazio na produção.
- [Jornadas de interface](testing/user-journey-map.md) incluem a fila de imagens e vídeos, tarefas, planos, modelos de proposta e credenciais. Os exemplos visuais usam dados de teste.
- O teste financeiro cobre a classificação de um lançamento pago sem mexer no valor ou no estado. Também recusa plano inexistente, de outra empresa, inativo ou de direção incompatível. A regra de produção foi preservada.

## Verificações locais desta entrega

| Verificação | Resultado e alcance |
| --- | --- |
| Vitest | 1.022 testes aprovados em 47 arquivos selecionados. Contagem consolidada pela última execução de cada arquivo, sem repetir casos. |
| TypeScript e ESLint | 26 arquivos TS e TSX alterados em relação à base, sem erros nas verificações direcionadas. O exame amplo das dependências excedeu o limite local de memória de 2 GB. |
| NewLauncher | 14 verificações com o backend b52d57f, HTTP local, SQLite e PostgreSQL temporário com estrutura financeira reduzida. Incluem resposta perdida, duplicidade de crédito, estorno e divergência de baixa. |
| Banco | Conferência do arquivo de instalação e das migrações, incluindo numeração e datas únicas. O teste do piloto comercial aplicou sua migração duas vezes no banco descartável. |

## Antes de publicar

1. Fixar o commit de entrega e registrar a imagem de aplicação que está em uso. Confirmar o build completo e o typecheck do projeto em ambiente com memória suficiente. Executar as jornadas essenciais de ponta a ponta nessa mesma versão em homologação isolada.
2. Conferir o histórico real de migrações do destino. As duas adições desde `2f38a5310` são [9247](../supabase/migrations/20261230150000_9247_eliving_play.sql) e [9248](../supabase/migrations/20261230170000_9248_newlauncher_comercial.sql), nessa ordem. Uma instalação mais antiga pode ter outras pendências. Não executar o arquivo de instalação sobre uma base existente.
3. Verificar a restauração do backup e o retorno à imagem anterior antes da troca. Preservar o histórico de eventos e os recibos se for preciso reverter. Não remover tabelas para voltar à imagem anterior.
4. Conferir login, empresa ativa, isolamento entre empresas, funil, tarefas, propostas, caixa, fila de marketing e saúde da API. Manter os pilotos fechados e revisar pendências de publicação e mensagens antes de qualquer retomada de filas.

Esta revisão local não comprova uma implantação, a situação atual do banco de produção ou a execução integral das jornadas no navegador.
