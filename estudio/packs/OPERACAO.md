# Reutilizar no Hermes do Estúdio

Instalação verificada em 07/11/2026: `/opt/hermes-estudio/reusable`.
O conteúdo genérico corresponde a `estudio/packs` e aos três programas
`estudio/scripts/hermes_prepared_*.py`. Para reinstalar, copie os programas para
`reusable/scripts` e esta pasta para `reusable/packs`, preservando a estrutura.
Não sobrescreva perfis privados nem recibos ao atualizar os programas.

Os perfis de marca ficam em `reusable/brands/<organization-id>.json`;
os trabalhos e versões em `reusable/jobs/<job-id>/`. Restrinja o diretório ao
usuário do serviço. O perfil e o JSON de trabalho devem ter o mesmo ID de
organização passado ao bridge. Não copie credenciais do Hermes para o pacote.

O exemplo real está em `jobs/POST-0025-reference-v1/job.json`. É uma referência
do trabalho já autorizado, não uma seleção automática de vídeos para trabalhos
futuros. Para outro vídeo, crie outro job, selecione mídias novas e inspecione
dimensões, duração, enquadramento e áudio antes de preparar.

Campos do trabalho: `schemaVersion: 1`, `recipeId: caixinha-resposta-24s-v1`,
`organizationId`, `jobId`, `maxCredits: 0`, quatro `sources` com `uri`, `width`,
`height`, `duration`, `trimIn` e `muted`; quatro `cards`; opcionalmente `frames`
(quatro inteiros positivos somando 720), `pillar`, `music` e `speech`.

`music` exige URI, duração e `approved: true`; a autorização é por trabalho.
`speech` exige índice da fonte (0–3) e segmentos reais com texto, início e fim
em segundos da fonte original. Palavras temporizadas são opcionais. Não use
transcrição ou aprovação de um vídeo como autorização para outro.

O perfil de marca exige `organizationId`, `slogan`, duas URLs de fontes
(`nunito900`, `montserrat800`) e `logo` com URI, `picsartDriveUid`, `sha256`,
`width: 512`, `height: 512`. O PNG deve ter sido inspecionado visualmente.
O executor confere o SHA-256 do arquivo servido antes de chamar o Picsart.
Se a mídia deixar de estar acessível, atualize sua referência após revalidar
o arquivo; não substitua a marca nem reimporte automaticamente outro desenho.

Preparar sem chamada externa:

```sh
/usr/local/lib/hermes-agent/venv/bin/python /opt/hermes-estudio/reusable/scripts/hermes_prepared_library.py \
  --job /caminho/privado/job.json --brand /caminho/privado/brand.json \
  --organization-id ID_DA_ORGANIZACAO --output /caminho/privado/prepared-v1
```

Para renderizar via MCP, use os mesmos argumentos no programa
`hermes_prepared_execute.py`. Acrescente `--preview-at 21` para conferir o
fechamento antes do MP4. São comandos de operação do servidor; a fila atual
não os seleciona automaticamente. O programa utiliza o bridge autenticado
existente, não solicita nova autenticação e não inicia um agente OpenAI.

Cada versão tem `scene.json`, `manifest.json`, `hermes-command.txt` e recibos.
Não apague recibos para forçar nova tentativa. Se a submissão ficar incerta,
confira no Picsart se o job existe antes de decidir nova execução. Se corrigir
o material, use outro diretório de versão. O bloqueio de execução concorrente
impede dois operadores de exportarem simultaneamente a mesma versão.

Após o download, execute `hermes_prepared_media.py` para a validação técnica
de entrega descrita no README. A integração desse resultado com um card novo
do Estúdio e a publicação continuam sendo passos separados. A revisão visual
e a escuta completa são obrigatórias antes de aprovar qualquer trabalho.
