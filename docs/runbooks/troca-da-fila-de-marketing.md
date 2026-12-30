# Troca da fila de publicação da Helena

O painel, os processadores e o agendador precisam usar a mesma revisão e a mesma opção de `MARKETING_PUBLICATION_FLOW`. Há uma escolha por instalação. Contas, destinos, aprovações e permissões permanecem separados por empresa.

| Opção | Fluxo automático |
|---|---|
| `off` ou configuração ausente | As duas filas centrais ficam pausadas. O histórico e as pendências continuam no banco. |
| `editorial` | Marketing usa a fila editorial para os formatos e destinos compatíveis. |
| `videos` | Aprovação de Vídeos usa a fila de vídeos do Drive e as rotinas sociais associadas. |

A pausa das filas centrais não controla outro serviço do Estúdio, agendadores externos ou publicações manuais nas redes.

## Antes de trocar a versão

1. Registre as imagens atuais, a fila ativa e os consumidores de cada instalação. Preserve os segredos no cofre. Só avance após aceite em homologação, restauração de backup comprovada e plano para recuperar as escritas feitas depois da cópia.
2. Interrompa a admissão de novas publicações no horário acordado. Pause os disparadores antigos e confirme a parada de cada consumidor independente. Aguarde as operações em curso. Não interrompa uma chamada já aceita pelo destino.
3. Faça a conciliação por empresa, conta de destino e revisão. Guarde apenas contagens no relatório compartilhado. O identificador remoto, a reserva e a hora de submissão são evidências de tentativa. Se houver dúvida, consulte o destino antes de liberar outra tentativa.
4. Compare itens vencidos, falhas com nova tentativa, trabalhos em processamento e peças representadas em ambas as filas. Trate o mesmo conteúdo em destinos diferentes conforme a aprovação de cada destino. Nunca limpe reservas nem volte registros para pendentes só para destravar a troca.

## Inventário de leitura

As consultas abaixo são para uma conexão administrativa autorizada com o esquema compatível. Execute em uma transação somente leitura. Se faltar tabela ou coluna, suspenda a troca e concilie o histórico das migrações. Resultados vazios não dispensam a confirmação de que os agendadores independentes pararam.

```sql
begin transaction read only;
set local statement_timeout = '15s';

select organization_id, platform, status, count(*) as total,
       count(*) filter (where scheduled_for <= now()) as horario_alcancado,
       count(*) filter (where next_attempt_at <= now()) as retentativas_vencidas,
       count(*) filter (where submitted_at is not null and confirmed_at is null) as sem_confirmacao,
       count(*) filter (where remote_id is not null) as com_id_remoto
from public.marketing_deliveries
group by organization_id, platform, status
order by organization_id, platform, status;

select organization_id, status, count(*) as total,
       count(*) filter (where scheduled_for <= now()) as horario_alcancado,
       count(*) filter (where next_retry_at <= now()) as retentativas_vencidas
from public.social_video_queue
group by organization_id, status
order by organization_id, status;

select organization_id, platform, status, count(*) as total,
       count(*) filter (where submitted_at is not null) as submetidos,
       count(*) filter (where external_post_id is not null) as com_id_remoto
from public.social_publish_jobs
group by organization_id, platform, status
order by organization_id, platform, status;

rollback;
```

## Links do Drive e retomada

A fila editorial resolve a mídia no momento da entrega. A página de aprovação também pede endereços temporários ao abrir. Mantenha os arquivos, as versões aprovadas e as permissões. Não recrie os agendamentos nem copie links temporários para o cadastro.

O formato novo usa um segmento de caminho para a autorização de entrega. Não converta os links antigos de consulta, não os registre em logs e não encaminhe os parâmetros. Para uma página antiga, reabra a aprovação para obter uma prévia nova. Se um provedor ainda estiver buscando a mídia por um link anterior, conserve o atendimento da versão anterior até confirmar a leitura ou o vencimento do último link emitido. A validade de entrega do Drive é de até 24 horas. Uma entrega de resultado incerto precisa de conciliação mesmo após o vencimento.

Depois da validação, libere apenas o conjunto de consumidores escolhido. Confira a primeira confirmação por destino e compare os totais. Se um envio ficar ambíguo, mantenha a fila pausada. Na reversão, volte as imagens com os disparadores suspensos e preserve o histórico recém-gravado. Valide a compatibilidade do esquema antes de reativar. Restaurar um backup antigo sem recuperar escritas posteriores pode duplicar envios ou perder alterações.
