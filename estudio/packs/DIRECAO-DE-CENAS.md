# Direção permanente de cenas para Hermes

A fonte compartilhada é `scene-direction.json`, versão `native-scenes-v1`.
Ela entra no briefing do Estúdio e também no adaptador remoto efetivamente usado
pelo Hermes. A imagem distribuída inclui a pasta `packs`. Isso não depende da
memória desta conversa ou de uma mudança na identidade do agente.

O índice `catalog.compact.json` disponibiliza os 89 modelos consultados. A matriz
seleciona candidatos por função; não obriga usar todos nem reenviar o catálogo.
Se a matriz não atender, consultar os demais itens pelo índice ou pela ferramenta
`picsart_scene_templates`, depois ler apenas os modelos pertinentes.

## Como decidir o que usar e quando

1. Inspecionar mídia e transcrição reais antes de escolher o visual.
2. Marcar mudanças de ideia, perguntas, demonstrações, benefícios, listas e convite.
3. Atribuir uma função principal e funções de apoio a cada intervalo.
4. Escolher candidatos que caibam no tempo, no formato e nos materiais disponíveis.
5. Instanciar pelo MCP, adaptar a marca e os tempos, preservando a animação nativa.
6. Renderizar entrada, repouso e saída; corrigir composição, texto e colisões.

Um trecho pode reunir fala + legenda + marca + demonstração + destaque do benefício.
Não há relação de um para um entre função, cena e template. Pode haver vários
templates na mesma composição, e um só pode resolver mais de uma função. O plano
registra `primaryRole`, `secondaryRoles` e as camadas correspondentes. Evitar
concorrência de focos é um critério de revisão, não uma proibição de combinar recursos.

As mudanças seguem a narrativa. Não existe um intervalo universal de dois segundos,
nem garantia de qualidade por quantidade de efeitos. Usar variação de plano,
aproximação de detalhes reais, tipografia, painéis, demonstração e transições com
função. Não manter sempre o mesmo painel trocando apenas a frase. Não inventar
tela, resultado, depoimento ou dado quando falta captura real do aplicativo.

## Tela cheia e revisão do enquadramento

O padrão solicitado é mídia ocupando o canvas 9:16 de ponta a ponta, com textos
e efeitos sobrepostos em áreas seguras. A referência de Sirlene pequena dentro
de um cartaz claro foi reprovada e não deve orientar novas montagens.
Não diminuir a filmagem para acomodar o template. Fechamento exclusivo de marca
e tela dividida explicitamente solicitada são exceções justificadas no plano.

Fontes com proporções diferentes exigem escolha consciente: reenquadrar sem
cortar a ação importante ou preservar a imagem com fundo ampliado/desfocado da
própria mídia. Não distorcer pessoas. Interfaces devem ter a função demonstrada
legível, com controles importantes preservados; evitar miniaturas do app inteiro.

Ver as prévias é obrigatório para aprovar visualmente. Gerar uma imagem ou
validar o schema não comprova inspeção dos pixels. Sem acesso visual, registrar
rascunho técnico e revisão pendente. Esta regra orienta o agente; não representa
um verificador automático de qualidade já implementado.

## Recibos e registros

`scene-plan.json`: intervalos, quadros, funções, frase/ação de origem, templates,
adaptações e alternativas rejeitadas. `models-used.json`: chamadas nativas,
respostas e camadas que permaneceram na cena final. Uma lista de IDs no prompt
não prova uso; o modelo deve ter sido instanciado e estar no arquivo renderizado.
Esses arquivos são instruções exigidas ao agente, não um bloqueio automático que
comprove qualidade estética ou impeça toda execução fora do padrão.

O pedido explícito da pessoa e as limitações reais prevalecem. Edição mínima ou
sem efeitos não deve ganhar animações apenas para cumprir uma contagem. O uso
criativo de modelos não autoriza geração paga, voz, música ou publicação adicionais.

## Referências consultadas em 07/11/2026

- [TikTok Creative Center / Top Ads](https://ads.tiktok.com/business/creativecenter/inspiration/topads/pc/en?period=30&region=BR): anúncio MOFT, ID `7687615257968852999`, observado no painel público. Foram examinados quadros de um vídeo de 26,61 segundos, em 0, 2, 4, 6, 8, 10, 12, 16 e 20 segundos. Alterna apresentadora, close do produto, demonstração e uso, além de texto e moldura. Não se inferiu viralidade, conversão ou ranking geral a partir dessas imagens.
- Demonstração promocional oficial Dreamina Seedance 2.0, exibida no mesmo portal: 17,05 segundos; amostras em 0, 5, 10 e 15 segundos mostram produto, cidade, reflexão transformada e encerramento. É demonstração de geração audiovisual; não comprova que o Picsart Scene Engine consiga reproduzir o resultado sem mídia apropriada.
- [Creative Codes do TikTok](https://ads.tiktok.com/business/en/blog/creative-best-practices-top-performing-ads?redirected=1): referência de estrutura e estímulos visuais. Não foi usada como prova de que efeitos numerosos garantem desempenho.
- [Um ano do Edits, Meta, abril de 2026](https://about.fb.com/news/2026/04/one-year-of-edits-built-for-and-with-creators/): referência sobre aprendizado por projetos e modelos reutilizáveis. Não equivale a uma análise dos vídeos mais populares do dia.

Aplicação na Sirlene: manter a fala inteira, combinar tipografia cinética nativa,
detalhe real do prato reenquadrado pelo template `crop`, lista nativa, confirmação
animada, legenda e a única logo oficial. Conservar a versão anterior e os recibos.
