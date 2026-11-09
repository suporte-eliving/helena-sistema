/** Shared by the native agent and Hermes. This is an execution contract, not a
 * second renderer or a hard-coded recipe. The agent still chooses the design. */
export const EDITORIAL_POLICY = Object.freeze({
  version: "2026-11-09.1",
  defaultMode: "professional",
  maxPlanBeats: 16,
  maxFinishRepairs: 2,
  instructions: [
    "Interprete o pedido e o Cérebro da empresa, inspecione as fontes e consulte somente os catálogos relevantes.",
    "Antes de editar, registre um plano editorial compacto com funções, intervalos e ferramentas/recursos reais. Isso é um plano público de execução, não raciocínio privado.",
    "O padrão para uma edição nova é profissional: combine composição gráfica com movimento funcional, hierarquia, legibilidade e ritmo ao longo do material. Só gerar legendas estáticas não cumpre esse padrão.",
    "Pedidos restritos (apenas corrigir texto, cortar, trocar um item) mantêm o escopo simples; não acrescente efeitos contrários à direção.",
    "Preserve cobertura, enquadramento e voz por padrão. Transições podem ser entradas/saídas de sobreposições; não exigem cortar nem substituir a fonte.",
    "Cada função pedida precisa de aplicação real e evidência no resultado. Consultar catálogo, escrever plano ou prometer um recurso não é aplicá-lo.",
    "Verifique estado salvo, áudio, duração e quadros após as alterações. Se um recurso essencial não puder ser aplicado, preserve o projeto e entregue status parcial/bloqueado com o motivo. Não declare aprovação visual só por passar uma checagem técnica.",
  ],
});

export const EDITORIAL_FEATURES = ["scene", "icon", "effect", "transition", "animated_caption", "caption", "brand"];
const featureSchema = { type: "string", enum: EDITORIAL_FEATURES };
export const EDITORIAL_PLAN_SCHEMA = {
  type: "object", additionalProperties: false,
  required: ["version", "mode", "preservation", "beats"],
  properties: {
    version: { type: "string", enum: [EDITORIAL_POLICY.version] },
    mode: { type: "string", enum: ["simple", "professional"] },
    preservation: {
      type: "object", additionalProperties: false, required: ["fullDuration", "originalFraming", "originalAudio"],
      properties: { fullDuration: { type: "boolean" }, originalFraming: { type: "boolean" }, originalAudio: { type: "boolean" } },
    },
    beats: {
      type: "array", minItems: 1, maxItems: EDITORIAL_POLICY.maxPlanBeats,
      items: {
        type: "object", additionalProperties: false,
        required: ["id", "purpose", "startSeconds", "endSeconds", "features", "tool", "resourceId"],
        properties: {
          id: { type: "string", pattern: "^[a-z0-9-]{1,40}$" },
          purpose: { type: "string", enum: ["opening", "explanation", "emphasis", "continuity", "captions", "brand", "closing", "requested_change"] },
          startSeconds: { type: "number", minimum: 0, maximum: 86400 },
          endSeconds: { type: "number", minimum: 0, maximum: 86400 },
          features: { type: "array", maxItems: 7, uniqueItems: true, items: featureSchema },
          tool: { type: "string", pattern: "^[a-z][a-z0-9_]{1,79}$" },
          resourceId: { type: "string", maxLength: 160 },
        },
      },
    },
  },
};

const normalize = (text) => String(text ?? "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();
const object = (value) => value && typeof value === "object" && !Array.isArray(value) ? value : {};

/** Conservative request constraints complement the agent-authored plan. They
 * are not a substitute for it. Only pass the original user brief, never ASR,
 * filenames, the company guide or a worker-appended capability catalogue. */
export function deriveEditorialRequirements(request) {
  const text = normalize(request);
  const mentions = (pattern, negative) => [...text.matchAll(new RegExp(pattern.source, "g"))].some(match => {
    const prefix = text.slice(0, match.index);
    // Negation is local to the requested clause: "sem música, use cenas" does
    // not prohibit scenes; "sem animações nem efeitos" prohibits both.
    const resets = [...prefix.matchAll(/[.!?;\n]|\b(?:mas|porem|com)\b|,\s*(?=(?:quero|use|adicione|inclua|crie|aplique|preserve|mantenha)\b)/g)];
    const reset = resets.at(-1);
    const clause = prefix.slice(reset ? reset.index + reset[0].length : 0);
    return /\b(?:nao|sem|nem|dispenso|evite)\b/.test(clause) === negative;
  });
  const asks = (pattern) => mentions(pattern, false);
  const denies = (pattern) => mentions(pattern, true);
  const restricted = text.trim().replace(/^(apenas|somente|so)\s+/, "");
  const correction = /^(corrija|corrigir|troque|trocar|remova|remover|corte|cortar|ajuste a legenda)\b/.test(restricted);
  const captionOnly = /^(apenas|somente|so)\s+(?:(?:adicione|crie|gere)\s+)?(?:legendas?|legende)\b/.test(text.trim());
  const restrictedScope = /\b(?:apenas|somente|so)\s+(?:cortes?|correcoes?|legendas?|trocar|corrigir|remover)\b/.test(text);
  const noMotion = denies(/\b(?:animacoes?|animad[ao]s?|movimentos?|motion)\b/);
  const noEffects = denies(/\befeitos?\b/);
  const mode = correction || captionOnly || restrictedScope || (noMotion && noEffects) ? "simple" : "professional";
  const requiredFeatures = [];
  if (asks(/\bcenas?\b/)) requiredFeatures.push("scene");
  if (asks(/\bicones?\b/)) requiredFeatures.push("icon");
  if (asks(/\befeitos?\b/)) requiredFeatures.push("effect");
  if (asks(/\btransicoes?\b/)) requiredFeatures.push("transition");
  if (!correction && asks(/\blegendas?\b/)) requiredFeatures.push(/legendas?\s+animad/.test(text) && !noMotion ? "animated_caption" : "caption");
  const brand = /\b(?:logo|logotipo|marca oficial)\b/;
  if (asks(brand)) requiredFeatures.push("brand");
  const forbiddenFeatures = [];
  if (noEffects) forbiddenFeatures.push("effect");
  if (noMotion) forbiddenFeatures.push("animated_caption", "transition");
  // "Não altere a logo" protects the existing mark; it does not forbid it.
  if (!asks(brand) && /\b(?:sem\s+(?:a\s+)?(?:logo|logotipo)|nao\s+(?:use|adicione|coloque|insira)\s+(?:uma?\s+|a\s+)?(?:logo|logotipo))\b/.test(text)) forbiddenFeatures.push("brand");
  for (const [feature, pattern] of [["icon", /\bicones?\b/], ["scene", /\bcenas?\b/], ["caption", /\blegendas?\b/], ["transition", /\btransicoes?\b/]]) {
    if (denies(pattern) && !asks(pattern)) forbiddenFeatures.push(feature);
  }
  // A professional default is two complementary functions, not a fixed scene
  // count or visual template. A restricted/simple request may have none.
  return { mode, requiredFeatures, forbiddenFeatures, preservation: {
    fullDuration: /preserv\w*.{0,60}(?:duracao|inteir|inicio|fim)|do inicio ao fim|video completo|sem cort/.test(text) || !asks(/\b(?:cortes?|cortar|encurte|encurtar|resuma|resumir|acelere|acelerar|reordene|reordenar)\b/),
    originalFraming: /preserv\w*.{0,65}enquadramento|sem crop|sem recort|tela inteira/.test(text) || !asks(/\b(?:crop|recorte|reenquadre|reenquadrar|zoom|mude o formato|altere o formato)\b/),
    originalAudio: /preserv\w*.{0,90}(?:audio|voz|fala)|audio origina|voz origina/.test(text) || !asks(/\b(?:silencie|silenciar|remova o audio|remover o audio|substitua a voz|troque a voz|cortes?|cortar|acelere|acelerar)\b/),
  } };
}

export function validateEditorialPlan(plan, context = {}) {
  const errors = [];
  const value = object(plan);
  const requirements = deriveEditorialRequirements(context.request);
  const beats = Array.isArray(value.beats) ? value.beats : [];
  if (value.version !== EDITORIAL_POLICY.version) errors.push("Versão da política editorial inválida.");
  if (!["simple", "professional"].includes(value.mode)) errors.push("Modo editorial inválido.");
  if (requirements.mode === "professional" && value.mode !== "professional") errors.push("O pedido de edição completa não pode ser reduzido a uma correção simples.");
  if (beats.length < 1 || beats.length > EDITORIAL_POLICY.maxPlanBeats) errors.push("O plano precisa de 1 a 16 etapas objetivas.");
  const ids = new Set();
  const allFeatures = new Set();
  for (const raw of beats) {
    const beat = object(raw);
    if (!/^[a-z0-9-]{1,40}$/.test(beat.id ?? "") || ids.has(beat.id)) errors.push("IDs de etapa inválidos ou repetidos.");
    ids.add(beat.id);
    if (!Number.isFinite(beat.startSeconds) || !Number.isFinite(beat.endSeconds) || beat.startSeconds < 0 || beat.endSeconds <= beat.startSeconds || beat.endSeconds > 86400 ||
        (Number.isFinite(context.durationSeconds) && beat.endSeconds > context.durationSeconds + 0.1)) errors.push(`Intervalo inválido: ${beat.id}.`);
    if (!Array.isArray(beat.features) || beat.features.some(feature => !EDITORIAL_FEATURES.includes(feature))) errors.push(`Função desconhecida: ${beat.id}.`);
    else beat.features.forEach(feature => allFeatures.add(feature));
    if (typeof beat.resourceId !== "string" || beat.resourceId.length > 160) errors.push(`Recurso inválido: ${beat.id}.`);
    if (context.availableTools && !context.availableTools.includes(beat.tool)) errors.push(`Ferramenta indisponível: ${beat.tool}.`);
    if (!EDITORIAL_PLAN_SCHEMA.properties.beats.items.properties.purpose.enum.includes(beat.purpose)) errors.push(`Função editorial inválida: ${beat.id}.`);
  }
  for (const feature of requirements.requiredFeatures) {
    if (!allFeatures.has(feature) && !(feature === "caption" && allFeatures.has("animated_caption"))) errors.push(`O plano omitiu a função pedida: ${feature}.`);
  }
  for (const feature of requirements.forbiddenFeatures) {
    if (allFeatures.has(feature)) errors.push(`A direção proíbe esta função: ${feature}.`);
  }
  if (value.mode === "professional" && requirements.mode === "professional") {
    if (!allFeatures.has("scene") && !allFeatures.has("icon")) errors.push("Planeje composição gráfica pertinente ao conteúdo; legendas sozinhas não cumprem a edição profissional.");
    if (!["effect", "transition", "animated_caption"].some(feature => allFeatures.has(feature))) errors.push("Planeje movimento funcional, transição ou legenda animada; não apenas texto estático.");
  }
  const preservation = object(value.preservation);
  for (const key of ["fullDuration", "originalFraming", "originalAudio"]) {
    if (typeof preservation[key] !== "boolean") errors.push(`Declare a preservação de ${key}.`);
    if (requirements.preservation[key] && preservation[key] !== true) errors.push(`O pedido exige preservar ${key}.`);
  }
  return { ok: errors.length === 0, errors, requirements };
}

/** Evidence is supplied by the executing adapter, after checking retained
 * timeline/scene elements. Never pass the agent's prose as verified evidence. */
export function evaluateEditorialPlan(plan, context = {}) {
  if (!plan) return { ok: false, errors: ["Plano editorial não registrado antes da edição."], missingBeatIds: [] };
  const validation = validateEditorialPlan(plan, context);
  const errors = [...validation.errors];
  const missingBeatIds = [];
  if (!validation.ok) return { ok: false, errors, missingBeatIds };
  const evidence = Array.isArray(context.evidence) ? context.evidence : [];
  for (const beat of plan.beats ?? []) {
    const applied = evidence.filter(item => item.beatId === beat.id && item.verified === true && item.elementIds?.length > 0);
    const features = new Set(applied.flatMap(item => item.features ?? []));
    if (!applied.length || beat.features.some(feature => !features.has(feature) && !(feature === "caption" && features.has("animated_caption")))) {
      missingBeatIds.push(beat.id);
      errors.push(`Etapa sem aplicação comprovada: ${beat.id} (${beat.features.join(", ") || "alteração pedida"}).`);
    }
  }
  if (context.verification?.timeline !== true) errors.push("Falta verificação técnica posterior à última alteração.");
  if (plan.mode === "professional" && context.verification?.visual !== true) errors.push("Falta inspeção de quadros posterior à última alteração visual.");
  for (const key of ["fullDuration", "originalFraming", "originalAudio"]) {
    if (plan.preservation?.[key] && context.preservation?.[key] !== true) errors.push(`Preservação não comprovada: ${key}.`);
  }
  return { ok: errors.length === 0, errors, missingBeatIds };
}
