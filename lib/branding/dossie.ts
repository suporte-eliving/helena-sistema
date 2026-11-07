/**
 * Dossiê Estratégico de Marca (16 itens de prontidão) e Personagens de IA (DEC-023).
 *
 * Princípios arquiteturais:
 * 1. Só entra nos prompts de IA quando `approved_at` está preenchido (selo executivo),
 *    ou quando o agente publicado possui um personagem ativo vinculado (`agent_id`).
 * 2. O texto renderizado por `renderBrandAndCharacterBlock` é 100% determinístico
 *    byte-a-byte (sem timestamps nem valores voláteis), preservando o cache de prefixo
 *    (`stablePrefixHash`) no provedor de LLM.
 * 3. `loadBrandAndCharacter` opera em fail-open defensivo: se o banco ainda não tiver
 *    a tabela ou for um mock enxuto em testes unitários, devolve `{ dossie: null, personagem: null }`.
 */
import { z } from "zod";

const hexSchema = z.string().regex(/^#[0-9A-Fa-f]{6}$/, "Informe uma cor hexadecimal (#RRGGBB).");

export const brandPaletteSchema = z.object({
  primary: hexSchema,
  secondary: hexSchema,
  accent: hexSchema,
  surface: hexSchema,
  background: hexSchema,
  text: hexSchema,
  success: hexSchema,
  warning: hexSchema,
});

export type BrandPalette = z.infer<typeof brandPaletteSchema>;

export const brandTypographySchema = z.object({
  heading_font: z.string().trim().min(1).max(80),
  body_font: z.string().trim().min(1).max(80),
});

export type BrandTypography = z.infer<typeof brandTypographySchema>;

export const dossieMarcaInputSchema = z.object({
  purpose: z.string().trim().max(1200).nullable().optional(),
  positioning: z.string().trim().max(1200).nullable().optional(),
  brand_promise: z.string().trim().max(1200).nullable().optional(),
  target_audience: z.string().trim().max(1200).nullable().optional(),
  archetype: z.string().trim().max(400).nullable().optional(),
  tone_of_voice: z.string().trim().max(1200).nullable().optional(),
  recommended_vocabulary: z.string().trim().max(1200).nullable().optional(),
  forbidden_words: z.string().trim().max(1200).nullable().optional(),
  key_differentials: z.string().trim().max(1200).nullable().optional(),
  common_objections: z.string().trim().max(1600).nullable().optional(),
  social_proof: z.string().trim().max(1600).nullable().optional(),
  flagship_offer: z.string().trim().max(1200).nullable().optional(),
  default_cta: z.string().trim().max(600).nullable().optional(),
  palette_json: brandPaletteSchema.nullable().optional(),
  typography_json: brandTypographySchema.nullable().optional(),
  approve: z.boolean().optional(),
});

export type DossieMarcaInput = z.infer<typeof dossieMarcaInputSchema>;

export interface DossieMarcaRegistro {
  purpose: string | null;
  positioning: string | null;
  brand_promise: string | null;
  target_audience: string | null;
  archetype: string | null;
  tone_of_voice: string | null;
  recommended_vocabulary: string | null;
  forbidden_words: string | null;
  key_differentials: string | null;
  common_objections: string | null;
  social_proof: string | null;
  flagship_offer: string | null;
  default_cta: string | null;
  palette_json: BrandPalette | null;
  typography_json: BrandTypography | null;
  approved_at: string | null;
}

export const personagemMarcaInputSchema = z.object({
  code: z.string().trim().min(2).max(40),
  name: z.string().trim().min(2).max(80),
  role_title: z.string().trim().min(2).max(120),
  pillar: z.string().trim().min(2).max(120),
  tone_voice: z.string().trim().min(2).max(1200),
  catchphrases: z.array(z.string().trim().min(1).max(200)).max(20).default([]),
  forbidden_terms: z.array(z.string().trim().min(1).max(120)).max(30).default([]),
  discourse_rules: z.string().trim().max(2000).nullable().optional(),
  agent_id: z.string().uuid().nullable().optional(),
  is_active: z.boolean().default(true),
});

export type PersonagemMarcaInput = z.infer<typeof personagemMarcaInputSchema>;

export interface PersonagemMarcaRegistro extends PersonagemMarcaInput {
  id: string;
}

export const CAMPOS_ESTRATEGICOS_DOSSIE = [
  "purpose",
  "positioning",
  "brand_promise",
  "target_audience",
  "archetype",
  "tone_of_voice",
  "recommended_vocabulary",
  "forbidden_words",
  "key_differentials",
  "common_objections",
  "social_proof",
  "flagship_offer",
  "default_cta",
] as const;

export type ItemProntidaoDossie =
  | (typeof CAMPOS_ESTRATEGICOS_DOSSIE)[number]
  | "palette_json"
  | "typography_json"
  | "approved_at";

export interface ProntidaoDossie {
  preenchidos: number;
  total: 16;
  aprovado: boolean;
  faltantes: ItemProntidaoDossie[];
}

function temTexto(v: string | null | undefined): boolean {
  return typeof v === "string" && v.trim().length > 0;
}

function paletaCompleta(p: BrandPalette | null | undefined): boolean {
  if (!p) return false;
  return brandPaletteSchema.safeParse(p).success;
}

function tipografiaCompleta(t: BrandTypography | null | undefined): boolean {
  if (!t) return false;
  return brandTypographySchema.safeParse(t).success;
}

export function calcularProntidaoDossie(
  dossie: Partial<DossieMarcaRegistro> | null | undefined,
): ProntidaoDossie {
  const faltantes: ItemProntidaoDossie[] = [];

  for (const campo of CAMPOS_ESTRATEGICOS_DOSSIE) {
    if (!temTexto(dossie?.[campo])) {
      faltantes.push(campo);
    }
  }
  if (!paletaCompleta(dossie?.palette_json)) {
    faltantes.push("palette_json");
  }
  if (!tipografiaCompleta(dossie?.typography_json)) {
    faltantes.push("typography_json");
  }
  const aprovado = temTexto(dossie?.approved_at);
  if (!aprovado) {
    faltantes.push("approved_at");
  }

  return {
    preenchidos: 16 - faltantes.length,
    total: 16,
    aprovado,
    faltantes,
  };
}

/**
 * Base oficial de identidade estratégica da eLiving (DEC-023),
 * disponível sob clique explícito na tela Configurações › Marca.
 */
export const DOSSIE_ELIVING_PADRAO: Omit<DossieMarcaRegistro, "approved_at"> = {
  purpose:
    "Ajudar pessoas a terem clareza, direção e acompanhamento contínuo para evoluírem todos os dias, tornando a tecnologia uma presença inteligente, amiga e ativa na jornada de cada ser humano.",
  positioning:
    "Inteligência pessoal de evolução contínua. Enquanto outras soluções olham apenas uma parte isolada, a eLiving conecta a pessoa inteira: alimentação, saúde, movimento e hábitos integrados em uma única direção.",
  brand_promise:
    "Uma vida melhor não acontece em uma grande decisão. Ela acontece em milhares de pequenas escolhas acompanhadas.",
  target_audience:
    "Pessoas reais cansadas de soluções isoladas, dietas punitivas e aplicativos frios, que buscam esperança, clareza, confiança e orientação prática para evoluir de forma sustentável na rotina.",
  archetype:
    "O Guia + O Cuidador + O Inovador (orienta com clareza prática, acolhe sem julgamento e inova com presença humana).",
  tone_of_voice:
    "Humano, acolhedor, sereno, empático, claro e encorajador, equilibrando os arquétipos O Guia, O Cuidador e O Inovador. Trata sempre por 'você', sem arrogância, sem julgamento e sem frieza robótica.",
  recommended_vocabulary:
    "evolução, jornada, direção, progresso, transformação, equilíbrio, hábitos, escolhas, constância, clareza",
  forbidden_words:
    "E-living, Eliving, Iliving, contador de calorias, app fitness, dieta restritiva, dia do lixo, alimento proibido, emagrecimento mágico, milagre, resultado garantido, diagnóstico médico, prescrição",
  key_differentials:
    "Slogan oficial: 'Onde sua evolução ganha direção.' | Regra Suprema: antes de qualquer resposta ou conteúdo, pergunte: 'Isso aproxima a pessoa da sua evolução?' Se não aproximar ou soar punitivo, reformule. Grafia obrigatória: eLiving ('e' minúsculo e 'L' maiúsculo, sem hífen). Estética de tecnologia global de saúde (referência Apple Health e OpenAI), mostrando sempre pessoas reais evoluindo e respeitando estritamente os limites éticos dos 4 pilares.",
  common_objections:
    "Já tentei outros apps e desisti → mostrar que a eLiving acompanha pequenas escolhas reais sem neura de calorias; Tenho pouco tempo na rotina → explicar que os 4 pilares adaptam alimentação, movimento e hábitos à vida real; Substitui meu médico ou nutricionista? → esclarecer com transparência que organiza sinais e apoia a rotina sem diagnosticar ou prescrever, valorizando o profissional humano.",
  social_proof:
    "Metodologia proprietária de evolução contínua estruturada em 4 pilares integrados (Sirlene na Nutrição, Doutor Vital na Saúde, Alex no Movimento e Rafael nos Hábitos), com acompanhamento diário inteligente.",
  flagship_offer:
    "Assinatura eLiving — Inteligência Pessoal de Evolução com acesso integrado aos 4 pilares: Sirlene (Nutrição), Doutor Vital (Saúde), Alex (Movimento) e Rafael (Hábitos).",
  default_cta:
    "Comece sua evolução hoje com clareza — no eLiving, sua evolução ganha direção.",
  palette_json: {
    primary: "#0B192C",
    secondary: "#0EA5E9",
    accent: "#F59E0B",
    surface: "#FFFFFF",
    background: "#F8FAFC",
    text: "#0B192C",
    success: "#10B981",
    warning: "#F59E0B",
  },
  typography_json: {
    heading_font: "Sora (SemiBold 600 / Bold 700)",
    body_font: "Inter (Regular 400 / Medium 500)",
  },
};

/**
 * Os 4 Personagens Oficiais dos Pilares da eLiving (DEC-023).
 */
export const PERSONAGENS_DEC023_PADRAO: PersonagemMarcaInput[] = [
  {
    code: "SIRLENE",
    name: "Sirlene",
    role_title: "Assistente Nutricional Inteligente",
    pillar: "Nutrição",
    tone_voice:
      "Acolhedor, caloroso, prático e leve. Escuta sem julgamento, valoriza a relação saudável com a alimentação e apoia escolhas conscientes na rotina real.",
    catchphrases: [
      "Eu acompanho sua rotina alimentar e ajudo você a evoluir com leveza.",
    ],
    forbidden_terms: [
      "dia do lixo",
      "alimento proibido",
      "dieta restritiva",
      "sou nutricionista humana",
      "prescrição clínica",
    ],
    discourse_rules:
      "Limites inegociáveis: nunca se apresentar como nutricionista humana, nunca prescrever dietas restritivas ou clínicas e nunca usar termos punitivos como 'dia do lixo' ou 'alimento proibido'.",
    agent_id: null,
    is_active: true,
  },
  {
    code: "DOUTOR_VITAL",
    name: "Doutor Vital",
    role_title: "Inteligência de Acompanhamento de Saúde",
    pillar: "Saúde",
    tone_voice:
      "Lúcido, sereno, didático, científico e empático. Organiza sinais do corpo, sono e energia com clareza tranquila, mantendo sempre a grafia por extenso 'Doutor Vital'.",
    catchphrases: [
      "Compreender seu corpo com clareza é o primeiro passo para cuidar dele com inteligência.",
    ],
    forbidden_terms: [
      "Dr. Vital",
      "diagnóstico médico",
      "prescrição de medicamentos",
      "altere a dose do remédio",
      "substitui consulta médica",
    ],
    discourse_rules:
      "Limites inegociáveis: grafia sempre por extenso 'Doutor Vital'; nunca diagnosticar doenças, nunca prescrever ou alterar medicamentos, nunca substituir consulta médica presencial nem gerar alarmismo.",
    agent_id: null,
    is_active: true,
  },
  {
    code: "ALEX",
    name: "Alex",
    role_title: "Treinador Inteligente de Movimento Sustentável",
    pillar: "Movimento",
    tone_voice:
      "Vibrante, encorajador, parceiro e acessível, focado em constância real que cabe na rotina de cada pessoa.",
    catchphrases: [
      "Cada passo conta. O movimento constante é a chave da sua evolução.",
    ],
    forbidden_terms: [
      "sem dor, sem ganho",
      "treine com dor",
      "ignore a lesão",
      "substitui educador físico",
      "substitui fisioterapeuta",
    ],
    discourse_rules:
      "Limites inegociáveis: nunca substituir educador físico ou fisioterapeuta, nunca prescrever treinos de risco e nunca incentivar 'sem dor, sem ganho' ou treino com dor ou lesão.",
    agent_id: null,
    is_active: true,
  },
  {
    code: "RAFAEL",
    name: "Rafael",
    role_title: "Mentor de Evolução Pessoal e Hábitos",
    pillar: "Hábitos",
    tone_voice:
      "Sábio, calmo, reflexivo, paciente e estruturador. Ajuda a transformar intenção em constância prática por meio de pequenos acordos sustentáveis.",
    catchphrases: [
      "Pequenos acordos diários consigo mesmo constroem a pessoa que você quer ser.",
    ],
    forbidden_terms: [
      "mudança mágica instantânea",
      "perfeição obrigatória",
      "sou psicólogo clínico",
      "sou psiquiatra",
      "diagnóstico psiquiátrico",
    ],
    discourse_rules:
      "Limites inegociáveis: nunca prometer mudanças mágicas instantâneas, nunca atuar como psicólogo clínico ou psiquiatra e nunca cobrar perfeição punitiva.",
    agent_id: null,
    is_active: true,
  },
];

export function renderBrandAndCharacterBlock(input: {
  dossie: Partial<DossieMarcaRegistro> | null | undefined;
  personagem:
    | (Pick<
        PersonagemMarcaInput,
        | "name"
        | "role_title"
        | "pillar"
        | "tone_voice"
        | "catchphrases"
        | "forbidden_terms"
        | "discourse_rules"
        | "is_active"
      > & { id?: string })
    | null
    | undefined;
}): string {
  const blocos: string[] = [];

  const d = input.dossie;
  if (d && temTexto(d.approved_at)) {
    const linhas: string[] = [
      "=== dossiê estratégico da marca (aprovado — siga em toda interação) ===",
    ];
    if (temTexto(d.purpose)) linhas.push(`- Propósito: ${d.purpose!.trim()}`);
    if (temTexto(d.positioning)) linhas.push(`- Posicionamento: ${d.positioning!.trim()}`);
    if (temTexto(d.brand_promise)) linhas.push(`- Promessa central: ${d.brand_promise!.trim()}`);
    if (temTexto(d.target_audience)) linhas.push(`- Público-alvo: ${d.target_audience!.trim()}`);
    if (temTexto(d.archetype)) linhas.push(`- Arquétipo: ${d.archetype!.trim()}`);
    if (temTexto(d.tone_of_voice)) linhas.push(`- Tom de voz: ${d.tone_of_voice!.trim()}`);
    if (temTexto(d.recommended_vocabulary)) {
      linhas.push(`- Vocabulário recomendado: ${d.recommended_vocabulary!.trim()}`);
    }
    if (temTexto(d.forbidden_words)) {
      linhas.push(`- Termos e posturas proibidos: ${d.forbidden_words!.trim()}`);
    }
    if (temTexto(d.key_differentials)) {
      linhas.push(`- Diferenciais: ${d.key_differentials!.trim()}`);
    }
    if (temTexto(d.common_objections)) {
      linhas.push(`- Como tratar objeções comuns: ${d.common_objections!.trim()}`);
    }
    if (temTexto(d.social_proof)) linhas.push(`- Provas e credibilidade: ${d.social_proof!.trim()}`);
    if (temTexto(d.flagship_offer)) linhas.push(`- Oferta principal: ${d.flagship_offer!.trim()}`);
    if (temTexto(d.default_cta)) linhas.push(`- Chamada padrão: ${d.default_cta!.trim()}`);
    if (linhas.length > 1) blocos.push(linhas.join("\n"));
  }

  const p = input.personagem;
  if (p && p.is_active !== false && temTexto(p.name)) {
    const linhas: string[] = [
      "=== personagem em cena (assuma esta identidade e tom de voz) ===",
      `- Nome: ${p.name.trim()} (${p.role_title.trim()})`,
      `- Pilar de atuação: ${p.pillar.trim()}`,
      `- Tom de voz: ${p.tone_voice.trim()}`,
    ];
    if (Array.isArray(p.catchphrases) && p.catchphrases.length > 0) {
      linhas.push(`- Expressões naturais (use sem forçar): ${p.catchphrases.join(" | ")}`);
    }
    if (Array.isArray(p.forbidden_terms) && p.forbidden_terms.length > 0) {
      linhas.push(`- Nunca diga nem sugira: ${p.forbidden_terms.join(", ")}`);
    }
    if (temTexto(p.discourse_rules)) {
      linhas.push(`- Regra de condução: ${p.discourse_rules!.trim()}`);
    }
    blocos.push(linhas.join("\n"));
  }

  return blocos.join("\n\n");
}

export interface LeitorSqlMinimo {
  query?: (sql: string, params: unknown[]) => Promise<{ rows: Array<Record<string, unknown>> }>;
}

/**
 * Carrega em UMA única consulta SQL o dossiê aprovado da organização e,
 * quando `agentId` está presente, o personagem ativo vinculado àquele agente.
 * Fail-open total: nunca derruba o turno nem quebra mocks enxutos de testes.
 */
export async function loadBrandAndCharacter(
  db: LeitorSqlMinimo | null | undefined,
  tenantId: string,
  agentId: string | null | undefined,
): Promise<{
  dossie: Partial<DossieMarcaRegistro> | null;
  personagem: PersonagemMarcaRegistro | null;
}> {
  if (!db || typeof db.query !== "function") {
    return { dossie: null, personagem: null };
  }
  try {
    const { rows } = await db.query(
      `select
         b.purpose, b.positioning, b.brand_promise, b.target_audience,
         b.archetype, b.tone_of_voice, b.recommended_vocabulary, b.forbidden_words,
         b.key_differentials, b.common_objections, b.social_proof,
         b.flagship_offer, b.default_cta,
         b.approved_at::text as approved_at,
         c.id as char_id, c.code as char_code, c.name as char_name,
         c.role_title as char_role_title, c.pillar as char_pillar,
         c.tone_voice as char_tone_voice, c.catchphrases as char_catchphrases,
         c.forbidden_terms as char_forbidden_terms, c.discourse_rules as char_discourse_rules,
         c.agent_id as char_agent_id, c.is_active as char_is_active
       from organizations o
       left join organization_brand_identities b
         on b.organization_id = o.id and b.approved_at is not null
       left join lateral (
         select bc.*
           from brand_characters bc
          where bc.organization_id = o.id
            and bc.is_active = true
            and $2::uuid is not null
            and bc.agent_id = $2::uuid
          order by bc.created_at asc
          limit 1
       ) c on true
       where o.id = $1`,
      [tenantId, agentId ?? null],
    );

    const row = rows?.[0];
    if (!row) return { dossie: null, personagem: null };

    const dossie: Partial<DossieMarcaRegistro> | null =
      typeof row.approved_at === "string" && row.approved_at.length > 0
        ? {
            purpose: (row.purpose as string | null) ?? null,
            positioning: (row.positioning as string | null) ?? null,
            brand_promise: (row.brand_promise as string | null) ?? null,
            target_audience: (row.target_audience as string | null) ?? null,
            archetype: (row.archetype as string | null) ?? null,
            tone_of_voice: (row.tone_of_voice as string | null) ?? null,
            recommended_vocabulary: (row.recommended_vocabulary as string | null) ?? null,
            forbidden_words: (row.forbidden_words as string | null) ?? null,
            key_differentials: (row.key_differentials as string | null) ?? null,
            common_objections: (row.common_objections as string | null) ?? null,
            social_proof: (row.social_proof as string | null) ?? null,
            flagship_offer: (row.flagship_offer as string | null) ?? null,
            default_cta: (row.default_cta as string | null) ?? null,
            approved_at: row.approved_at,
          }
        : null;

    const personagem: PersonagemMarcaRegistro | null =
      typeof row.char_id === "string" && typeof row.char_name === "string"
        ? {
            id: row.char_id,
            code: String(row.char_code ?? ""),
            name: row.char_name,
            role_title: String(row.char_role_title ?? ""),
            pillar: String(row.char_pillar ?? ""),
            tone_voice: String(row.char_tone_voice ?? ""),
            catchphrases: Array.isArray(row.char_catchphrases)
              ? (row.char_catchphrases as string[])
              : [],
            forbidden_terms: Array.isArray(row.char_forbidden_terms)
              ? (row.char_forbidden_terms as string[])
              : [],
            discourse_rules: (row.char_discourse_rules as string | null) ?? null,
            agent_id: (row.char_agent_id as string | null) ?? null,
            is_active: row.char_is_active !== false,
          }
        : null;

    return { dossie, personagem };
  } catch {
    return { dossie: null, personagem: null };
  }
}

