"use client";
import { useState } from "react";
import Link from "next/link";

import { useActiveOrg } from "@/hooks/auth/AuthProvider";
import { useT } from "@/hooks/i18n/useT";

import { ImportarLeads } from "./_components/ImportarLeads";
import { EmptyPipeline } from "@/components/empty";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Badge } from "@/components/ui/badge";
import { Button, buttonVariants } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { ApiError } from "@/lib/api/types";
import {
  Archive,
  ArrowBendUpLeft,
  CaretDown,
  CaretUp,
  Check,
  Info,
  Kanban,
  PencilSimple,
  Plus,
  Trash,
  Users,
  Warning,
} from "@/lib/ui/icons";
import { useArquivarFunil, useCriarFunil, useEditarFunil } from "@/hooks/pipelines/usePipelines";

export interface FunilDaLista {
  id: string;
  name: string;
  slug: string;
  description: string | null;
  position: number;
  is_default: boolean;
  is_client_pipeline?: boolean;
}

/**
 * O vizinho DE CIMA depois de mover o funil uma casa (`null` = primeiro da lista).
 *
 * É o que o PATCH espera: quem clica na seta sabe onde o funil vai parar, não
 * qual fração de `position` isso vira. Subir uma casa é "passar a ficar depois de
 * quem estava DUAS casas acima" — daí o `i - 2`.
 */
export function vizinhoAoMover(
  funis: FunilDaLista[],
  i: number,
  direcao: "subir" | "descer",
): string | null {
  if (direcao === "subir") return funis[i - 2]?.id ?? null;
  return funis[i + 1]?.id ?? null;
}

/**
 * O `id` do `<ul>` da gaveta de arquivados — o que o botão da gaveta controla.
 *
 * O `aria-expanded` já dizia QUE a gaveta abre; não dizia QUAL lista abriu. Com
 * `aria-controls`, quem usa leitor de tela vai direto para a lista em vez de
 * procurá-la depois do clique. O atributo aponta para um id, então o id precisa
 * existir no `<ul>` — é este par que o teste de tela cobra.
 */
const ID_DA_LISTA_DE_ARQUIVADOS = "funis-arquivados";

/**
 * A mensagem que a rota escreveu, ou uma frase honesta quando não há nenhuma.
 *
 * ⚠️ NUNCA INVENTAR TEXTO NO LUGAR DA RECUSA. As mensagens de
 * `lib/pipelines/pipeline-editing.ts` são a única coisa que explica ao dono da
 * operação POR QUE o funil não pode ser arquivado (formulário apontando para ele,
 * automação ativa, funil padrão). Trocá-las por "erro ao arquivar" transformaria
 * uma instrução acionável em um beco sem saída.
 */
function textoDoErro(e: unknown, t: (texto: string) => string): string {
  if (e instanceof ApiError) return t(e.message);
  if (e instanceof Error && e.message) return e.message;
  return t("Não consegui completar essa ação. Tente de novo.");
}

export function FunisClient({
  funis: funisDoServidor,
  arquivados: arquivadosDoServidor,
  podeGerenciar,
  podeImportar,
}: {
  funis: FunilDaLista[];
  /**
   * O que foi arquivado (#979) — SEPARADO dos vivos, nunca concatenado. É
   * `funis` que alimenta a lista de trabalho e o seletor de destino da
   * importação; funil arquivado ali seria destino que não existe mais.
   */
  arquivados: FunilDaLista[];
  /** Espelha o `requireRole("manager")` das rotas — ver o comentário da page. */
  podeGerenciar: boolean;
  /** Espelha o `requireRole("agent")` de `POST /api/v1/leads/import`. */
  podeImportar: boolean;
}) {
  const t = useT();
  /**
   * O funil de clientes só tem efeito com a regra "Clientes pela agenda" ligada
   * (migration 0262): desligada, o roteamento ignora a marca. Botão e selo
   * somem, e a marca gravada fica — volta a valer quando alguém religar.
   * Mostrar o controle com a regra desligada seria oferecer o que o motor
   * ignora.
   */
  // As DUAS regras de "é cliente" mantêm o funil de clientes em uso: a da agenda
  // (migration 0262) e a da venda (#3644). Com qualquer uma ligada, marcar um
  // funil como de clientes deixa de ser um controle decorativo.
  const orgAtiva = useActiveOrg();
  const clientesLigado =
    orgAtiva?.cliente_pela_agenda === true || orgAtiva?.cliente_pela_venda === true;
  /**
   * ⚠️ A LISTA VEM DO SERVIDOR E É ATUALIZADA PELO CORPO DA RESPOSTA.
   *
   * As rotas releem os funis do banco antes de responder, então aplicar o corpo
   * é mostrar o que o banco tem — sem depender de o `router.refresh()` vencer a
   * corrida contra os prefetches RSC da barra lateral (medido: numa rodada o
   * rename apareceu em 0,6s, noutra não apareceu em 7s, mesmo build). O ajuste
   * abaixo mantém as props no comando quando é o SERVIDOR que traz novidade —
   * navegação, refresh, outra aba.
   */
  const [funis, setFunis] = useState<FunilDaLista[]>(funisDoServidor);
  const [arquivados, setArquivados] = useState<FunilDaLista[]>(arquivadosDoServidor);
  const [ultimoDoServidor, setUltimoDoServidor] = useState<FunilDaLista[]>(funisDoServidor);
  // Ajuste DURANTE o render, não em efeito: é o padrão do React para "a prop
  // mudou, reponha o estado" e não dispara render em cascata (o efeito
  // equivalente dispara — o compilador avisa, e com razão).
  //
  // Uma comparação só para as DUAS listas: elas saem da mesma consulta do
  // servidor, então mudam juntas. Guardar um "último" para cada uma daria duas
  // fontes de verdade sobre o mesmo render.
  if (funisDoServidor !== ultimoDoServidor) {
    setUltimoDoServidor(funisDoServidor);
    setFunis(funisDoServidor);
    setArquivados(arquivadosDoServidor);
  }

  const criar = useCriarFunil();
  const editar = useEditarFunil();
  const arquivar = useArquivarFunil();

  const [novo, setNovo] = useState<string | null>(null);
  const [renomeando, setRenomeando] = useState<{ id: string; nome: string } | null>(null);
  const [arquivando, setArquivando] = useState<{ id: string; erro: string | null } | null>(null);
  const [excluindo, setExcluindo] = useState<{ id: string; erro: string | null } | null>(null);
  const [arquivoAberto, setArquivoAberto] = useState(false);
  const [erro, setErro] = useState<{ id: string | null; texto: string } | null>(null);

  const ocupado = criar.isPending || editar.isPending || arquivar.isPending;

  /**
   * As DUAS listas vêm de toda resposta, e as duas se aplicam juntas.
   *
   * Aplicar só `pipelines` deixaria a gaveta do arquivo mostrando o estado
   * anterior — o funil que acabou de sair do arquivo continuaria lá, e clicar de
   * novo levaria um 404. É o mesmo motivo de a tela aplicar o corpo em vez de
   * esperar o `router.refresh()`: o corpo JÁ é o que o banco tem.
   */
  function aplicarResposta(r: { data: { pipelines: FunilDaLista[]; arquivados: FunilDaLista[] } }) {
    setFunis(r.data.pipelines);
    setArquivados(r.data.arquivados);
  }

  function criarFunil() {
    const nome = (novo ?? "").trim();
    if (!nome) return;
    setErro(null);
    criar.mutate(nome, {
      onSuccess: (r) => {
        aplicarResposta(r);
        setNovo(null);
      },
      onError: (e) => setErro({ id: null, texto: textoDoErro(e, t) }),
    });
  }

  function aplicar(id: string, patch: Parameters<typeof editar.mutate>[0]["patch"]) {
    setErro(null);
    editar.mutate(
      { id, patch },
      {
        onSuccess: (r) => {
          aplicarResposta(r);
          setRenomeando(null);
        },
        onError: (e) => setErro({ id, texto: textoDoErro(e, t) }),
      },
    );
  }

  function pedirArquivamento(id: string, definitivo: boolean) {
    setErro(null);
    arquivar.mutate(
      { id, definitivo },
      {
        onSuccess: (r) => {
          aplicarResposta(r);
          setArquivando(null);
        },
        // A recusa fica NO PAINEL, não numa faixa longe do botão: ela é a
        // resposta à pergunta que o usuário acabou de fazer.
        onError: (e) => setArquivando({ id, erro: textoDoErro(e, t) }),
      },
    );
  }

  /**
   * Excluir de vez a partir da GAVETA do arquivo.
   *
   * Mesma rota do "Excluir de vez" da lista viva (`DELETE ?definitivo=1`), com
   * um painel de confirmação próprio: a recusa precisa aparecer ao lado do botão
   * que a provocou, e o painel da lista viva vive dentro de outro `<li>`.
   */
  function excluirDoArquivo(id: string) {
    setErro(null);
    arquivar.mutate(
      { id, definitivo: true },
      {
        onSuccess: (r) => {
          aplicarResposta(r);
          setExcluindo(null);
        },
        onError: (e) => setExcluindo({ id, erro: textoDoErro(e, t) }),
      },
    );
  }

  const formularioDeCriacao = novo !== null && (
    <Card
      className="flex w-full flex-col gap-3 rounded-xl border-accent/25 bg-surface p-4 shadow-sm sm:flex-row sm:items-center sm:px-5"
      data-testid="form-novo-funil"
    >
      <div className="flex min-w-0 flex-1 items-center gap-3">
        <span
          aria-hidden
          className="hidden h-9 w-9 shrink-0 items-center justify-center rounded-lg border border-accent/20 bg-accent-soft text-accent sm:flex"
        >
          <Kanban size={18} weight="duotone" />
        </span>
        <Input
          autoFocus
          value={novo}
          onChange={(e) => setNovo(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter") criarFunil();
            if (e.key === "Escape") setNovo(null);
          }}
          placeholder={t("Nome do funil — ex.: Consultas, Obras, Matrículas")}
          aria-label={t("Nome do novo funil")}
          data-testid="nome-do-novo-funil"
          disabled={ocupado}
          className="bg-bg/60 focus-visible:bg-surface"
        />
      </div>
      <div className="flex shrink-0 items-center gap-2">
        <Button onClick={criarFunil} disabled={ocupado || !novo.trim()} data-testid="confirmar-novo-funil">
          {t("Criar funil")}
        </Button>
        <Button variant="ghost" onClick={() => setNovo(null)} disabled={ocupado}>
          {t("Cancelar")}
        </Button>
      </div>
    </Card>
  );

  /**
   * A GAVETA DO ARQUIVO (#979) — a porta de volta que não existia.
   *
   * Até aqui, arquivar era via de mão única pela tela: o funil sumia da lista e
   * não havia onde vê-lo, trazê-lo de volta ou excluí-lo — "tenho funis
   * arquivados que não consigo deletar", nas palavras de quem abriu a issue.
   *
   * ⚠️ FECHADA POR PADRÃO, E FORA DA LISTA PRINCIPAL. O arquivo é o passado da
   * operação: quem abre esta tela quer os funis que estão em uso, e uma lista
   * misturada faria o operador escolher por engano um funil que não recebe mais
   * negócio. Some inteira quando não há nada arquivado — gaveta vazia é ruído
   * permanente por um gesto que se faz uma vez por ano.
   */
  const gavetaDeArquivados = podeGerenciar && arquivados.length > 0 && (
    <div className="mt-2 flex w-full flex-col gap-3 border-t border-border/70 pt-4" data-testid="arquivados">
      <Button
        variant="ghost"
        size="sm"
        className="self-start rounded-lg border border-transparent px-3 text-text-muted hover:border-border hover:bg-surface hover:text-text"
        onClick={() => setArquivoAberto((aberto) => !aberto)}
        aria-expanded={arquivoAberto}
        aria-controls={ID_DA_LISTA_DE_ARQUIVADOS}
        data-testid="arquivados-abrir"
      >
        <Archive size={16} className="mr-1.5" aria-hidden />
        <span>
          {t("Funis arquivados")}{" "}
          <span className="text-xs text-text-subtle tabular-nums">({arquivados.length})</span>
        </span>
        {arquivoAberto ? (
          <CaretUp size={15} className="ml-1.5 text-text-subtle" aria-hidden />
        ) : (
          <CaretDown size={15} className="ml-1.5 text-text-subtle" aria-hidden />
        )}
      </Button>

      {arquivoAberto && (
        <>
          <p
            className="rounded-lg border border-border/70 bg-surface-elevated/60 px-3.5 py-2.5 text-xs leading-relaxed text-text-muted"
            data-testid="arquivados-explicacao"
          >
            {t(
              "Funil arquivado não aparece na lista nem recebe negócio novo. Abrir é leitura: nada muda até você tirar do arquivo. Traga de volta para usar outra vez, ou exclua de vez para liberar o nome.",
            )}
          </p>
          <ul
            id={ID_DA_LISTA_DE_ARQUIVADOS}
            className="flex flex-col divide-y divide-border/80 overflow-hidden rounded-xl border border-border bg-surface/80 shadow-xs"
          >
            {arquivados.map((funil) => {
              const excluindoAqui = excluindo?.id === funil.id ? excluindo : null;

              return (
                <li
                  key={funil.id}
                  className="flex flex-col gap-3 px-4 py-3.5 transition-colors duration-fast ease-out hover:bg-surface sm:px-5"
                  data-testid={`arquivado-${funil.id}`}
                >
                  <div className="flex flex-col gap-3 sm:flex-row sm:items-center">
                    {/*
                      LINK, e não `<span>` (#1298): decidir entre tirar do arquivo
                      e excluir de vez exige OLHAR o que ficou dentro — e até aqui
                      a única porta era desarquivar, abrir e arquivar de novo (três
                      escritas e duas linhas de auditoria para uma leitura; a
                      segunda escrita é a que se esquece). O destino é o MESMO da
                      lista viva, e abrir não muda o estado do funil.
                    */}
                    <Link
                      href={`/app/pipelines/${funil.id}`}
                      className="group flex min-h-6 min-w-0 flex-1 items-center gap-2.5 rounded-md py-0.5 text-sm text-text-muted transition-colors duration-fast ease-out hover:text-text focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring"
                      aria-label={`${t("Abrir")} «${funil.name}» ${t("sem tirar do arquivo")}`}
                      data-testid={`abrir-arquivado-${funil.id}`}
                    >
                      <span
                        aria-hidden
                        className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border border-border/70 bg-surface-elevated text-text-subtle transition-colors duration-fast ease-out group-hover:border-border-strong group-hover:text-text-muted"
                      >
                        <Archive size={15} />
                      </span>
                      <span className="truncate font-medium underline-offset-4 group-hover:underline">
                        {funil.name}
                      </span>
                    </Link>
                    <span className="shrink-0 rounded-md border border-border/60 bg-surface-elevated/70 px-2 py-0.5 font-mono text-xs text-text-subtle">
                      /{funil.slug}
                    </span>
                    <div className="flex shrink-0 flex-wrap items-center gap-1">
                      <Button
                        variant="ghost"
                        size="sm"
                        className="text-text-muted hover:bg-accent-soft hover:text-accent"
                        onClick={() => aplicar(funil.id, { is_archived: false })}
                        disabled={ocupado}
                        data-testid={`desarquivar-${funil.id}`}
                      >
                        <ArrowBendUpLeft size={15} className="mr-1" aria-hidden />{" "}
                        {t("Tirar do arquivo")}
                      </Button>
                      <Button
                        variant="ghost"
                        size="sm"
                        className="text-text-muted hover:bg-error-bg hover:text-error-fg"
                        onClick={() => {
                          setErro(null);
                          setExcluindo({ id: funil.id, erro: null });
                        }}
                        disabled={ocupado}
                        data-testid={`excluir-arquivado-${funil.id}`}
                      >
                        <Trash size={15} className="mr-1" aria-hidden /> {t("Excluir de vez")}
                      </Button>
                    </div>
                  </div>

                  {erro?.id === funil.id && (
                    <p
                      role="alert"
                      className="rounded-lg border border-error/25 bg-error-bg/50 px-3.5 py-2.5 text-sm leading-relaxed text-error-fg"
                      data-testid={`erro-arquivado-${funil.id}`}
                    >
                      {erro.texto}
                    </p>
                  )}

                  {/*
                    `AlertDialog`, e não `Card`: é o padrão que
                    `docs/doctrine/destrutivo-pede-confirmacao.md` (§Como aplicar)
                    fixa para o clique que apaga, o mesmo do quadro
                    (`KanbanCardActions`). O `Card` avisava, mas o foco ficava
                    solto na página e o leitor de tela continuava lendo a lista
                    atrás da pergunta — quem navega por teclado podia confirmar
                    sem nunca ter passado pela pergunta.
                  */}
                  <AlertDialog
                    open={excluindoAqui !== null}
                    onOpenChange={(aberto) => {
                      if (!aberto) setExcluindo(null);
                    }}
                  >
                    <AlertDialogContent
                      className="border-border bg-surface shadow-lg sm:max-w-md sm:rounded-xl"
                      data-testid={`excluir-painel-${funil.id}`}
                    >
                      <AlertDialogHeader className="space-y-2.5">
                        <div className="flex items-center gap-3">
                          <span
                            aria-hidden
                            className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl border border-error/20 bg-error-bg text-error-fg"
                          >
                            <Trash size={18} weight="duotone" />
                          </span>
                          <AlertDialogTitle className="text-base font-semibold tracking-tight text-text">
                            {t("Excluir de vez")} «{funil.name}»?
                          </AlertDialogTitle>
                        </div>
                        <AlertDialogDescription className="text-sm leading-relaxed text-text-muted">
                          {t(
                            "Isso não tem volta: o funil e as etapas dele somem. Se ele já recebeu negócio, a exclusão é recusada e ele continua arquivado.",
                          )}
                        </AlertDialogDescription>
                      </AlertDialogHeader>

                      {excluindoAqui?.erro && (
                        // A recusa da rota, INTEIRA: é ela que diz quantos
                        // negócios o funil tem, ou qual formulário aponta para
                        // ele. Trocá-la por "erro ao excluir" seria um beco.
                        <p
                          role="alert"
                          className="rounded-lg border border-error/25 bg-error-bg/50 px-3.5 py-2.5 text-sm leading-relaxed text-error-fg"
                          data-testid={`excluir-erro-${funil.id}`}
                        >
                          {excluindoAqui?.erro}
                        </p>
                      )}

                      <AlertDialogFooter className="gap-2 pt-1">
                        <AlertDialogCancel
                          disabled={ocupado}
                          data-testid={`excluir-cancelar-${funil.id}`}
                        >
                          {t("Cancelar")}
                        </AlertDialogCancel>
                        {/*
                          `preventDefault` porque o `AlertDialogAction` fecha o
                          diálogo no próprio clique: sem ele a pergunta sumiria
                          ANTES de o servidor responder, e uma recusa chegaria
                          sobre uma tela que já disse "pronto". Quem fecha é o
                          `onSuccess`; o `disabled` evita o envio em dobro.
                        */}
                        <AlertDialogAction
                          className={buttonVariants({ variant: "destructive" })}
                          disabled={ocupado}
                          data-testid={`excluir-confirmar-${funil.id}`}
                          onClick={(e) => {
                            e.preventDefault();
                            excluirDoArquivo(funil.id);
                          }}
                        >
                          {t("Excluir de vez")}
                        </AlertDialogAction>
                      </AlertDialogFooter>
                    </AlertDialogContent>
                  </AlertDialog>
                </li>
              );
            })}
          </ul>
        </>
      )}
    </div>
  );

  const cabecalhoDaPagina = (
    <header className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
      <div className="flex min-w-0 items-center gap-3">
        <Kanban size={24} className="shrink-0 text-text-muted" weight="duotone" aria-hidden />
        <div className="flex min-w-0 flex-wrap items-baseline gap-x-2.5 gap-y-0.5">
          {/* Era "Pipelines" — nome de quem construiu o sistema, não de quem
              vende. Mantido como `<h1>Funis</h1>` para as specs e2e e leitores
              de tela; contador e CTAs ficam na mesma linha sem barra-card extra. */}
          <h1 className="text-2xl font-semibold tracking-tight text-text">{t("Funis")}</h1>
          {funis.length > 0 && (
            <span className="text-sm text-text-muted tabular-nums">
              {funis.length} {funis.length === 1 ? t("funil ativo") : t("funis ativos")}
            </span>
          )}
        </div>
      </div>
      {funis.length > 0 && (podeGerenciar || podeImportar) && (
        <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
          {/* A porta da importação fica AQUI, e não numa tela própria: é desta
              lista que se escolhe o funil, e a planilha precisa de um destino.
              Uma rota nova exigiria um item de menu para uma coisa que se faz
              uma vez por mês — ruído permanente para um gesto ocasional. */}
          {podeImportar ? <ImportarLeads funis={funis} /> : null}
          {podeGerenciar && novo === null ? (
            <Button
              onClick={() => setNovo("")}
              disabled={ocupado}
              data-testid="novo-funil"
              className="w-full sm:w-auto"
            >
              <Plus size={16} className="mr-1.5" aria-hidden /> {t("Novo funil")}
            </Button>
          ) : null}
        </div>
      )}
    </header>
  );

  if (funis.length === 0) {
    return (
      <div className="flex flex-1 flex-col gap-5">
        {cabecalhoDaPagina}
        <div className="flex flex-1 flex-col items-center justify-center gap-5 py-6">
          <div className="w-full max-w-2xl">{formularioDeCriacao}</div>
          {novo === null && (
            // ⚠️ O BOTÃO CRIA AQUI MESMO. O texto anterior mandava "Ir para
            // Configurações", e lá a tela de funis mandava de volta para o quadro:
            // pingue-pongue fechado, com o usuário procurando um botão que não
            // existia em lugar nenhum. Este é o estado de toda instalação em que o
            // gatilho de seed não rodou.
            <EmptyPipeline
              primary={
                podeGerenciar
                  ? { label: t("Criar meu primeiro funil"), onClick: () => setNovo("") }
                  : undefined
              }
            />
          )}
          {erro && (
            <p
              role="alert"
              className="w-full max-w-2xl rounded-lg border border-error/25 bg-error-bg/50 px-3.5 py-2.5 text-sm leading-relaxed text-error-fg"
              data-testid="erro-geral"
            >
              {erro.texto}
            </p>
          )}
          {/* Sem nenhum funil vivo, a gaveta é a ÚNICA saída de quem tem tudo
              arquivado — e sem ela a tela mandaria criar um funil novo por cima
              de um arquivo que o usuário não consegue ver. */}
          <div className="w-full max-w-2xl">{gavetaDeArquivados}</div>
        </div>
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-5">
      {cabecalhoDaPagina}

      {formularioDeCriacao}

      {erro?.id === null && (
        <p
          role="alert"
          className="rounded-lg border border-error/25 bg-error-bg/50 px-3.5 py-2.5 text-sm leading-relaxed text-error-fg"
          data-testid="erro-geral"
        >
          {erro.texto}
        </p>
      )}

      <ul className="flex flex-col gap-3">
        {funis.map((funil, i) => {
          const renomeandoAqui = renomeando?.id === funil.id ? renomeando : null;
          const arquivandoAqui = arquivando?.id === funil.id ? arquivando : null;
          const erroDaLinha = erro?.id === funil.id ? erro.texto : null;

          return (
            <li
              key={funil.id}
              className="flex flex-col gap-3 rounded-xl border border-border bg-surface p-4 shadow-xs transition-[border-color,box-shadow] duration-fast ease-out hover:border-border-strong hover:shadow-sm sm:px-5"
              data-testid={`funil-${funil.id}`}
            >
              {/* `sm:flex-wrap`: a linha do funil QUEBRA em vez de espremer a
                  coluna do nome. Em ~900px o grupo de ações (Renomear/Tornar
                  padrão/Funil de clientes/Arquivar) e o `shrink-0` que ele
                  tinha tomavam a largura toda, a coluna do nome (`flex-1`)
                  colapsava para 0 e o nome sumia sob os selos — com os botões
                  passando da borda do cartão. Deixando a linha quebrar, quando
                  os botões não couberem eles descem para a linha de baixo,
                  DENTRO do cartão; em janela cheia continuam ao lado, como
                  sempre. Vale em qualquer largura: não há breakpoint novo, só
                  a permissão de quebrar. */}
              <div className="flex flex-col gap-3 sm:flex-row sm:flex-wrap sm:items-center">
                {podeGerenciar && (
                  <div className="flex shrink-0 flex-wrap items-center gap-0.5 self-start rounded-lg border border-border/70 bg-surface-elevated/60 p-0.5 sm:self-auto">
                    <Button
                      variant="ghost"
                      size="icon"
                      className="text-text-muted hover:bg-surface hover:text-text lg:h-7 lg:w-7"
                      aria-label={`${t("Subir")} «${funil.name}» ${t("na lista")}`}
                      data-testid={`subir-${funil.id}`}
                      disabled={ocupado || i === 0}
                      onClick={() => aplicar(funil.id, { depois_de: vizinhoAoMover(funis, i, "subir") })}
                    >
                      <CaretUp size={15} aria-hidden />
                    </Button>
                    <Button
                      variant="ghost"
                      size="icon"
                      className="text-text-muted hover:bg-surface hover:text-text lg:h-7 lg:w-7"
                      aria-label={`${t("Descer")} «${funil.name}» ${t("na lista")}`}
                      data-testid={`descer-${funil.id}`}
                      disabled={ocupado || i === funis.length - 1}
                      onClick={() => aplicar(funil.id, { depois_de: vizinhoAoMover(funis, i, "descer") })}
                    >
                      <CaretDown size={15} aria-hidden />
                    </Button>
                  </div>
                )}

                {/* SEM `min-w-*`: o piso da coluna do nome é o PRÓPRIO conteúdo
                    (min-width automático = palavra mais longa do nome + selos).
                    Com `min-w-0` ela encolhia até 0 e o nome ia para baixo dos
                    selos; um piso fixo (`min-w-40`, 160px) também não basta,
                    porque «Padrão» + «Clientes» com os espaços já ocupam ~139px
                    e «Predeterminado» (es) passa sozinho dos 160px. Com o piso
                    no conteúdo, quando não cabe é a LINHA que quebra
                    (`sm:flex-wrap` acima), não o selo que cruza o slug. */}
                <div className="flex-1">
                  {renomeandoAqui ? (
                    <div className="flex flex-wrap items-center gap-2 sm:flex-nowrap">
                      <Input
                        autoFocus
                        value={renomeandoAqui.nome}
                        onChange={(e) => setRenomeando({ id: funil.id, nome: e.target.value })}
                        onKeyDown={(e) => {
                          if (e.key === "Enter") aplicar(funil.id, { name: renomeandoAqui.nome });
                          if (e.key === "Escape") setRenomeando(null);
                        }}
                        aria-label={`${t("Novo nome de")} «${funil.name}»`}
                        data-testid={`nome-${funil.id}`}
                        disabled={ocupado}
                        className="bg-bg/60 focus-visible:bg-surface"
                      />
                      <Button
                        size="sm"
                        onClick={() => aplicar(funil.id, { name: renomeandoAqui.nome })}
                        disabled={ocupado || !renomeandoAqui.nome.trim()}
                        data-testid={`salvar-nome-${funil.id}`}
                      >
                        {t("Salvar")}
                      </Button>
                      <Button variant="ghost" size="sm" onClick={() => setRenomeando(null)} disabled={ocupado}>
                        {t("Cancelar")}
                      </Button>
                    </div>
                  ) : (
                    <Link
                      href={`/app/pipelines/${funil.id}`}
                      className="group flex items-center gap-3 rounded-lg py-0.5 focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-accent-500 focus-visible:ring-offset-2"
                      data-testid={`abrir-${funil.id}`}
                    >
                      <span
                        aria-hidden
                        className={
                          funil.is_default
                            ? "flex h-9 w-9 shrink-0 items-center justify-center rounded-lg border border-accent/20 bg-accent-soft text-accent transition-colors duration-fast ease-out"
                            : "flex h-9 w-9 shrink-0 items-center justify-center rounded-lg border border-border/80 bg-surface-elevated text-text-muted transition-colors duration-fast ease-out group-hover:border-accent/20 group-hover:bg-accent-soft group-hover:text-accent"
                        }
                      >
                        <Kanban size={18} weight="duotone" />
                      </span>
                      <span className="flex flex-col gap-0.5">
                        <span className="flex flex-wrap items-center gap-2">
                          <span className="text-sm font-semibold tracking-tight text-text transition-colors duration-fast ease-out group-hover:text-accent group-hover:underline underline-offset-4">
                            {funil.name}
                          </span>
                          {funil.is_default && (
                            <Badge variant="secondary" className="px-2 py-0 text-xs font-medium">
                              {t("Padrão")}
                            </Badge>
                          )}
                          {clientesLigado && funil.is_client_pipeline && (
                            <Badge variant="info" className="px-2 py-0 text-xs font-medium">
                              {t("Clientes")}
                            </Badge>
                          )}
                        </span>
                        {funil.description && (
                          <span className="text-xs leading-relaxed text-text-muted">
                            {funil.description}
                          </span>
                        )}
                      </span>
                    </Link>
                  )}
                </div>

                <span className="shrink-0 self-start rounded-md border border-border/70 bg-surface-elevated/80 px-2 py-0.5 font-mono text-xs text-text-subtle sm:self-auto">
                  /{funil.slug}
                </span>

                {/*
                  SEM `shrink-0`, que era a CAUSA: com ele o grupo exigia a
                  largura de todos os botões numa linha só (~419px de um cartão
                  de ~556px) e empurrava tudo para fora; a coluna do nome é que
                  encolhia. Agora o grupo pode encolher e, se ainda faltar
                  espaço na linha, a própria linha quebra (`sm:flex-wrap`) e ele
                  desce inteiro, dentro do cartão.
                */}
                {podeGerenciar && !renomeandoAqui && (
                  <div className="flex min-w-0 flex-wrap items-center gap-1 border-t border-border/60 pt-2.5 sm:border-t-0 sm:pt-0">
                    <Button
                      variant="ghost"
                      size="sm"
                      className="text-text-muted hover:text-accent"
                      onClick={() => setRenomeando({ id: funil.id, nome: funil.name })}
                      disabled={ocupado}
                      data-testid={`renomear-${funil.id}`}
                    >
                      <PencilSimple size={15} className="mr-1" aria-hidden /> {t("Renomear")}
                    </Button>
                    {!funil.is_default && (
                      <Button
                        variant="ghost"
                        size="sm"
                        className="text-text-muted hover:text-accent"
                        onClick={() => aplicar(funil.id, { is_default: true })}
                        disabled={ocupado}
                        data-testid={`padrao-${funil.id}`}
                      >
                        <Check size={15} className="mr-1" aria-hidden /> {t("Tornar padrão")}
                      </Button>
                    )}
                    {/*
                      Ligar e desligar no MESMO lugar, ao contrário de "Tornar
                      padrão", que só liga: toda organização precisa de um funil
                      padrão, nenhuma precisa de um funil de clientes. Quem
                      experimentou tem de conseguir desfazer sem pedir ajuda.
                    */}
                    {clientesLigado && (
                      <Button
                        variant="ghost"
                        size="sm"
                        className={
                          funil.is_client_pipeline
                            ? "text-info-fg hover:bg-info-bg hover:text-info-fg"
                            : "text-text-muted hover:text-accent"
                        }
                        onClick={() =>
                          aplicar(funil.id, { is_client_pipeline: !funil.is_client_pipeline })
                        }
                        disabled={ocupado}
                        data-testid={`clientes-${funil.id}`}
                      >
                        <Users size={15} className="mr-1" aria-hidden />{" "}
                        {funil.is_client_pipeline
                          ? t("Deixar de ser funil de clientes")
                          : t("Funil de clientes")}
                      </Button>
                    )}
                    <Button
                      variant="ghost"
                      size="sm"
                      className="text-text-muted hover:bg-error-bg hover:text-error-fg"
                      onClick={() => {
                        setErro(null);
                        setArquivando({ id: funil.id, erro: null });
                      }}
                      disabled={ocupado}
                      data-testid={`arquivar-${funil.id}`}
                    >
                      <Archive size={15} className="mr-1" aria-hidden /> {t("Arquivar")}
                    </Button>
                  </div>
                )}
              </div>

              {erroDaLinha && (
                <p
                  role="alert"
                  className="rounded-lg border border-error/25 bg-error-bg/50 px-3.5 py-2.5 text-sm leading-relaxed text-error-fg"
                  data-testid={`erro-${funil.id}`}
                >
                  {erroDaLinha}
                </p>
              )}

              {arquivandoAqui && (
                <div
                  className={
                    arquivandoAqui.erro
                      ? "space-y-3 rounded-lg border border-error/25 bg-error-bg/40 p-4"
                      : "space-y-3 rounded-lg border border-border-strong/70 bg-surface-elevated/80 p-4"
                  }
                  data-testid={`arquivar-painel-${funil.id}`}
                >
                  {arquivandoAqui.erro ? (
                    // A recusa da rota, INTEIRA: é ela que diz qual formulário ou
                    // automação está no caminho, e o que fazer antes de tentar de novo.
                    <div className="flex items-start gap-2.5">
                      <Warning size={16} className="mt-0.5 shrink-0 text-error-fg" aria-hidden />
                      <p
                        role="alert"
                        className="text-sm leading-relaxed text-error-fg"
                        data-testid={`arquivar-erro-${funil.id}`}
                      >
                        {arquivandoAqui.erro}
                      </p>
                    </div>
                  ) : (
                    <div className="flex items-start gap-2.5">
                      <Archive size={16} className="mt-0.5 shrink-0 text-text-muted" aria-hidden />
                      <p className="text-sm leading-relaxed text-text">
                        {t("Arquivar")} «{funil.name}»?{" "}
                        <span className="text-text-muted">
                          {t(
                            "Ele sai desta lista e para de receber negócio novo. O histórico continua guardado, e nada é apagado.",
                          )}
                        </span>
                      </p>
                    </div>
                  )}
                  <div className="flex flex-wrap items-center gap-2">
                    <Button
                      size="sm"
                      onClick={() => pedirArquivamento(funil.id, false)}
                      disabled={ocupado}
                      data-testid={`arquivar-confirmar-${funil.id}`}
                    >
                      {t("Arquivar")}
                    </Button>
                    {/* Excluir de vez só passa no funil que NUNCA recebeu negócio.
                        A tela não sabe disso antes de perguntar — e não precisa
                        saber: a rota recusa explicando, e a explicação aparece
                        aqui mesmo. Fazer a tela adivinhar exigiria uma segunda
                        contagem, que discordaria da do servidor. */}
                    <Button
                      variant="ghost"
                      size="sm"
                      className="text-error-fg hover:bg-error-bg hover:text-error-fg"
                      onClick={() => pedirArquivamento(funil.id, true)}
                      disabled={ocupado}
                      data-testid={`excluir-${funil.id}`}
                    >
                      {t("Excluir de vez")}
                    </Button>
                    <Button variant="ghost" size="sm" onClick={() => setArquivando(null)} disabled={ocupado}>
                      {t("Cancelar")}
                    </Button>
                  </div>
                </div>
              )}
            </li>
          );
        })}
      </ul>

      {gavetaDeArquivados}

      {/*
        SEMPRE visível, e não só quando não há funil de clientes marcado: a regra
        de roteamento é invisível por natureza — ninguém descobre, olhando o
        quadro, por que um card nasceu num funil e não no outro. Dizer o que
        acontece nos DOIS estados é o caminho visível de falha do invariante 6,
        e custa uma linha de texto em vez de uma consulta.

        Com a regra desligada, o rodapé é a PORTA para ela: diz onde se liga.
      */}
      <div className="mt-2 flex items-start gap-2.5 rounded-xl border border-border/70 bg-surface-elevated/60 px-4 py-3 text-xs leading-relaxed text-text-muted">
        <Info size={16} className="mt-0.5 shrink-0 text-text-subtle" aria-hidden />
        {clientesLigado ? (
          <p data-testid="funis-rodape-clientes">
            {t(
              "Quem já tem atendimento marcado entra pelo funil de clientes. Sem um funil marcado, entra pelo padrão.",
            )}
          </p>
        ) : (
          <p data-testid="funis-rodape-clientes">
            {t(
              "Para separar quem já é cliente, ligue “Clientes pela agenda” em Configurações › Tipos de agendamento. Enquanto estiver desligado, todo contato novo entra pelo funil padrão.",
            )}{" "}
            <Link
              href="/app/settings/tenant/agenda"
              className="font-medium text-accent underline underline-offset-4 transition-colors duration-fast ease-out hover:text-accent-hover"
              data-testid="funis-rodape-ligar"
            >
              {t("Abrir Tipos de agendamento")}
            </Link>
          </p>
        )}
      </div>
    </div>
  );
}
