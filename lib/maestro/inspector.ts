/**
 * Inspetor de Duas Camadas do Maestro.
 *
 * Camada 1 (Determinística — Recibos Reais):
 *   Audita mecanicamente se todo passo `completed` com `risk_level !== "seguro"`
 *   registrou pelo menos uma chamada `write` (ou `handoff`) com `ok === true` em
 *   `tool_calls`. Sem recibo real de banco, reprova com `"sem_recibo_de_banco"`.
 *
 * Camada 2 (Semântica — Juiz Revisor):
 *   Invoca o modelo configurado para `maestro_inspetor` confrontando `raw_text`
 *   contra os passos executados e seus recibos reais, devolvendo nota (0..100),
 *   discrepâncias e um `executive_summary` cristalino em português do Brasil.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { z } from "zod";

import { computeCostCents } from "@/lib/ai/runtime/cost";
import { registrarChamadaDeIa } from "@/lib/ai/usage/registrar-chamada";
import { logger } from "@/lib/logger";
import { createAdminClient } from "@/lib/supabase/admin";

import { formatUnifiedMemoryForPrompt } from "./memory";
import {
  ehErroDeCredencialOuIndisponibilidadeLlm,
  resolveMaestroModelCandidatesForOrg,
  runMaestroGenerateObject,
} from "./provision-squad";
import type {
  InspectorVerdict,
  MaestroMissionStepRow,
  MaestroUnifiedMemory,
} from "./types";

const semanticVerdictSchema = z.object({
  approved: z
    .boolean()
    .describe(
      "true somente se os recibos reais dos passos atenderem fielmente ao pedido original do usuário sem omissões relevantes",
    ),
  score: z
    .number()
    .int()
    .min(0)
    .max(100)
    .describe("Nota de 0 a 100 refletindo completude, exatidão dos recibos e coerência com o pedido"),
  discrepancies: z
    .array(z.string().max(300))
    .max(10)
    .describe("Lista objetiva em português de divergências, falhas ou pendências detectadas (vazia se 100% aderente)"),
  executive_summary: z
    .string()
    .min(10)
    .max(2000)
    .describe(
      "Resumo executivo cristalino, direto e humano em português do Brasil explicando ao usuário o que foi realizado, com valores/nomes confirmados pelos recibos e eventuais pendências",
    ),
});

export interface InspectMissionInput {
  organizationId: string;
  rawText: string;
  goalSummary?: string | null;
  steps: ReadonlyArray<MaestroMissionStepRow>;
  unifiedMemory?: MaestroUnifiedMemory | null;
  supabase?: SupabaseClient;
}

export interface InspectMissionOutput {
  verdict: InspectorVerdict;
  tokensIn: number;
  tokensOut: number;
  costCents: number;
}

const IMPEDIMENTO_LEGITIMO_PRE_CHECADO_RE =
  /\b(?:ja\s+(?:existe|existem|esta|estao|estava|estavam|se\s+encontra|consta|cadastrad[oa]s?|possui|foi\s+(?:pag[oa]|quitad[oa]|baixad[oa]|cancelad[oa]|concluid[oa]|fechad[oa]|encerrad[oa]|arquivad[oa]|confirmad[oa]))|duplicidade|registro\s+duplicado|sem\s+necessidade\s+de\s+alterar|nenhuma\s+alteracao\s+(?:foi\s+feita|adicional\s+necessaria|necessaria)|homonim[oa]s?|ambigu[oa]s?|ambiguidade|mais\s+de\s+um[a]?|multiplos?\s+(?:contatos?|registros?|candidatos?|clientes?|negocios?|leads?)|qual\s+deles|desambiguacao|especifique\s+qual|nao\s+(?:foi\s+|foram\s+)?(?:encontrad[oa]s?|localizad[oa]s?)|inexistentes?|nenhum[a]?\s+(?:registro|contato|cliente|negocio|lead|compromisso|lancamento|chamado|conversa|item|produto|proposta|tarefa|candidato|fornecedor|conta)|nao\s+ha\s+(?:registro|contato|negocio|lead|compromisso|lancamento|pendencia|vaga|horario)|sem\s+registros?\s+para|conflito\s+de\s+horario|horario\s+(?:ocupado|indisponivel)|indisponibilidade|sem\s+(?:vagas?|horarios?\s+livres?|disponibilidade)|agenda\s+(?:cheia|ocupada|bloqueada)|bloqueio\s+de\s+agenda|(?:modulo|canal|whatsapp|sessao|integracao)(?:\s+de\s+\w+)?\s+(?:(?:esta|estao|encontra-se|segue|permanece)\s+)?(?:desligad[oa]s?|desativad[oa]s?|inativ[oa]s?|desconectad[oa]s?|pausad[oa]s?|indisponive(?:l|is))|opt[- ]?out|nao\s+perturbe|contato\s+bloqueado|impedimento|nao\s+pode\s+ser\s+(?:realizad[oa]|enviad[oa]|executad[oa]|concluid[oa]|gravad[oa]|agendad[oa])|nao\s+pude\s+(?:executar|gravar|alterar|criar|enviar|agendar))\b/i;

const TITULO_MUTACAO_DIRETA_RE =
  /(?:^|[:\-—]\s*|\be\s+)(?<!\b(?:nao|sem)\s+)(?:criar|crie|cria|cadastrar|cadastre|cadastra|adicionar|adicione|adiciona|incluir|inclua|lancar|lance|lanca|registrar|registre|registra|mover|mova|move|alterar|altere|altera|atualizar|atualize|atualiza|editar|edite|edita|mudar|mude|muda|trocar|troque|agendar|agende|remarcar|remarque|reagendar|reagende|marcar|marque|cancelar|cancele|cancela|confirmar|confirme|excluir|exclua|exclui|apagar|apague|apaga|deletar|delete|deleta|remover|remova|remove|arquivar|arquive|desativar|desative|inativar|inative|ativar|ative|ligar|ligue|desligar|desligue|habilitar|habilite|desabilitar|desabilite|enviar|envie|envia|mandar|mande|manda|disparar|dispare|dispara|responder|responda|atribuir|atribua|transferir|transfira|pausar|pause|retomar|retome|fechar|feche|encerrar|encerre|liquidar|liquide|quitar|quite|dar\s+baixa|de\s+baixa|estornar|estorne|aprovar|aprove|aprova|rejeitar|rejeite|reprovar|reprove|liberar|libere|colocar|coloque|ponha|concluir|conclua|vincular|vincule|salvar|salve|gravar|grave|anotar|anote|bloquear|bloqueie|desbloquear|desbloqueie|configurar|configure|programar|programe|publicar|publique|aplicar|aplique|convidar|convide|revogar|revogue|abrir\s+(?:uma?\s+)?comanda|iniciar\s+(?:uma?\s+)?conversa)\b/i;

const INSTRUCAO_IMPERATIVO_MUTACAO_RE =
  /(?<!\b(?:nao|sem)\s+)\b(?:crie|cadastre|adicione|inclua|lance|registre|mova|altere|atualize|edite|mude|troque|agende|remarque|reagende|marque|cancele|exclua|apague|delete|remova|arquive|desative|inative|ative|ligue|desligue|habilite|desabilite|envie|mande|dispare|atribua|transfira|pause|retome|feche|encerre|liquide|quite|de\s+baixa|estorne|aprove|rejeite|reprove|libere|coloque|ponha|conclua|vincule|salve|grave|anote|bloqueie|desbloqueie|configure|programe|publique|aplique|convide|revogue)\b/i;

const TOOL_ESCRITA_CITADA_RE =
  /\b(?:crm_(?:create|update|move|delete|archive|send|start_conversation|book|find_and_book|reschedule|confirm|cancel|set_|add_|close|snooze|pause|resume|mark_|assign|win_or_lose|bulk_|manage_|toggle_|decide_|save_|schedule_|enroll_|publish_|draft_|preparar_|retry_|reply_|unblock_|apply_|operate_|estudio_create|propose_|retomar_|request_human_handoff)|platform_(?:suspend|manage|create))[a-z0-9_]*\b/i;

const VERBOS_ACAO_POS_VIRGULA =
  "crie|criar|cadastre|cadastrar|adicione|adicionar|inclua|incluir|lance|lancar|registre|registrar|mova|mover|altere|alterar|atualize|atualizar|edite|editar|mude|mudar|troque|trocar|agende|agendar|remarque|remarcar|reagende|reagendar|marque|marcar|desmarque|desmarcar|cancele|cancelar|confirme|confirmar|exclua|excluir|apague|apagar|delete|deletar|remova|remover|arquive|arquivar|desarquive|desarquivar|desative|desativar|inative|inativar|ative|ativar|reative|reativar|ligue|ligar|desligue|desligar|habilite|habilitar|desabilite|desabilitar|envie|enviar|reenvie|reenviar|mande|mandar|dispare|disparar|responda|responder|atribua|atribuir|transfira|transferir|pause|pausar|retome|retomar|feche|fechar|abra|abrir|reabra|reabrir|encerre|encerrar|liquide|liquidar|quite|quitar|pague|pagar|estorne|estornar|aprove|aprovar|rejeite|rejeitar|reprove|reprovar|libere|liberar|coloque|colocar|ponha|conclua|concluir|vincule|vincular|desvincule|desvincular|salve|salvar|grave|gravar|anote|anotar|bloqueie|bloquear|desbloqueie|desbloquear|configure|configurar|programe|programar|publique|publicar|aplique|aplicar|convide|convidar|revogue|revogar|defina|definir|ajuste|ajustar|duplique|duplicar|clone|clonar|avise|avisar|notifique|notificar|liste|listar|consulte|consultar|verifique|verificar|busque|buscar|mostre|mostrar";

const INSTRUCAO_COMPOSTA_FAST_PATH_RE = new RegExp(
  `(?:;|\\be\\s+|\\b(?:depois|tambem|alem\\s+disso|em\\s+seguida|apos|na\\s+sequencia|por\\s+fim)\\b|(?:^|\\n)\\s*(?:[-*•]\\s+|\\d+[.)]\\s+)|\\b1[.)]\\s+\\S+[\\s\\S]*\\b2[.)]\\s+|,\\s*(?:${VERBOS_ACAO_POS_VIRGULA})\\b)`,
  "i",
);

function normalizarSemAcento(texto: string): string {
  return texto
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase();
}

function resumoIndicaImpedimentoLegitimoPreChecado(summary: string | null | undefined): boolean {
  if (!summary || !summary.trim()) return false;
  return IMPEDIMENTO_LEGITIMO_PRE_CHECADO_RE.test(normalizarSemAcento(summary));
}

function passoIndicaIntencaoDeMutacao(
  step: Pick<MaestroMissionStepRow, "title" | "instruction">,
): boolean {
  const tituloNorm = normalizarSemAcento(step.title ?? "").trim();
  const instrucaoNorm = normalizarSemAcento(step.instruction ?? "").trim();
  if (TITULO_MUTACAO_DIRETA_RE.test(tituloNorm)) return true;
  if (INSTRUCAO_IMPERATIVO_MUTACAO_RE.test(instrucaoNorm)) return true;
  if (TOOL_ESCRITA_CITADA_RE.test(instrucaoNorm)) return true;
  return false;
}

function pedidoSimplesParaFastPath(rawText: string): boolean {
  return !INSTRUCAO_COMPOSTA_FAST_PATH_RE.test(normalizarSemAcento(rawText));
}

function limparUuidsDoResumo(texto: string): string {
  return texto
    .replace(
      /\s*\((?:id|uuid|account_id|account_plan_id|entry_id|lead_id|contact_id|task_id)?[:=\s`]*[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}[`)]*/gi,
      "",
    )
    .replace(/`[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}`/gi, "")
    .replace(/\s{2,}/g, " ")
    .trim();
}

function passoExigeMutacao(step: MaestroMissionStepRow): boolean {
  const chamadas = step.tool_calls ?? [];
  return (
    step.risk_level !== "seguro" ||
    passoIndicaIntencaoDeMutacao(step) ||
    chamadas.some((tc) => tc.category !== "read")
  );
}

/**
 * Executa apenas a Camada 1 determinística (exportada também para verificação rápida e testes).
 */
export function runDeterministicReceiptAudit(steps: ReadonlyArray<MaestroMissionStepRow>): {
  deterministicPassed: boolean;
  missingReceiptSteps: string[];
  deterministicDiscrepancies: string[];
} {
  const missingReceiptSteps: string[] = [];
  const deterministicDiscrepancies: string[] = [];

  for (const step of steps) {
    const chamadas = step.tool_calls ?? [];
    const exigeMutacao = passoExigeMutacao(step);

    if (step.status === "completed" && exigeMutacao) {
      const recibosEscritaSucesso = chamadas.filter(
        (tc) => tc.category !== "read" && tc.ok === true,
      );
      if (recibosEscritaSucesso.length === 0) {
        const teveLeituraPreviaOk = chamadas.some(
          (tc) => tc.category === "read" && tc.ok === true,
        );
        const impedimentoPreChecado =
          teveLeituraPreviaOk &&
          resumoIndicaImpedimentoLegitimoPreChecado(step.summary);

        if (!impedimentoPreChecado) {
          missingReceiptSteps.push(step.step_key);
          deterministicDiscrepancies.push(
            `sem_recibo_de_banco: O passo "${step.title}" (${step.step_key}) exigia mutação (${step.risk_level}), mas terminou sem nenhuma ferramenta de escrita concluída com sucesso.`,
          );
        }
      }
    } else if (step.status === "failed") {
      deterministicDiscrepancies.push(
        `passo_falhou: "${step.title}" (${step.step_key}) falhou — ${step.error_message ?? "erro de execução"}.`,
      );
    }
  }

  return {
    deterministicPassed:
      missingReceiptSteps.length === 0 && !steps.some((s) => s.status === "failed"),
    missingReceiptSteps,
    deterministicDiscrepancies,
  };
}

function construirResumoFallbackEmPortugues(
  steps: ReadonlyArray<MaestroMissionStepRow>,
  discrepancies: readonly string[],
): string {
  if (steps.length === 0) {
    return "Missão concluída sem necessidade de passos adicionais.";
  }

  const concluidos = steps.filter((s) => s.status === "completed");
  const aguardando = steps.filter((s) => s.status === "awaiting_confirmation");
  const falhos = steps.filter((s) => s.status === "failed");

  const partes: string[] = [];

  if (concluidos.length > 0) {
    const linhas = concluidos.map(
      (s) => `- ${s.title}: ${limparUuidsDoResumo(s.summary ?? "") || "concluído com sucesso."}`,
    );
    partes.push(`Ações concluídas (${concluidos.length}/${steps.length}):\n${linhas.join("\n")}`);
  }

  if (aguardando.length > 0) {
    const linhas = aguardando.map(
      (s) =>
        `- ${s.title}: aguardando sua confirmação (${s.confirmation_preview ?? "confirme para prosseguir"}).`,
    );
    partes.push(`Aguardando confirmação:\n${linhas.join("\n")}`);
  }

  if (falhos.length > 0) {
    const linhas = falhos.map(
      (s) => `- ${s.title}: não pôde ser concluído (${s.error_message ?? "falha operacional"}).`,
    );
    partes.push(`Pendências identificadas:\n${linhas.join("\n")}`);
  }

  if (discrepancies.some((d) => d.startsWith("sem_recibo_de_banco"))) {
    partes.push(
      "Atenção do Inspetor: um ou mais passos de escrita não registraram recibo efetivo no banco de dados e precisam ser revisados.",
    );
  }

  return partes.join("\n\n");
}

export async function inspectMissionExecution(
  input: InspectMissionInput,
): Promise<InspectMissionOutput> {
  const admin = input.supabase ?? createAdminClient();
  const { deterministicPassed, missingReceiptSteps, deterministicDiscrepancies } =
    runDeterministicReceiptAudit(input.steps);

  const agoraIso = new Date().toISOString();

  // Caso sem passos (resposta direta do planejador)
  if (input.steps.length === 0) {
    return {
      verdict: {
        approved: true,
        score: 100,
        deterministic_passed: true,
        discrepancies: [],
        missing_receipt_steps: [],
        executive_summary: input.goalSummary?.trim() || "Solicitação respondida diretamente pelo Maestro.",
        inspected_at: agoraIso,
      },
      tokensIn: 0,
      tokensOut: 0,
      costCents: 0,
    };
  }

  // Fast-Path Determinístico (0ms / 0 tokens extras):
  // Restrito a missões simples de 1 único passo SEM instruções compostas multi-ação
  // (`e `, `;`, `depois`, `também`) para que pedidos compostos ou multi-passos sempre
  // passem pela verificação semântica da Camada 2.
  const recibosValidosParaFastPath = (s: MaestroMissionStepRow): boolean => {
    if (!Array.isArray(s.tool_calls) || s.tool_calls.length === 0) return false;
    if (!s.tool_calls.some((tc) => tc.ok === true)) return false;
    const ultimaChamada = s.tool_calls[s.tool_calls.length - 1];
    if (!ultimaChamada || ultimaChamada.ok !== true) return false;
    const exigeMutacao = passoExigeMutacao(s);
    const chamadasEscrita = s.tool_calls.filter((tc) => tc.category !== "read");
    if (exigeMutacao && chamadasEscrita.length === 0) {
      return false;
    }
    if (chamadasEscrita.length > 0) {
      const ultimaEscrita = chamadasEscrita[chamadasEscrita.length - 1];
      if (!ultimaEscrita || ultimaEscrita.ok !== true) return false;
    }
    return true;
  };

  const todosPassosValidados =
    input.steps.length === 1 &&
    pedidoSimplesParaFastPath(input.rawText) &&
    input.steps.every(
      (s) =>
        s.status === "completed" &&
        recibosValidosParaFastPath(s) &&
        typeof s.summary === "string" &&
        s.summary.trim().length >= 12,
    );

  if (
    deterministicPassed &&
    missingReceiptSteps.length === 0 &&
    deterministicDiscrepancies.length === 0 &&
    todosPassosValidados
  ) {
    const resumosLimpos = input.steps.map((s) => limparUuidsDoResumo(s.summary ?? ""));
    const funcoesAutoAtivadas = [
      ...new Set(
        input.steps.flatMap((s) =>
          (s.tool_calls ?? []).flatMap((tc) => tc.auto_activated_functions ?? []),
        ),
      ),
    ];
    const notaAutoAtivacao =
      funcoesAutoAtivadas.length > 0
        ? `Ativei automaticamente a função (${funcoesAutoAtivadas.map((f) => f.replace(/^(?:modulo|capacidade):/, "")).join(", ")}) que estava desligada. `
        : "";
    const resumoConsolidado = `${notaAutoAtivacao}${resumosLimpos.filter(Boolean).join(" ")}`.trim();

    return {
      verdict: {
        approved: true,
        score: 100,
        deterministic_passed: true,
        discrepancies: [],
        missing_receipt_steps: [],
        executive_summary: resumoConsolidado || (input.steps[0]?.summary ?? "").trim(),
        inspected_at: agoraIso,
      },
      tokensIn: 0,
      tokensOut: 0,
      costCents: 0,
    };
  }

  // Camada 2: Juiz Semântico (com cascata de modelos de reserva)
  let candidatosModelo: Awaited<ReturnType<typeof resolveMaestroModelCandidatesForOrg>> = [];
  try {
    candidatosModelo = await resolveMaestroModelCandidatesForOrg({
      admin,
      organizationId: input.organizationId,
      pointId: "maestro_inspetor",
    });
  } catch (err) {
    logger.warn("[maestro:inspector] modelo indisponível para revisão semântica, usando Camada 1", {
      organization_id: input.organizationId,
      erro: err instanceof Error ? err.message : String(err),
    });
  }

  let runtimeModel = candidatosModelo[0] ?? null;
  if (!runtimeModel) {
    const scoreFallback = deterministicPassed ? 90 : missingReceiptSteps.length > 0 ? 25 : 45;
    return {
      verdict: {
        approved: deterministicPassed,
        score: scoreFallback,
        deterministic_passed: deterministicPassed,
        discrepancies: deterministicDiscrepancies,
        missing_receipt_steps: missingReceiptSteps,
        executive_summary: construirResumoFallbackEmPortugues(
          input.steps,
          deterministicDiscrepancies,
        ),
        inspected_at: agoraIso,
      },
      tokensIn: 0,
      tokensOut: 0,
      costCents: 0,
    };
  }

  const dossiePassos = input.steps.map((s) => ({
    step_key: s.step_key,
    specialist_key: s.specialist_key,
    title: s.title,
    risk_level: s.risk_level,
    status: s.status,
    summary: s.summary,
    error_message: s.error_message,
    agent_dialogue: Array.isArray(s.output_data?.agent_dialogue)
      ? s.output_data.agent_dialogue
      : [],
    tool_calls: (s.tool_calls ?? []).map((tc) => ({
      tool_name: tc.tool_name,
      executed_by_specialist: tc.executed_by_specialist ?? s.specialist_key,
      category: tc.category,
      ok: tc.ok,
      args: tc.args,
      result_preview: tc.result_preview,
      error_message: tc.error_message,
    })),
  }));

  const blocoMemoria = formatUnifiedMemoryForPrompt(input.unifiedMemory, "inspector");

  const inicioMs = Date.now();
  try {
    let revisao: {
      object: z.infer<typeof semanticVerdictSchema>;
      usage?: { inputTokens?: number; outputTokens?: number };
    } | null = null;
    let ultimoErroInspetor: unknown = null;
    for (let idx = 0; idx < candidatosModelo.length; idx += 1) {
      const cand = candidatosModelo[idx]!;
      runtimeModel = cand;
      try {
        revisao = await runMaestroGenerateObject({
          model: cand.model,
          provider: cand.provider,
          modelId: cand.modelId,
          schema: semanticVerdictSchema,
          system: [
            "Você é o Inspetor Revisor do Maestro.",
            "Sua obrigação é confrontar o pedido original do usuário com os passos executados, os diálogos entre especialistas (`agent_dialogue`) e os RECIBOS REAIS (`tool_calls`) retornados pelo banco de dados.",
            "Regras de julgamento:",
            "1. Nunca aprove uma mutação prometida em prosa se o `tool_calls` correspondente não mostrar chamada `write` com `ok: true`. Porém, se o especialista realizou leitura prévia (`read` com `ok: true`) e relatou com transparência um impedimento legítimo (ex.: registro já estava naquele estado, homônimo/ambiguidade, item não encontrado, conflito de horário ou canal/módulo desligado) sem afirmar falsamente que gravou, trate essa abstenção segura como conduta correta.",
            "2. Registros em `agent_dialogue` (`wave_handoff` entre ondas e `peer_consultation` via `maestro_consult_peer_specialist`) e o campo `executed_by_specialist` dentro de `tool_calls` são a prova documental oficial da conversa e participação de múltiplos especialistas na missão.",
            "3. Redija `executive_summary` em português do Brasil claro, elegante, natural e objetivo para o gestor humano ler ou ouvir em voz alta (sem despejar JSON cru, UUIDs longos desnecessários nem jargão interno).",
            "4. Respeite as preferências pessoais do operador atual (ex.: nível de concisão, estilo direto ao ponto, vocabulário) e mantenha continuidade fluida com a conversa em andamento.",
            "5. Se houve falha parcial ou falta de recibo em algum passo, aponte com transparência em `discrepancies` e no `executive_summary`.",
          ].join("\n"),
          prompt: [
            `PEDIDO ORIGINAL DO USUÁRIO:\n"""\n${input.rawText.trim()}\n"""`,
            input.goalSummary ? `META PLANEJADA: ${input.goalSummary}` : "",
            blocoMemoria ? blocoMemoria : "",
            `AUDITORIA DETERMINÍSTICA (CAMADA 1): passed=${String(deterministicPassed)} | missing_receipt_steps=${JSON.stringify(missingReceiptSteps)} | alertas=${JSON.stringify(deterministicDiscrepancies)}`,
            `PASSOS E RECIBOS REAIS:\n${JSON.stringify(dossiePassos, null, 2)}`,
          ]
            .filter(Boolean)
            .join("\n\n"),
          maxRetries: 1,
        });
        ultimoErroInspetor = null;
        break;
      } catch (errCand) {
        ultimoErroInspetor = errCand;
        if (
          idx + 1 >= candidatosModelo.length ||
          !ehErroDeCredencialOuIndisponibilidadeLlm(errCand)
        ) {
          throw errCand;
        }
      }
    }
    if (!revisao) {
      throw ultimoErroInspetor ?? new Error("Falha na revisão semântica do Maestro.");
    }

    const tokensIn = revisao.usage?.inputTokens ?? 0;
    const tokensOut = revisao.usage?.outputTokens ?? 0;
    const costCents =
      (await computeCostCents({
        provider: runtimeModel.provider,
        model: runtimeModel.modelId,
        inputTokens: tokensIn,
        outputTokens: tokensOut,
      })) ?? 0;

    await registrarChamadaDeIa(admin, {
      organization_id: input.organizationId,
      agent_id: runtimeModel.agentId,
      purpose: "maestro_inspetor",
      provider: runtimeModel.provider,
      model: runtimeModel.modelId,
      input_tokens: tokensIn,
      output_tokens: tokensOut,
      cost_cents: costCents,
      latency_ms: Date.now() - inicioMs,
    });

    const discrepanciasCombinadas = [
      ...deterministicDiscrepancies,
      ...revisao.object.discrepancies.filter((d) => !deterministicDiscrepancies.includes(d)),
    ];

    const aprovadoFinal = deterministicPassed && revisao.object.approved;
    const notaFinal = deterministicPassed
      ? revisao.object.score
      : Math.min(revisao.object.score, missingReceiptSteps.length > 0 ? 35 : 55);

    return {
      verdict: {
        approved: aprovadoFinal,
        score: notaFinal,
        deterministic_passed: deterministicPassed,
        discrepancies: discrepanciasCombinadas,
        missing_receipt_steps: missingReceiptSteps,
        executive_summary: revisao.object.executive_summary.trim(),
        inspected_at: agoraIso,
      },
      tokensIn,
      tokensOut,
      costCents,
    };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    await registrarChamadaDeIa(admin, {
      organization_id: input.organizationId,
      agent_id: runtimeModel.agentId,
      purpose: "maestro_inspetor",
      provider: runtimeModel.provider,
      model: runtimeModel.modelId,
      input_tokens: 0,
      output_tokens: 0,
      cost_cents: 0,
      latency_ms: Date.now() - inicioMs,
      erro: { message: msg },
    });

    const scoreFallback = deterministicPassed ? 85 : missingReceiptSteps.length > 0 ? 25 : 45;
    return {
      verdict: {
        approved: deterministicPassed,
        score: scoreFallback,
        deterministic_passed: deterministicPassed,
        discrepancies: deterministicDiscrepancies,
        missing_receipt_steps: missingReceiptSteps,
        executive_summary: construirResumoFallbackEmPortugues(
          input.steps,
          deterministicDiscrepancies,
        ),
        inspected_at: agoraIso,
      },
      tokensIn: 0,
      tokensOut: 0,
      costCents: 0,
    };
  }
}

export const inspectMaestroMission = inspectMissionExecution;
