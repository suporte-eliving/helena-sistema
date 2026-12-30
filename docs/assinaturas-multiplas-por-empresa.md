# Contas ChatGPT no CRM

Configuração em `/app/ai/credentials`, módulo opcional `login_codex`.

Cada empresa mantém um cofre cifrado em `ai_provider_credentials`. O envelope
existente continua representando a conta principal. O campo `contasSalvas` guarda as
outras inscrições. A identidade de uma inscrição é o par `subject`/`client_id`,
pois a mesma pessoa pode autorizar workspaces diferentes. Somente o resumo de
identidade vai para o componente cliente. O vínculo de versões publicadas de
agentes com a credencial continua intacto.

Adicionar uma conta só modifica o cofre depois da troca OAuth e da verificação
do ID token, nonce, audiência, emissor e escopos. A conta anterior fica salva.
Selecionar uma conta é manual, exige administrador, MFA quando aplicável e usa
a organização da sessão. Não há rotação entre contas ao atingir limites.
As gravações usam auditoria e controle otimista da versão da linha; a renovação
mantém a trava de banco e preserva as inscrições adicionais.

O formulário mantém o par link/verifier durante atualizações RSC. Após uma
tentativa consumida, o operador gera outro link. O callback loopback ainda é
copiado pelo usuário para o formulário. Não há listener automático neste fluxo.
O diagnóstico registra apenas status HTTP e códigos OAuth conhecidos, nunca
códigos de autorização, tokens ou corpo bruto do provedor.

Uma conta salva não comprova inferência disponível. A conta principal deste
cofre atende consumidores configurados com `openai-assinatura`; cadastrar aqui
não altera automaticamente agentes configurados com chave API nem autentica
o Hermes externo. Uma autorização real de outra conta e uma chamada de inferência
são validações externas separadas dos testes locais.

Destino no núcleo, dentro do módulo opcional existente. A tela Credenciais e a renovação dos agentes usam o mesmo cofre da organização da sessão. Toda troca deixa um registro de auditoria. Os testes incluem `contas-da-assinatura`, `credenciais-login-codex-por-empresa`,
`credentials-painel-login-codex` e `login-codex-confere-o-state`.

## Compartilhamento entre empresas

Somente quem administra a instalação com permissão integral, fora de uma
sessão de suporte e com a verificação exigida em dia, pode definir a reserva.
Em IA > Credenciais, escolha uma conexão OpenAI validada, marque individualmente
as empresas de destino e salve. A empresa de origem conserva sua credencial.
A assinatura compartilha sua cota e a chave de API paga cobra na conta de origem.
Confirme antes que o plano e a conta permitem esse uso.

A configuração global antiga (`all`) permanece gravada até a revisão. O painel
sinaliza a pendência e nenhum acesso entre empresas é concedido por esse modo.
Selecione as empresas permitidas ou desative a reserva explicitamente.
Empresas cadastradas no futuro precisam de autorização individual.

A política identifica a credencial, não uma cópia dos dados de acesso. Trocar
a conta principal também muda a conta usada por quem tem acesso a esse cofre.
O agente só usa a reserva compatível com seu provedor quando a conexão própria
está indisponível. Origem e destino devem estar ativos. O módulo de assinatura
continua obrigatório para usar uma conta ChatGPT. A renovação acontece na
origem e o orçamento do turno continua sendo o da empresa solicitante.
