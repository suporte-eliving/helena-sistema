import { generateText, streamText } from "ai";
import { z } from "zod";

import { createDefaultRegistry } from "@/lib/agent-engine/edge/llm/providers";
import { lerLoginCodexRenovandoSeProxima } from "@/lib/ai/credenciais/login-codex";
import { loadCredential } from "@/lib/ai/credentials";
import { PROVEDOR_POR_ASSINATURA } from "@/lib/ai/pontos/provedores";
import { logger } from "@/lib/logger";
import { createAdminClient } from "@/lib/supabase/admin";

export const SOCIAL_COPY_LIMITS: Record<string, number> = {
  twitter: 280,
  bluesky: 300,
  threads: 500,
  pinterest: 500,
  whatsapp: 1024,
  telegram: 1024,
  googlebusiness: 1500,
  instagram: 2200,
  tiktok: 2200,
  linkedin: 3000,
  youtube: 4000,
  facebook: 5000,
};

export const YOUTUBE_TITLE_MAX_CHARS = 95;
const DEFAULT_PLATFORM_MAX_CHARS = 2000;
const TIMEOUT_COPY_LLM_MS = 20_000;

export interface GerarCopySocialMultiRedeParams {
  orgId: string;
  title: string;
  brief?: string;
  transcript?: string;
  durationSec?: number;
  platforms: string[];
  tone?: string;
}

export interface ResultadoCopySocialMultiRede {
  source: "ai" | "fallback";
  baseCaption: string;
  youtubeTitle: string;
  byPlatform: Record<string, string>;
}

const respostaLlmSchema = z.object({
  baseCaption: z.string().min(1),
  youtubeTitle: z.string().optional(),
  byPlatform: z.record(z.string(), z.string()).optional(),
});

function normalizarQuebrasEEspacos(texto: string): string {
  return texto
    .replace(/\r\n/g, "\n")
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .replace(/[ \t]{2,}/g, " ")
    .trim();
}

export function truncarEmFronteiraDePalavra(bruto: string, limite: number): string {
  const limpo = normalizarQuebrasEEspacos(bruto);
  if (limite <= 0) return "";
  if (limpo.length <= limite) return limpo;
  if (limite === 1) return limpo.slice(0, 1);

  const tetoBase = limite - 1;
  const fatia = limpo.slice(0, tetoBase);
  const pisoFronteira = Math.floor(tetoBase * 0.55);

  let ultimoSeparador = -1;
  for (let i = fatia.length - 1; i >= pisoFronteira; i -= 1) {
    const ch = fatia[i];
    if (ch === " " || ch === "\n" || ch === "\t") {
      ultimoSeparador = i;
      break;
    }
  }

  const baseCortada = (ultimoSeparador > 0 ? fatia.slice(0, ultimoSeparador) : fatia)
    .replace(/[\s,;:\-–—]+$/u, "")
    .trim();

  if (!baseCortada) {
    return `${fatia.trim()}…`.slice(0, limite);
  }
  return `${baseCortada}…`.slice(0, limite);
}

function removerHashtags(texto: string): string {
  return normalizarQuebrasEEspacos(
    texto
      .replace(/(^|\s)#[a-zA-ZÀ-ÿ0-9_]+/gu, " ")
      .replace(/\s+([.,!?;:])/g, "$1"),
  );
}

function limiteDaPlataforma(platform: string): number {
  const chave = platform.trim().toLowerCase();
  return SOCIAL_COPY_LIMITS[chave] ?? DEFAULT_PLATFORM_MAX_CHARS;
}

function extrairHashtagsDoTema(titulo: string, resumo: string, quantidade = 5): string[] {
  const stopwords = new Set([
    "para",
    "como",
    "mais",
    "menos",
    "sobre",
    "este",
    "esta",
    "isso",
    "esse",
    "essa",
    "pelo",
    "pela",
    "com",
    "sem",
    "voce",
    "você",
    "nosso",
    "nossa",
    "seus",
    "suas",
    "video",
    "vídeo",
    "reel",
    "reels",
    "shorts",
    "novo",
    "nova",
    "tudo",
    "muito",
    "cada",
    "onde",
    "quando",
    "porque",
  ]);

  const palavras = `${titulo} ${resumo}`
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-zA-Z0-9\s]/g, " ")
    .toLowerCase()
    .split(/\s+/)
    .filter((p) => p.length >= 4 && !stopwords.has(p));

  const unicas: string[] = [];
  for (const p of palavras) {
    const tag = `#${p}`;
    if (!unicas.includes(tag)) {
      unicas.push(tag);
    }
    if (unicas.length >= quantidade) break;
  }

  const reservas = ["#conteudo", "#estrategia", "#dicas", "#negocios", "#resultados"];
  for (const tag of reservas) {
    if (unicas.length >= quantidade) break;
    if (!unicas.includes(tag)) unicas.push(tag);
  }

  return unicas.slice(0, quantidade);
}

function extrairPrimeiraFraseUtil(texto?: string): string {
  if (!texto) return "";
  const limpo = normalizarQuebrasEEspacos(texto.replace(/\s+/g, " "));
  if (!limpo) return "";
  const partes = limpo.split(/(?<=[.!?])\s+/);
  const primeira = partes[0]?.trim() ?? limpo;
  return truncarEmFronteiraDePalavra(primeira, 180);
}

function adaptarFallbackParaPlataforma(params: {
  platform: string;
  gancho: string;
  desenvolvimento: string;
  hashtags: string[];
  tone?: string;
}): string {
  const plat = params.platform.trim().toLowerCase();
  const limite = limiteDaPlataforma(plat);
  const blocoBase = params.desenvolvimento
    ? `${params.gancho}\n\n${params.desenvolvimento}`
    : params.gancho;

  if (plat === "whatsapp") {
    const textoConversa = params.desenvolvimento
      ? `Oi! Tudo bem? Separei este conteúdo sobre ${removerHashtags(params.gancho).replace(/[.!?]+$/, "")}.\n\n${removerHashtags(params.desenvolvimento)}\n\nSe fizer sentido para você, me responde aqui que te explico os próximos passos!`
      : `Oi! Tudo bem? Preparei este conteúdo especial: ${removerHashtags(params.gancho)}. Dá uma olhada e me conta o que achou!`;
    return truncarEmFronteiraDePalavra(removerHashtags(textoConversa), limite);
  }

  if (plat === "twitter") {
    const tagCurta = params.hashtags.slice(0, 2).join(" ");
    const sintetico = params.desenvolvimento
      ? `${params.gancho} — ${params.desenvolvimento} ${tagCurta}`.trim()
      : `${params.gancho} ${tagCurta}`.trim();
    return truncarEmFronteiraDePalavra(sintetico, limite);
  }

  if (plat === "bluesky") {
    const nota = params.desenvolvimento
      ? `${params.gancho}\n\n${params.desenvolvimento}\n\nO que você tem visto sobre isso por aí?`
      : `${params.gancho}\n\nConta aqui sua visão sobre esse ponto.`;
    return truncarEmFronteiraDePalavra(removerHashtags(nota), limite);
  }

  if (plat === "threads") {
    const conversa = params.desenvolvimento
      ? `${params.gancho}\n\n${params.desenvolvimento}\n\nConcorda com essa visão ou faria diferente? Comenta aqui 👇`
      : `${params.gancho}\n\nComo você aplica isso hoje na rotina? Conta nos comentários 👇`;
    return truncarEmFronteiraDePalavra(removerHashtags(conversa), limite);
  }

  if (plat === "linkedin") {
    const corporativo = params.desenvolvimento
      ? `${params.gancho}\n\n${params.desenvolvimento}\n\nNa prática, consistência e clareza na execução são o que separa boas ideias de resultados sustentáveis.\n\nComo a sua equipe tem estruturado essa frente hoje?\n\n${params.hashtags.slice(0, 3).join(" ")}`
      : `${params.gancho}\n\nCompartilhando um recorte prático sobre execução e resultados no dia a dia. Como vocês têm trabalhado esse tema por aí?\n\n${params.hashtags.slice(0, 3).join(" ")}`;
    return truncarEmFronteiraDePalavra(corporativo, limite);
  }

  if (plat === "tiktok") {
    const direto = params.desenvolvimento
      ? `${params.gancho}\n\n${params.desenvolvimento}\n\nSalva pra consultar depois e manda pra quem precisa ver isso! ${params.hashtags.slice(0, 4).join(" ")}`
      : `${params.gancho}\n\nAssiste até o final e salva pra aplicar hoje! ${params.hashtags.slice(0, 4).join(" ")}`;
    return truncarEmFronteiraDePalavra(direto, limite);
  }

  if (plat === "youtube") {
    const descricao = params.desenvolvimento
      ? `${params.gancho}\n\n${params.desenvolvimento}\n\nInscreva-se no canal e ative as notificações para acompanhar os próximos conteúdos.\n\n${params.hashtags.slice(0, 5).join(" ")}`
      : `${params.gancho}\n\nInscreva-se no canal para mais conteúdos práticos.\n\n${params.hashtags.slice(0, 5).join(" ")}`;
    return truncarEmFronteiraDePalavra(descricao, limite);
  }

  if (plat === "instagram") {
    const ig = `${blocoBase}\n\nSalve este post para consultar depois e compartilhe com quem precisa ver isso hoje!\n\n${params.hashtags.slice(0, 5).join(" ")}`;
    return truncarEmFronteiraDePalavra(ig, limite);
  }

  const geral = `${blocoBase}\n\nConfira todos os detalhes e acompanhe nossas próximas atualizações. ${params.hashtags.slice(0, 3).join(" ")}`.trim();
  return truncarEmFronteiraDePalavra(geral, limite);
}

export function construirCopyFallbackEmPortugues(
  params: GerarCopySocialMultiRedeParams,
): ResultadoCopySocialMultiRede {
  const tituloBase =
    normalizarQuebrasEEspacos(params.title || "").replace(/^["']+|["']+$/g, "") ||
    "Novo conteúdo em destaque";
  const fraseBrief = extrairPrimeiraFraseUtil(params.brief);
  const fraseTranscript = extrairPrimeiraFraseUtil(params.transcript);
  const desenvolvimento = fraseBrief || fraseTranscript;
  const hashtags = extrairHashtagsDoTema(tituloBase, `${params.brief ?? ""} ${params.transcript ?? ""}`, 5);

  const youtubeTitle = truncarEmFronteiraDePalavra(
    removerHashtags(tituloBase),
    YOUTUBE_TITLE_MAX_CHARS,
  );

  const baseCaptionBruta = desenvolvimento
    ? `${tituloBase}\n\n${desenvolvimento}\n\nConfira o conteúdo completo e compartilhe com quem precisa ver isso hoje!`
    : `${tituloBase}\n\nConfira cada detalhe deste conteúdo preparado para gerar resultado prático no seu dia a dia.`;

  const baseCaption = truncarEmFronteiraDePalavra(baseCaptionBruta, 2200);

  const plataformasUnicas = Array.from(
    new Set(
      (params.platforms.length > 0 ? params.platforms : ["instagram"])
        .map((p) => p.trim().toLowerCase())
        .filter(Boolean),
    ),
  );

  const byPlatform: Record<string, string> = {};
  for (const plat of plataformasUnicas) {
    byPlatform[plat] = adaptarFallbackParaPlataforma({
      platform: plat,
      gancho: tituloBase,
      desenvolvimento,
      hashtags,
      tone: params.tone,
    });
  }

  return {
    source: "fallback",
    baseCaption,
    youtubeTitle,
    byPlatform,
  };
}

function extrairJsonDeTextoLlm(textoBruto: string): unknown {
  const limpo = textoBruto.trim();
  const blocoFence = /```(?:json)?\s*([\s\S]*?)```/i.exec(limpo);
  const candidato = blocoFence?.[1]?.trim() ?? limpo;

  try {
    return JSON.parse(candidato);
  } catch {
    const inicio = candidato.indexOf("{");
    const fim = candidato.lastIndexOf("}");
    if (inicio >= 0 && fim > inicio) {
      return JSON.parse(candidato.slice(inicio, fim + 1));
    }
    throw new Error("json_invalido_llm");
  }
}

function posProcessarRespostaLlm(
  bruto: z.infer<typeof respostaLlmSchema>,
  fallback: ResultadoCopySocialMultiRede,
  plataformas: string[],
): ResultadoCopySocialMultiRede {
  const baseCaption = truncarEmFronteiraDePalavra(
    bruto.baseCaption.trim() || fallback.baseCaption,
    2200,
  );

  const tituloBruto = bruto.youtubeTitle?.trim() || fallback.youtubeTitle;
  const youtubeTitle = truncarEmFronteiraDePalavra(
    removerHashtags(tituloBruto),
    YOUTUBE_TITLE_MAX_CHARS,
  );

  const mapaEntrada: Record<string, string> = {};
  if (bruto.byPlatform) {
    for (const [k, v] of Object.entries(bruto.byPlatform)) {
      if (typeof v === "string" && v.trim().length > 0) {
        mapaEntrada[k.trim().toLowerCase()] = v.trim();
      }
    }
  }

  const byPlatform: Record<string, string> = {};
  for (const platOriginal of plataformas) {
    const plat = platOriginal.trim().toLowerCase();
    if (!plat) continue;
    const limite = limiteDaPlataforma(plat);
    const candidato = mapaEntrada[plat] || fallback.byPlatform[plat] || baseCaption;
    const higienizado = plat === "whatsapp" ? removerHashtags(candidato) : candidato;
    byPlatform[plat] = truncarEmFronteiraDePalavra(higienizado, limite);
  }

  return {
    source: "ai",
    baseCaption,
    youtubeTitle,
    byPlatform,
  };
}

export async function gerarCopySocialMultiRede(
  params: GerarCopySocialMultiRedeParams,
): Promise<ResultadoCopySocialMultiRede> {
  const plataformasNormalizadas = Array.from(
    new Set(
      (params.platforms.length > 0 ? params.platforms : ["instagram"])
        .map((p) => p.trim().toLowerCase())
        .filter(Boolean),
    ),
  );

  const fallback = construirCopyFallbackEmPortugues({
    ...params,
    platforms: plataformasNormalizadas,
  });

  try {
    const admin = createAdminClient();
    const registry = createDefaultRegistry();

    const { data: credenciais } = await admin
      .from("ai_provider_credentials")
      .select(
        "id, organization_id, provider, is_active, validated_at, validation_error, models_available",
      )
      .eq("organization_id", params.orgId)
      .in("provider", ["openai", "anthropic", PROVEDOR_POR_ASSINATURA])
      .eq("is_active", true)
      .order("updated_at", { ascending: false });

    const validas = (credenciais ?? []).filter(
      (c) =>
        c.organization_id === params.orgId &&
        c.is_active &&
        Boolean(c.validated_at) &&
        !c.validation_error,
    );

    if (validas.length === 0) {
      return fallback;
    }

    const guiaLimites = plataformasNormalizadas
      .map((plat) => `- "${plat}": máximo estrito de ${limiteDaPlataforma(plat)} caracteres`)
      .join("\n");

    const instrucaoSistema = [
      "Você é um estrategista sênior de conteúdo e copywriter nativo de redes sociais em Português do Brasil.",
      "Retorne EXCLUSIVAMENTE um objeto JSON válido (sem markdown em volta, sem comentários), no formato exato:",
      '{ "baseCaption": "...", "youtubeTitle": "...", "byPlatform": { "<plataforma>": "..." } }',
      "Regras obrigatórias de estilo por rede:",
      "- instagram: gancho forte na primeira linha + desenvolvimento escaneável + chamada para ação clara + exatamente 5 hashtags relevantes no final (<= 2200 chars).",
      "- tiktok: direto, nativo, rítmico e autêntico, até 4 hashtags (<= 2200 chars).",
      "- youtube: youtubeTitle magnético e curioso com no máximo 95 caracteres (sem hashtags), e legenda/descrição clara com CTA de inscrição (<= 4000 chars).",
      "- linkedin: tom corporativo e de autoridade prática, parágrafos limpos, sem poluição visual (<= 3000 chars).",
      "- twitter: síntese afiada e completa com NO MÁXIMO 280 caracteres.",
      "- threads: tom conversacional de bastidor convidando resposta com NO MÁXIMO 500 caracteres.",
      "- bluesky: direto e autêntico com NO MÁXIMO 300 caracteres.",
      "- whatsapp: mensagem humanizada de conversa 1-a-1 natural, ZERO hashtags, até 1024 caracteres.",
      "Nunca invente preços, descontos, prazos ou promessas que não estejam no briefing ou na transcrição.",
    ].join("\n");

    const promptUsuario = [
      `Título do conteúdo: ${params.title.trim()}`,
      params.brief?.trim() ? `Briefing / contexto: ${params.brief.trim().slice(0, 2000)}` : null,
      params.transcript?.trim()
        ? `Transcrição falada da mídia: ${params.transcript.trim().slice(0, 4000)}`
        : null,
      params.durationSec ? `Duração aproximada: ${Math.round(params.durationSec)} segundos` : null,
      params.tone?.trim() ? `Tom desejado: ${params.tone.trim()}` : null,
      `Plataformas solicitadas e limites:\n${guiaLimites}`,
      "Gere agora o JSON completo em Português do Brasil respeitando rigorosamente os limites de caracteres.",
    ]
      .filter(Boolean)
      .join("\n\n");

    for (const credRow of validas) {
      try {
        const provider = String(credRow.provider);
        const modelos = Array.isArray(credRow.models_available)
          ? (credRow.models_available as string[])
          : [];

        let textoBruto = "";

        if (provider === PROVEDOR_POR_ASSINATURA) {
          const tokens = await lerLoginCodexRenovandoSeProxima({
            admin,
            orgId: params.orgId,
          });
          const fabricar = registry[PROVEDOR_POR_ASSINATURA];
          if (!tokens || !fabricar) continue;
          const modelo =
            modelos.find((m) => m === "gpt-5" || m === "gpt-4.1" || m === "gpt-4o") ??
            modelos[0] ??
            "gpt-5";
          const resposta = streamText({
            model: fabricar(tokens.access_token, modelo),
            system: instrucaoSistema,
            messages: [{ role: "user", content: promptUsuario }],
            providerOptions: { openai: { store: false } },
            abortSignal: AbortSignal.timeout(TIMEOUT_COPY_LLM_MS),
          });
          textoBruto = await resposta.text;
        } else {
          const carregada = await loadCredential(credRow.id as string, params.orgId);
          const fabricar = registry[provider];
          if (!fabricar) continue;

          const modelo =
            provider === "anthropic"
              ? (modelos.find((m) => m.includes("haiku") || m.includes("sonnet")) ??
                "claude-3-5-haiku-latest")
              : (modelos.find(
                  (m) => m === "gpt-4.1-mini" || m === "gpt-4o-mini" || m === "gpt-4.1",
                ) ?? "gpt-4.1-mini");

          const resultado = await generateText({
            model: fabricar(carregada.apiKey, modelo),
            system: instrucaoSistema,
            prompt: promptUsuario,
            abortSignal: AbortSignal.timeout(TIMEOUT_COPY_LLM_MS),
          });
          textoBruto = resultado.text;
        }

        const jsonExtraido = extrairJsonDeTextoLlm(textoBruto);
        const validado = respostaLlmSchema.safeParse(jsonExtraido);
        if (validado.success) {
          return posProcessarRespostaLlm(validado.data, fallback, plataformasNormalizadas);
        }
      } catch (erroProvedor) {
        logger.warn("estudio.social_copy_ai.provider_fallback", {
          organization_id: params.orgId,
          provider: String(credRow.provider),
          erro: erroProvedor instanceof Error ? erroProvedor.message : "falha_llm",
        });
      }
    }
  } catch (erroGeral) {
    logger.warn("estudio.social_copy_ai.fallback_deterministico", {
      organization_id: params.orgId,
      erro: erroGeral instanceof Error ? erroGeral.message : "falha_inesperada",
    });
  }

  return fallback;
}
