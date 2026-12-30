"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { createPortal } from "react-dom";

import { showApiError } from "@/components/feedback/ApiErrorToast";
import { Button } from "@/components/ui/button";
import { useT } from "@/hooks/i18n/useT";
import { useVoiceCapture } from "@/hooks/useVoiceCapture";
import { apiClient } from "@/lib/api/client";
import {
  ArrowsOutSimple,
  Check,
  CircleNotch,
  Microphone,
  PaperPlaneTilt,
  Pause,
  Play,
  Plus,
  Sparkle,
  Trash,
  Warning,
  Waveform,
  X,
} from "@/lib/ui/icons";
import { cn } from "@/lib/utils";

const UUID_RE =
  /[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}/i;

export function desembrulharEnvelopeApi<T>(resposta: T | { data: T }): T {
  if (
    resposta &&
    typeof resposta === "object" &&
    "data" in resposta &&
    (resposta as { data?: unknown }).data !== undefined
  ) {
    return (resposta as { data: T }).data;
  }
  return resposta as T;
}

const SAUDACAO_CURTA_CLIENTE_RE =
  /^(?:oi+|ola+|opa+|e\s*ai+|bom\s*dia|boa\s*tarde|boa\s*noite|tudo\s+bem|tudo\s+certo|como\s+vai|obrigad[oa]+|valeu+)(?:[\s,!?.]+(?:maestro|tudo\s+bem|tudo\s+certo|como\s+vai|por\s+ai|com\s+voce|bom\s*dia|boa\s*tarde|boa\s*noite))*[\s!?.]*$/i;

const IMPERATIVO_MUTACAO_CLIENTE_RE =
  /\b(?:crie|cria|cadastre|cadastra|adicione|adiciona|inclua|lance|lanca|registre|registra|mova|move|altere|atualize|edite|mude|agende|remarque|reagende|cancele|confirme|exclua|apague|delete|remova|arquive|desative|inative|ative|ligue|desligue|envie|mande|dispare|responda|atribua|transfira|pause|retome|feche|encerre|baixe|liquide|pague|estorne|convide|revogue|aplique|programe|configure|bloqueie|desbloqueie|salve|grave|lembre|guarde)\b/i;

const INFINITIVO_MUTACAO_CLIENTE_RE =
  /\b(?:criar|cadastrar|adicionar|incluir|lancar|registrar|mover|alterar|atualizar|editar|mudar|agendar|remarcar|reagendar|cancelar|confirmar|excluir|apagar|deletar|remover|arquivar|desativar|inativar|ativar|ligar|desligar|enviar|mandar|disparar|responder|atribuir|transferir|pausar|retomar|fechar|encerrar|liquidar|pagar|estornar|convidar|revogar|aplicar|programar|configurar|bloquear|desbloquear|salvar|gravar|lembrar|guardar)\b/i;

const PERGUNTA_INTERROGATIVA_INICIAL_RE =
  /^(?:qual|quais|como|quem|quanto|quantos|quantas|onde|quando|por\s+que|o\s+que|tem\s+algum|tem\s+alguma|ha\s+algum|ha\s+alguma|existe|existem)\b/i;

const COMPLEMENTO_NOMINAL_INFINITIVO_RE =
  /\b(?:para|a|por|sem|de|falta|faltam|pendente\s+de|aguardando)\s+(?:pagar|receber|responder|confirmar|ligar|retornar|vencer|faturar|cobrar|assinar|aprovar|entregar)\b/gi;

export function ehConsultaRapidaNoCliente(texto: string): boolean {
  const limpo = texto.trim();
  if (!limpo || limpo.length > 360) return false;
  const semAcento = limpo.normalize("NFD").replace(/\p{Diacritic}/gu, "");

  if (limpo.length <= 80 && SAUDACAO_CURTA_CLIENTE_RE.test(semAcento)) {
    return true;
  }

  // Qualquer verbo conjugado no imperativo indica ordem real de escrita/mutação.
  if (IMPERATIVO_MUTACAO_CLIENTE_RE.test(semAcento)) {
    return false;
  }

  // Perguntas genuinamente interrogativas sem imperativo (ex.: "Quais contas tenho para pagar hoje?")
  // são consultas rápidas de leitura, mesmo quando trazem locuções nominais com verbo no infinitivo.
  if (PERGUNTA_INTERROGATIVA_INICIAL_RE.test(semAcento) && semAcento.endsWith("?")) {
    return true;
  }

  const semLocucoesNominais = semAcento.replace(COMPLEMENTO_NOMINAL_INFINITIVO_RE, " ");
  if (INFINITIVO_MUTACAO_CLIENTE_RE.test(semLocucoesNominais)) {
    return false;
  }

  return /(?:\?|\b(?:como|qual|quais|quanto|quantos|quantas|quem|onde|quando|liste|listar|mostre|mostrar|veja|ver|consulte|consultar|busque|buscar|resuma|resumir|resumo|analise|panorama|relatorio|saldo|extrato|status|financeiro|caixa|contas|boletos|recebiveis|negocios|leads|agenda|compromissos|tarefas|retornos|pendencias|conversas|chamados|fila|metricas|produtos|estoque)\b)/i.test(
    semAcento,
  );
}

function extrairUuidDaString(valor: string | null | undefined): string | undefined {
  if (!valor) return undefined;
  const achado = valor.match(UUID_RE);
  return achado ? achado[0] : undefined;
}

function detectarModuloDaTela(caminho: string | undefined): string | undefined {
  if (!caminho) return undefined;
  if (caminho.startsWith("/app/faturamento") || caminho.startsWith("/app/financeiro") || caminho.startsWith("/app/finance")) {
    return "financeiro_faturamento";
  }
  if (caminho.startsWith("/app/kanban") || caminho.startsWith("/app/leads") || caminho.startsWith("/app/pipelines")) {
    return "funil_negocios";
  }
  if (caminho.startsWith("/app/agenda")) {
    return "agenda_compromissos";
  }
  if (caminho.startsWith("/app/tasks")) {
    return "tarefas_retornos";
  }
  if (caminho.startsWith("/app/inbox")) {
    return "atendimento_conversas";
  }
  if (caminho.startsWith("/app/contacts") || caminho.startsWith("/app/people") || caminho.startsWith("/app/companies")) {
    return "contatos_empresas";
  }
  if (caminho.startsWith("/app/products") || caminho.startsWith("/app/catalog")) {
    return "catalogo_produtos";
  }
  if (caminho.startsWith("/app/proposals")) {
    return "propostas_orcamentos";
  }
  if (caminho.startsWith("/app/ai")) {
    return "engenharia_agentes_ia";
  }
  if (caminho.startsWith("/app/estudio")) {
    return "estudio_conteudo";
  }
  if (caminho.startsWith("/app/campaigns")) {
    return "campanhas_disparos";
  }
  if (caminho.startsWith("/app/prospecting")) {
    return "prospeccao_ativa";
  }
  if (caminho.startsWith("/app/ads")) {
    return "anuncios_conversoes";
  }
  if (caminho.startsWith("/app/automations")) {
    return "automacoes_gatilhos";
  }
  if (caminho.startsWith("/app/settings")) {
    return "configuracoes_empresa";
  }
  return undefined;
}

function capturarContextoDaTelaAtual(pathname: string | null): {
  pathname?: string;
  screen_module?: string;
  lead_id?: string;
  contact_id?: string;
  conversation_id?: string;
  pipeline_id?: string;
  proposal_id?: string;
  product_id?: string;
  agent_id?: string;
  company_id?: string;
  temEntidadeAncorada: boolean;
} {
  if (typeof window === "undefined") {
    return { ...(pathname ? { pathname } : {}), temEntidadeAncorada: false };
  }
  const caminho = pathname || window.location.pathname || undefined;
  const params = new URLSearchParams(window.location.search);

  const leadDaRota = caminho?.match(/\/leads\/([^/?#]+)/i)?.[1];
  const contatoDaRota = caminho?.match(/\/(?:contacts|people)\/([^/?#]+)/i)?.[1];
  const conversaDaRota = caminho?.match(/\/inbox\/([^/?#]+)/i)?.[1];
  const funilDaRota = caminho?.match(/\/pipelines\/([^/?#]+)/i)?.[1];
  const propostaDaRota = caminho?.match(/\/proposals\/([^/?#]+)/i)?.[1];
  const produtoDaRota = caminho?.match(/\/(?:products|catalog)\/([^/?#]+)/i)?.[1];
  const agenteDaRota = caminho?.match(/\/ai\/agents\/([^/?#]+)/i)?.[1];
  const empresaDaRota = caminho?.match(/\/companies\/([^/?#]+)/i)?.[1];

  const lead_id =
    extrairUuidDaString(params.get("lead_id")) ??
    extrairUuidDaString(params.get("leadId")) ??
    extrairUuidDaString(params.get("lead")) ??
    extrairUuidDaString(leadDaRota);

  const contact_id =
    extrairUuidDaString(params.get("contact_id")) ??
    extrairUuidDaString(params.get("contactId")) ??
    extrairUuidDaString(params.get("contact")) ??
    extrairUuidDaString(contatoDaRota);

  const conversation_id =
    extrairUuidDaString(params.get("conversation_id")) ??
    extrairUuidDaString(params.get("conversationId")) ??
    extrairUuidDaString(params.get("conversation")) ??
    extrairUuidDaString(conversaDaRota);

  const pipeline_id =
    extrairUuidDaString(params.get("pipeline_id")) ??
    extrairUuidDaString(params.get("pipelineId")) ??
    extrairUuidDaString(params.get("pipeline")) ??
    extrairUuidDaString(funilDaRota);

  const proposal_id =
    extrairUuidDaString(params.get("proposal_id")) ??
    extrairUuidDaString(propostaDaRota);

  const product_id =
    extrairUuidDaString(params.get("product_id")) ??
    extrairUuidDaString(produtoDaRota);

  const agent_id =
    extrairUuidDaString(params.get("agent_id")) ??
    extrairUuidDaString(agenteDaRota);

  const company_id =
    extrairUuidDaString(params.get("company_id")) ??
    extrairUuidDaString(empresaDaRota);

  const screen_module = detectarModuloDaTela(caminho);

  return {
    ...(caminho ? { pathname: caminho } : {}),
    ...(screen_module ? { screen_module } : {}),
    ...(lead_id ? { lead_id } : {}),
    ...(contact_id ? { contact_id } : {}),
    ...(conversation_id ? { conversation_id } : {}),
    ...(pipeline_id ? { pipeline_id } : {}),
    ...(proposal_id ? { proposal_id } : {}),
    ...(product_id ? { product_id } : {}),
    ...(agent_id ? { agent_id } : {}),
    ...(company_id ? { company_id } : {}),
    temEntidadeAncorada: Boolean(
      lead_id ||
        contact_id ||
        conversation_id ||
        pipeline_id ||
        proposal_id ||
        product_id ||
        agent_id ||
        company_id,
    ),
  };
}

interface PassoResumido {
  id: string;
  title: string;
  specialist_key: string;
  status: string;
  confirmation_preview?: string | null;
  undo_status?: string | null;
  peer_specialists?: string[];
}

function obterSugestaoDaTelaAtual(pathname: string | null): string | null {
  if (!pathname) return null;
  if (
    pathname.startsWith("/app/finance") ||
    pathname.startsWith("/app/financeiro") ||
    pathname.startsWith("/app/faturamento")
  ) {
    return "Quais contas vencem nos próximos 7 dias?";
  }
  if (pathname.startsWith("/app/agenda")) {
    return "Quais compromissos e horários livres temos hoje?";
  }
  if (pathname.startsWith("/app/tasks")) {
    return "Quais tarefas estão vencidas ou para hoje?";
  }
  if (pathname.startsWith("/app/inbox")) {
    return "Quais conversas estão aguardando atendimento?";
  }
  if (
    pathname.startsWith("/app/contacts") ||
    pathname.startsWith("/app/people") ||
    pathname.startsWith("/app/companies")
  ) {
    return "Quais contatos novos entraram nesta semana?";
  }
  if (
    pathname.startsWith("/app/catalog") ||
    pathname.startsWith("/app/products") ||
    pathname.startsWith("/app/proposals")
  ) {
    return "Liste os produtos ativos e propostas em aberto";
  }
  if (
    pathname.startsWith("/app/kanban") ||
    pathname.startsWith("/app/leads") ||
    pathname.startsWith("/app/pipelines")
  ) {
    return "Quais negócios estão parados ou sem retorno no funil?";
  }
  if (pathname.startsWith("/app/ai")) {
    return "Como está o consumo e a saúde dos agentes de IA?";
  }
  return null;
}

function rotuloCurtoEspecialista(key: string): string {
  switch (key) {
    case "esp_atendimento":
      return "Esp. Atendimento";
    case "esp_comercial":
      return "Esp. Comercial";
    case "esp_agenda_tarefas":
      return "Esp. Agenda & Tarefas";
    case "esp_receita_erp":
      return "Esp. Financeiro & ERP";
    case "esp_crescimento":
      return "Esp. Crescimento";
    case "esp_arquitetura_ia":
      return "Esp. Engenharia de IA";
    case "esp_governanca_dados":
      return "Esp. Operação & Dados";
    case "esp_plataforma_saas":
      return "Esp. Plataforma SaaS";
    default:
      return key;
  }
}

interface MissaoResumida {
  id: string;
  session_id?: string | null;
  raw_text: string;
  input_mode?: string;
  status: string;
  final_summary: string | null;
  error_message: string | null;
  created_at: string;
  steps: PassoResumido[];
}

interface AudioEmCache {
  base64: string;
  mimeType: string;
  voiceName: string;
}

function normalizarMissaoDoPayload(raw: unknown): {
  mission: MissaoResumida | null;
  sessionId: string | null;
  audio: AudioEmCache | null;
} {
  const desempacotado = desembrulharEnvelopeApi(raw);
  if (!desempacotado || typeof desempacotado !== "object") {
    return { mission: null, sessionId: null, audio: null };
  }
  const obj = desempacotado as Record<string, unknown>;
  const alvo =
    obj.mission && typeof obj.mission === "object"
      ? (obj.mission as Record<string, unknown>)
      : obj;

  const textoMissao =
    typeof alvo.raw_text === "string"
      ? alvo.raw_text
      : typeof alvo.request_text === "string"
        ? alvo.request_text
        : null;

  let mission: MissaoResumida | null = null;
  if (typeof alvo.id === "string" && textoMissao !== null) {
    const stepsBrutos = Array.isArray(alvo.steps) ? alvo.steps : [];
    const steps: PassoResumido[] = stepsBrutos
      .filter((s): s is Record<string, unknown> => Boolean(s && typeof s === "object"))
      .map((s) => {
        const out =
          s.output_data && typeof s.output_data === "object" && !Array.isArray(s.output_data)
            ? (s.output_data as Record<string, unknown>)
            : null;
        const diagRaw = out && Array.isArray(out.agent_dialogue) ? out.agent_dialogue : [];
        const peers = diagRaw
          .filter(
            (d): d is Record<string, unknown> =>
              Boolean(d && typeof d === "object" && d.kind === "peer_consultation"),
          )
          .map((d) => (typeof d.to_agent === "string" ? d.to_agent : ""))
          .filter(Boolean);

        return {
          id: String(s.id ?? ""),
          title: typeof s.title === "string" ? s.title : "",
          specialist_key: typeof s.specialist_key === "string" ? s.specialist_key : "",
          status: typeof s.status === "string" ? s.status : "pending",
          confirmation_preview:
            typeof s.confirmation_preview === "string" ? s.confirmation_preview : null,
          undo_status: typeof s.undo_status === "string" ? s.undo_status : null,
          ...(peers.length > 0 ? { peer_specialists: [...new Set(peers)] } : {}),
        };
      });

    mission = {
      id: alvo.id,
      session_id: typeof alvo.session_id === "string" ? alvo.session_id : null,
      raw_text: textoMissao,
      input_mode: typeof alvo.input_mode === "string" ? alvo.input_mode : "text",
      status: typeof alvo.status === "string" ? alvo.status : "completed",
      final_summary: typeof alvo.final_summary === "string" ? alvo.final_summary : null,
      error_message: typeof alvo.error_message === "string" ? alvo.error_message : null,
      created_at:
        typeof alvo.created_at === "string" ? alvo.created_at : new Date().toISOString(),
      steps,
    };
  }

  const sessionId =
    typeof obj.session_id === "string"
      ? obj.session_id
      : mission?.session_id ?? null;

  const base64 =
    typeof obj.voice_audio_base64 === "string" && obj.voice_audio_base64.length > 0
      ? obj.voice_audio_base64
      : null;

  const audio: AudioEmCache | null = base64
    ? {
        base64,
        mimeType:
          typeof obj.voice_mime_type === "string" && obj.voice_mime_type.length > 0
            ? obj.voice_mime_type
            : "audio/mpeg",
        voiceName:
          typeof obj.voice_name_used === "string" && obj.voice_name_used.length > 0
            ? obj.voice_name_used
            : "Kore",
      }
    : null;

  return { mission, sessionId, audio };
}

function formatarSegundosCurto(segundos: number): string {
  return `${Math.floor(segundos / 60)}:${String(segundos % 60).padStart(2, "0")}`;
}

function base64ParaBlob(base64: string, mimeType: string): Blob {
  const bin = atob(base64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i += 1) {
    bytes[i] = bin.charCodeAt(i);
  }
  return new Blob([bytes], { type: mimeType });
}

/**
 * Balão flutuante global do Maestro — Orquestrador Geral.
 *
 * Permite clicar de qualquer tela do `/app` para conversar por texto ou por voz
 * (Google Chirp 3: HD) mantendo a mesma sessão de memória contínua e lendo
 * automaticamente o contexto da tela aberta (negócio, contato, conversa ou funil).
 */
const INSCRICAO_VAZIA = () => () => {};
const SEM_TOPO = () => null;
const TELA_LARGA = "(min-width: 80rem)";

function destinoNaBarra() {
  return window.matchMedia?.(TELA_LARGA)?.matches ? document.getElementById("maestro-topbar") : null;
}

export function MaestroFloatingBubble() {
  const t = useT();
  const pathname = usePathname();
  const noCliente = useSyncExternalStore(
    INSCRICAO_VAZIA,
    () => true,
    () => false,
  );
  const [aberto, setAberto] = useState(false);
  const entrada = useRef<HTMLTextAreaElement>(null);
  const minimizar = useRef<HTMLButtonElement>(null);
  const abrirTexto = useRef<HTMLButtonElement>(null);
  const abrirVoz = useRef<HTMLButtonElement>(null);
  const origem = useRef<HTMLElement | "texto" | "voz" | "microfone" | null>(null);

  // Só o acionador fechado muda de lugar. O painel continua no body, fora da
  // camada de empilhamento e do filtro de fundo da barra fixa.
  const usarBarra = !aberto && /^\/app\/(?:aprovacao-videos|marketing)(?:\/|$)/.test(pathname ?? "");
  const observarBarra = useCallback((avisar: () => void) => {
    const tela = window.matchMedia?.(TELA_LARGA);
    if (!tela) return () => {};
    tela.addEventListener?.("change", avisar);
    window.addEventListener("maestro:topbar", avisar);
    return () => {
      tela.removeEventListener?.("change", avisar);
      window.removeEventListener("maestro:topbar", avisar);
    };
  }, []);
  const topo = useSyncExternalStore(
    usarBarra ? observarBarra : INSCRICAO_VAZIA,
    usarBarra ? destinoNaBarra : SEM_TOPO,
    SEM_TOPO,
  );

  useEffect(() => {
    const anterior = origem.current;
    if (!anterior) return;
    if (aberto) {
      const alvo = anterior === "voz" || entrada.current?.disabled ? minimizar : entrada;
      alvo.current?.focus({ preventScroll: true });
      return;
    }
    // Os gatilhos são remontados ao minimizar. Alt+M também pode ter vindo
    // de um campo fora do balão, cuja seleção precisa ser preservada.
    origem.current = null;
    if (document.activeElement !== document.body) return;
    const alvo =
      anterior === "voz" || anterior === "microfone"
        ? abrirVoz.current
        : anterior === "texto" || !anterior.isConnected
          ? abrirTexto.current
          : anterior;
    alvo?.focus({ preventScroll: true });
  }, [aberto, topo]);
  const [carregouInicial, setCarregouInicial] = useState(false);

  const [sessionId, setSessionId] = useState<string | null>(null);
  const [missoes, setMissoes] = useState<MissaoResumida[]>([]);
  const [rascunho, setRascunho] = useState("");
  const [enviando, setEnviando] = useState(false);
  const [confirmandoStepId, setConfirmandoStepId] = useState<string | null>(null);
  const [desfazendoMissaoId, setDesfazendoMissaoId] = useState<string | null>(null);

  const [responderComVoz, setResponderComVoz] = useState(false);
  // Uma resposta de voz em trânsito não pode tocar depois de minimizar e reabrir.
  const sessaoAudio = useRef(0);
  const [modoConversaVoz, setModoConversaVoz] = useState(false);
  const [vozPreferida, setVozPreferida] = useState("Kore");
  const [falandoMissaoId, setFalandoMissaoId] = useState<string | null>(null);
  const [sintetizandoMissaoId, setSintetizandoMissaoId] = useState<string | null>(null);

  const audiosCacheRef = useRef<Map<string, AudioEmCache>>(new Map());
  const audioPlayerRef = useRef<HTMLAudioElement | null>(null);
  const audioObjectUrlRef = useRef<string | null>(null);
  const modoConversaVozRef = useRef(false);
  const fimDaListaRef = useRef<HTMLDivElement | null>(null);
  const enviarPedidoRef = useRef<
    ((texto: string, modoEntrada: "text" | "audio") => Promise<void>) | null
  >(null);

  useEffect(() => {
    modoConversaVozRef.current = modoConversaVoz;
  }, [modoConversaVoz]);

  const pararAudioAtual = useCallback(() => {
    if (audioPlayerRef.current) {
      audioPlayerRef.current.onended = null;
      audioPlayerRef.current.onerror = null;
      audioPlayerRef.current.pause();
      audioPlayerRef.current = null;
    }
    if (audioObjectUrlRef.current) {
      URL.revokeObjectURL(audioObjectUrlRef.current);
      audioObjectUrlRef.current = null;
    }
    setFalandoMissaoId(null);
  }, []);

  const encerrarSessaoDeAudio = useCallback(() => {
    sessaoAudio.current++;
    modoConversaVozRef.current = false;
    pararAudioAtual();
  }, [pararAudioAtual]);

  useEffect(() => encerrarSessaoDeAudio, [encerrarSessaoDeAudio]);

  const capturaVoz = useVoiceCapture({
    autoStopOnSilence: true,
    silenceDurationMs: 1500,
    onTranscribed: (texto) => {
      const limpo = texto.trim();
      if (!limpo) return;
      void enviarPedidoRef.current?.(limpo, "audio");
    },
  });

  const tocarAudio = useCallback(
    async (
      missaoId: string,
      dados: AudioEmCache,
      aoTerminar?: () => void,
    ): Promise<void> => {
      pararAudioAtual();
      try {
        const blob = base64ParaBlob(dados.base64, dados.mimeType);
        const url = URL.createObjectURL(blob);
        audioObjectUrlRef.current = url;
        const player = new Audio(url);
        audioPlayerRef.current = player;
        setFalandoMissaoId(missaoId);

        player.onended = () => {
          pararAudioAtual();
          aoTerminar?.();
        };
        player.onerror = () => {
          pararAudioAtual();
        };
        await player.play();
      } catch {
        pararAudioAtual();
      }
    },
    [pararAudioAtual],
  );

  // Carrega sessão contínua, preferência de voz e histórico recente ao abrir o balão pela primeira vez
  useEffect(() => {
    if (!aberto || carregouInicial) return;
    let cancelado = false;

    async function hidratar() {
      try {
        const [memBruto, voiceBruto] = await Promise.all([
          apiClient
            .get<
              | { active_session?: { id?: string } | null }
              | { data: { active_session?: { id?: string } | null } }
            >("/api/v1/ai/maestro/memory")
            .catch(() => null),
          apiClient
            .get<
              | { voice_name?: string }
              | { data: { voice_name?: string } }
            >("/api/v1/ai/maestro/voice-config")
            .catch(() => null),
        ]);

        if (cancelado) return;

        const memRes = memBruto ? desembrulharEnvelopeApi(memBruto) : null;
        const voiceRes = voiceBruto ? desembrulharEnvelopeApi(voiceBruto) : null;

        const sessId =
          typeof memRes?.active_session?.id === "string"
            ? memRes.active_session.id
            : null;
        if (sessId) {
          setSessionId(sessId);
        }

        if (typeof voiceRes?.voice_name === "string" && voiceRes.voice_name) {
          setVozPreferida(voiceRes.voice_name);
        }

        const query = sessId
          ? `/api/v1/ai/maestro/missions?limit=12&session_id=${encodeURIComponent(sessId)}`
          : "/api/v1/ai/maestro/missions?limit=12";
        const missoesBruto = await apiClient
          .get<
            | { missions?: unknown[] }
            | unknown[]
            | { data: { missions?: unknown[] } | unknown[] }
          >(query)
          .catch(() => null);

        if (cancelado || !missoesBruto) return;
        const missoesRes = desembrulharEnvelopeApi(missoesBruto);
        const bruta = Array.isArray(missoesRes)
          ? missoesRes
          : Array.isArray(missoesRes?.missions)
            ? missoesRes.missions
            : [];
        const lista = bruta
          .map((item) => normalizarMissaoDoPayload(item).mission)
          .filter((m): m is MissaoResumida => m !== null)
          .reverse();
        setMissoes(lista);
      } finally {
        if (!cancelado) {
          setCarregouInicial(true);
        }
      }
    }

    void hidratar();
    return () => {
      cancelado = true;
    };
  }, [aberto, carregouInicial]);

  useEffect(() => {
    if (!aberto) return;
    fimDaListaRef.current?.scrollIntoView?.({ behavior: "smooth", block: "end" });
  }, [aberto, missoes.length, enviando]);

  const possuiMissaoEmAndamentoOuTemp = useMemo(
    () =>
      enviando ||
      missoes.some(
        (m) =>
          m.id.startsWith("temp-") ||
          m.status === "queued" ||
          m.status === "planning" ||
          m.status === "running" ||
          m.status === "reviewing",
      ),
    [enviando, missoes],
  );

  // Atualiza automaticamente missões em execução e reconcilia itens `temp-*` durante envio
  useEffect(() => {
    if (!aberto || !possuiMissaoEmAndamentoOuTemp) return;
    let ativo = true;

    const timer = setInterval(() => {
      const query = sessionId
        ? `/api/v1/ai/maestro/missions?limit=12&session_id=${encodeURIComponent(sessionId)}`
        : "/api/v1/ai/maestro/missions?limit=12";

      void apiClient
        .get<
          | { missions?: unknown[] }
          | unknown[]
          | { data: { missions?: unknown[] } | unknown[] }
        >(query)
        .then((resBruto) => {
          if (!ativo || !resBruto) return;
          const res = desembrulharEnvelopeApi(resBruto);
          const bruta = Array.isArray(res)
            ? res
            : Array.isArray(res?.missions)
              ? res.missions
              : [];
          const lista = bruta
            .map((item) => normalizarMissaoDoPayload(item).mission)
            .filter((m): m is MissaoResumida => m !== null)
            .reverse();
          if (lista.length > 0) {
            setMissoes((atuais) => {
              const temporarias = atuais.filter(
                (tItem) =>
                  tItem.id.startsWith("temp-") &&
                  !lista.some(
                    (real) => real.raw_text.trim() === tItem.raw_text.trim(),
                  ),
              );
              return [...lista, ...temporarias];
            });
          }
        })
        .catch(() => null);
    }, 1800);

    return () => {
      ativo = false;
      clearInterval(timer);
    };
  }, [aberto, possuiMissaoEmAndamentoOuTemp, sessionId]);

  const contextoDaTela = useMemo(
    () => capturarContextoDaTelaAtual(pathname),
    [pathname],
  );

  const desligarVoz = useCallback(() => {
    encerrarSessaoDeAudio();
    setModoConversaVoz(false);
    setResponderComVoz(false);
    if (capturaVoz.isRecording || capturaVoz.isTranscribing) capturaVoz.cancelRecording();
  }, [capturaVoz, encerrarSessaoDeAudio]);

  const minimizarPainel = useCallback(() => {
    desligarVoz();
    setAberto(false);
  }, [desligarVoz]);

  const enviarPedido = useCallback(
    async (textoBruto: string, modoEntrada: "text" | "audio") => {
      const comando = textoBruto.trim();
      if (!comando || enviando) return;

      pararAudioAtual();
      setEnviando(true);
      if (modoEntrada === "text") {
        setRascunho("");
      }

      const idTemporario = `temp-${Date.now()}`;
      const missaoOtimista: MissaoResumida = {
        id: idTemporario,
        session_id: sessionId,
        raw_text: comando,
        input_mode: modoEntrada,
        status: "running",
        final_summary: null,
        error_message: null,
        created_at: new Date().toISOString(),
        steps: [],
      };
      setMissoes((antigas) => [...antigas, missaoOtimista]);

      try {
        const ctx = capturarContextoDaTelaAtual(pathname);
        const sessaoDoPedido = sessaoAudio.current;
      // Ditar um pedido não altera a preferência de saída.
        const deveFalar = responderComVoz || modoConversaVozRef.current;

        const respostaBruta = await apiClient.post<unknown>(
          "/api/v1/ai/maestro/missions",
          {
            text: comando,
            raw_text: comando,
            session_id: sessionId,
            input_mode: modoEntrada,
            reply_with_voice: deveFalar,
            active_context: {
              ...(ctx.pathname ? { pathname: ctx.pathname } : {}),
              ...(ctx.screen_module ? { screen_module: ctx.screen_module } : {}),
              ...(ctx.lead_id ? { lead_id: ctx.lead_id } : {}),
              ...(ctx.contact_id ? { contact_id: ctx.contact_id } : {}),
              ...(ctx.conversation_id ? { conversation_id: ctx.conversation_id } : {}),
              ...(ctx.pipeline_id ? { pipeline_id: ctx.pipeline_id } : {}),
              ...(ctx.proposal_id ? { proposal_id: ctx.proposal_id } : {}),
              ...(ctx.product_id ? { product_id: ctx.product_id } : {}),
              ...(ctx.agent_id ? { agent_id: ctx.agent_id } : {}),
              ...(ctx.company_id ? { company_id: ctx.company_id } : {}),
            },
            run_sync: true,
          },
          { timeoutMs: 65_000 },
        );

        const resposta = desembrulharEnvelopeApi(respostaBruta);
        const normalizado = normalizarMissaoDoPayload(resposta);
        if (normalizado.sessionId) {
          setSessionId(normalizado.sessionId);
        }

        if (normalizado.mission) {
          const missaoReal = normalizado.mission;
          setMissoes((antigas) => {
            const jaTemReal = antigas.some((m) => m.id === missaoReal.id);
            if (jaTemReal) {
              return antigas
                .filter((m) => m.id !== idTemporario)
                .map((m) => (m.id === missaoReal.id ? missaoReal : m));
            }
            const temTemp = antigas.some((m) => m.id === idTemporario);
            if (temTemp) {
              return antigas.map((m) => (m.id === idTemporario ? missaoReal : m));
            }
            return [...antigas, missaoReal];
          });

          if (missaoReal.steps.length > 0 && missaoReal.status === "completed") {
            window.dispatchEvent(
              new CustomEvent("maestro:data-mutated", {
                detail: { missionId: missaoReal.id, action: "execute" },
              }),
            );
          }

          if (normalizado.audio) {
            audiosCacheRef.current.set(missaoReal.id, normalizado.audio);
            setVozPreferida(normalizado.audio.voiceName);
            if (deveFalar && sessaoDoPedido === sessaoAudio.current) {
              await tocarAudio(missaoReal.id, normalizado.audio, () => {
                if (modoConversaVozRef.current && missaoReal.status !== "failed") {
                  setTimeout(() => {
                    if (sessaoDoPedido === sessaoAudio.current && modoConversaVozRef.current) {
                      void capturaVoz.startRecording({ autoStopOnSilence: true });
                    }
                  }, 350);
                }
              });
            }
          } else if (sessaoDoPedido === sessaoAudio.current && modoConversaVozRef.current && missaoReal.status !== "failed") {
            setTimeout(() => {
              if (sessaoDoPedido === sessaoAudio.current && modoConversaVozRef.current) {
                void capturaVoz.startRecording({ autoStopOnSilence: true });
              }
            }, 350);
          }
        }
      } catch (err) {
        const queryRecuperacao = sessionId
          ? `/api/v1/ai/maestro/missions?limit=12&session_id=${encodeURIComponent(sessionId)}`
          : "/api/v1/ai/maestro/missions?limit=12";
        const recuperadasBruto = await apiClient
          .get<
            | { missions?: unknown[] }
            | unknown[]
            | { data: { missions?: unknown[] } | unknown[] }
          >(queryRecuperacao)
          .catch(() => null);
        const recuperadas = recuperadasBruto
          ? desembrulharEnvelopeApi(recuperadasBruto)
          : null;
        const listaBruta = Array.isArray(recuperadas)
          ? recuperadas
          : Array.isArray(recuperadas?.missions)
            ? recuperadas.missions
            : [];
        const listaLimpa = listaBruta
          .map((item) => normalizarMissaoDoPayload(item).mission)
          .filter((m): m is MissaoResumida => m !== null)
          .reverse();

        if (listaLimpa.some((m) => m.raw_text.trim() === comando.trim())) {
          setMissoes(listaLimpa);
        } else {
          setMissoes((antigas) => antigas.filter((m) => m.id !== idTemporario));
          showApiError(err);
        }
      } finally {
        setEnviando(false);
      }
    },
    [capturaVoz, enviando, pararAudioAtual, pathname, responderComVoz, sessionId, tocarAudio],
  );

  useEffect(() => {
    enviarPedidoRef.current = enviarPedido;
  }, [enviarPedido]);

  const iniciarNovaConversa = useCallback(async () => {
    pararAudioAtual();
    try {
      const resBruto = await apiClient.post<
        { session?: { id?: string } } | { data: { session?: { id?: string } } }
      >("/api/v1/ai/maestro/memory", { kind: "new_session" });
      const res = desembrulharEnvelopeApi(resBruto);
      if (res?.session?.id) {
        setSessionId(res.session.id);
      }
      setMissoes([]);
    } catch (err) {
      showApiError(err);
    }
  }, [pararAudioAtual]);

  const confirmarPassoCritico = useCallback(
    async (missaoId: string, stepId: string) => {
      if (confirmandoStepId) return;
      const sessaoDaConfirmacao = sessaoAudio.current;
      setConfirmandoStepId(stepId);
      try {
        const resBruto = await apiClient.post<unknown>(
          `/api/v1/ai/maestro/missions/${encodeURIComponent(missaoId)}/confirm`,
          { step_id: stepId },
        );
        const res = desembrulharEnvelopeApi(resBruto);
        const normalizado = normalizarMissaoDoPayload(res);
        if (normalizado.mission) {
          const atualizada = normalizado.mission;
          setMissoes((antigas) =>
            antigas.map((m) => (m.id === missaoId ? atualizada : m)),
          );
          if (atualizada.steps.length > 0 && atualizada.status === "completed") {
            window.dispatchEvent(
              new CustomEvent("maestro:data-mutated", {
                detail: { missionId: atualizada.id, action: "execute" },
              }),
            );
          }

          if (normalizado.audio) {
            audiosCacheRef.current.set(atualizada.id, normalizado.audio);
            if (sessaoDaConfirmacao === sessaoAudio.current && (responderComVoz || modoConversaVozRef.current)) {
              await tocarAudio(atualizada.id, normalizado.audio);
            }
          }
        }
      } catch (err) {
        showApiError(err);
      } finally {
        setConfirmandoStepId(null);
      }
    },
    [confirmandoStepId, responderComVoz, tocarAudio],
  );

  const desfazerMissao = useCallback(
    async (missaoId: string) => {
      if (desfazendoMissaoId) return;
      setDesfazendoMissaoId(missaoId);
      try {
        const resBruto = await apiClient.post<unknown>(
          `/api/v1/ai/maestro/missions/${encodeURIComponent(missaoId)}/undo`,
          {},
        );
        const res = desembrulharEnvelopeApi(resBruto);
        const normalizado = normalizarMissaoDoPayload(res);
        if (normalizado.mission) {
          const revertida = normalizado.mission;
          setMissoes((antigas) =>
            antigas.map((m) => (m.id === missaoId ? revertida : m)),
          );
        } else {
          setMissoes((antigas) =>
            antigas.map((m) =>
              m.id === missaoId
                ? {
                    ...m,
                    status: "undone",
                    steps: m.steps.map((s) =>
                      s.undo_status === "available"
                        ? { ...s, status: "undone", undo_status: "undone" }
                        : s,
                    ),
                  }
                : m,
            ),
          );
        }
        window.dispatchEvent(
          new CustomEvent("maestro:data-mutated", {
            detail: { missionId: missaoId, action: "undo" },
          }),
        );
      } catch (err) {
        showApiError(err);
      } finally {
        setDesfazendoMissaoId(null);
      }
    },
    [desfazendoMissaoId],
  );

  useEffect(() => {
    function aoPressionarAtalho(e: KeyboardEvent) {
      if (e.defaultPrevented || e.isComposing || e.repeat) return;
      if (e.altKey && (e.key === "m" || e.key === "M")) {
        const atual = document.activeElement;
        const camada = atual?.closest('[role="dialog"], [role="alertdialog"], [role="menu"]');
        if (camada && camada !== entrada.current?.closest('[role="dialog"]')) return;
        e.preventDefault();
        if (!aberto) {
          // Alt+M abre texto mesmo partindo do microfone. Guarde o botão lógico,
          // pois o nó original sai do DOM enquanto o painel está aberto.
          origem.current =
            atual && atual === abrirVoz.current
              ? "microfone"
              : atual instanceof HTMLElement && atual !== document.body
                ? atual
                : "texto";
        }
        if (aberto) minimizarPainel();
        else setAberto(true);
      }
    }
    window.addEventListener("keydown", aoPressionarAtalho);
    return () => window.removeEventListener("keydown", aoPressionarAtalho);
  }, [aberto, minimizarPainel]);

  const reproduzirRespostaDaMissao = useCallback(
    async (missao: MissaoResumida) => {
      if (falandoMissaoId === missao.id) {
        pararAudioAtual();
        return;
      }
      const emCache = audiosCacheRef.current.get(missao.id);
      if (emCache) {
        await tocarAudio(missao.id, emCache);
        return;
      }
      if (!missao.final_summary) return;
      const sessaoDaAmostra = sessaoAudio.current;
      setSintetizandoMissaoId(missao.id);
      try {
        const resBruto = await apiClient.post<
          | { audio_base64: string; mime_type: string; voice_name: string }
          | { data: { audio_base64: string; mime_type: string; voice_name: string } }
        >("/api/v1/ai/maestro/tts", {
          mission_id: missao.id,
          voice_name: vozPreferida,
        });
        const res = desembrulharEnvelopeApi(resBruto);
        if (res?.audio_base64) {
          const item: AudioEmCache = {
            base64: res.audio_base64,
            mimeType: res.mime_type || "audio/mpeg",
            voiceName: res.voice_name || vozPreferida,
          };
          audiosCacheRef.current.set(missao.id, item);
          if (sessaoDaAmostra === sessaoAudio.current) await tocarAudio(missao.id, item);
        }
      } catch (err) {
        showApiError(err);
      } finally {
        setSintetizandoMissaoId(null);
      }
    },
    [falandoMissaoId, pararAudioAtual, tocarAudio, vozPreferida],
  );

  const alternarModoConversaPorVoz = useCallback(async () => {
    if (modoConversaVoz) {
      desligarVoz();
      return;
    }
    setModoConversaVoz(true);
    pararAudioAtual();
    if (!(await capturaVoz.startRecording({ autoStopOnSilence: true }))) {
      setModoConversaVoz(false);
    }
  }, [capturaVoz, desligarVoz, modoConversaVoz, pararAudioAtual]);

  const abrirDiretoPorVoz = useCallback(async () => {
    origem.current = "voz";
    setAberto(true);
    pararAudioAtual();
    await capturaVoz.startRecording({ autoStopOnSilence: true });
  }, [capturaVoz, pararAudioAtual]);

  // Na própria tela do Console do Maestro não exibimos o balão duplicado
  if (!noCliente || pathname?.startsWith("/app/ai/maestro")) {
    return null;
  }

  const emAtividade =
    enviando || capturaVoz.isRecording || capturaVoz.isTranscribing || falandoMissaoId !== null;

  const urlConsole = sessionId
    ? `/app/ai/maestro?session=${encodeURIComponent(sessionId)}`
    : "/app/ai/maestro";

  return createPortal(
    <>
      {!aberto ? (
        <div
          data-testid="maestro-floating-trigger-group"
          onBlur={(evento) => {
            // A mudança de portal pode remover o grupo antes do aviso da barra.
            // Só esqueça o botão quando o foco realmente sair do grupo montado.
            const grupo = evento.currentTarget;
            queueMicrotask(() => {
              if (
                grupo.isConnected &&
                !grupo.contains(document.activeElement) &&
                (origem.current === "texto" || origem.current === "microfone")
              ) {
                origem.current = null;
              }
            });
          }}
          className={cn(
            "flex items-center rounded-full border border-primary/25 bg-primary text-primary-foreground transition-[transform,box-shadow,background-color] duration-fast ease-out active:scale-[0.98]",
            topo
              ? "shadow-xs hover:bg-primary/90"
              : "fixed right-4 bottom-[calc(max(var(--rodape-ocupado,0px),3.5rem)+0.75rem)] z-40 shadow-lg hover:scale-[1.02] hover:shadow-xl sm:right-20 sm:bottom-[calc(var(--rodape-ocupado,0px)+1.25rem)]",
          )}
        >
          <button
            type="button"
            data-testid="maestro-floating-open"
            ref={abrirTexto}
            onFocus={() => {
              origem.current = "texto";
            }}
            onClick={() => {
              origem.current = "texto";
              setAberto(true);
            }}
            aria-label={t("Falar com o Maestro")}
            className={cn(
              "flex items-center rounded-l-full font-semibold focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring",
              topo ? "h-9 gap-1.5 pr-2.5 pl-3 text-[13px]" : "gap-2 py-2.5 pr-3 pl-4 text-sm",
            )}
          >
            <span className="relative flex h-5 w-5 items-center justify-center">
              <Sparkle size={18} weight="fill" aria-hidden />
              {emAtividade ? (
                <span
                  className="absolute -top-0.5 -right-0.5 h-2.5 w-2.5 animate-ping rounded-full bg-background"
                  aria-hidden
                />
              ) : null}
            </span>
            {!topo && <span className="hidden sm:inline">{t("Falar com o Maestro")}</span>}
            <span className={topo ? undefined : "sm:hidden"}>{t("Maestro")}</span>
          </button>

          <span className="h-5 w-px bg-primary-foreground/25" aria-hidden />

          <button
            type="button"
            data-testid="maestro-floating-mic"
            ref={abrirVoz}
            onFocus={() => {
              origem.current = "microfone";
            }}
            onClick={() => {
              void abrirDiretoPorVoz();
            }}
            title={t("Falar por voz com o Maestro")}
            aria-label={t("Falar por voz com o Maestro")}
            className={cn(
              "flex items-center justify-center rounded-r-full hover:bg-primary-foreground/10 focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring",
              topo ? "size-9" : "py-2.5 pr-3.5 pl-2.5",
            )}
          >
            <Microphone size={17} weight="fill" aria-hidden />
          </button>
        </div>
      ) : (
        <section
          role="dialog"
          onKeyDown={(evento) => {
            if (
              evento.key !== "Escape" ||
              evento.defaultPrevented ||
              evento.nativeEvent.isComposing ||
              !(evento.target instanceof Element)
            ) return;
            // Um menu ou diálogo sobreposto precisa consumir seu próprio Escape.
            const camada = evento.target.closest(
              '[role="dialog"], [role="alertdialog"], [role="menu"], [role="listbox"], [aria-expanded="true"]',
            );
            if (camada !== evento.currentTarget || evento.currentTarget.closest('[aria-hidden="true"], [inert]')) return;
            if (capturaVoz.isRecording || capturaVoz.isTranscribing) return;
            evento.preventDefault();
            evento.stopPropagation();
            minimizarPainel();
          }}
          aria-label={t("Maestro — Orquestrador Geral")}
          data-testid="maestro-floating-panel"
          className="ds-surge fixed right-3 bottom-[calc(max(var(--rodape-ocupado,0px),3.5rem)+0.75rem)] z-50 flex max-h-[min(640px,calc(100dvh-var(--faixas-de-cima,0px)-max(var(--rodape-ocupado,0px),3.5rem)-1.5rem))] w-[calc(100vw-1.5rem)] flex-col overflow-hidden rounded-2xl border border-border/90 bg-surface text-text shadow-xl sm:right-20 sm:bottom-[calc(var(--rodape-ocupado,0px)+1.25rem)] sm:max-h-[min(640px,calc(100dvh-var(--faixas-de-cima,0px)-var(--rodape-ocupado,0px)-2.5rem))] sm:w-[440px]"
        >
          {/* Cabeçalho Executivo */}
          <div className="flex items-center justify-between gap-2 border-b border-border/80 bg-surface-elevated/70 px-4 py-3">
            <div className="flex min-w-0 items-center gap-2.5">
              <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-xl bg-primary text-primary-foreground shadow-xs">
                <Sparkle size={17} weight="fill" aria-hidden />
              </span>
              <div className="min-w-0">
                <p className="truncate text-sm font-semibold leading-tight text-text">
                  {t("Maestro — Orquestrador Geral")}
                </p>
                <p className="text-[11px] leading-snug text-text-muted">
                  {t("Memória contínua · 8 especialistas ativos")}
                </p>
              </div>
            </div>

            <div className="flex shrink-0 items-center gap-1">
              <Button
                type="button"
                size="sm"
                variant={modoConversaVoz ? "default" : "ghost"}
                className="h-7 w-7 p-0"
                title={
                  modoConversaVoz
                    ? t("Encerrar conversa por voz")
                    : t("Conversar por voz (Chirp 3: HD)")
                }
                aria-label={
                  modoConversaVoz
                    ? t("Encerrar conversa por voz")
                    : t("Conversar por voz (Chirp 3: HD)")
                }
                onClick={() => {
                  void alternarModoConversaPorVoz();
                }}
              >
                <Waveform size={15} weight={modoConversaVoz ? "bold" : "regular"} aria-hidden />
              </Button>

              <Button
                type="button"
                size="sm"
                variant="ghost"
                className="h-7 w-7 p-0"
                title={t("Nova conversa")}
                aria-label={t("Nova conversa")}
                onClick={() => {
                  void iniciarNovaConversa();
                }}
              >
                <Plus size={15} aria-hidden />
              </Button>

              <Button
                asChild
                size="sm"
                variant="ghost"
                className="h-7 w-7 p-0"
                title={t("Abrir Console completo")}
                aria-label={t("Abrir Console completo")}
              >
                <Link href={urlConsole}>
                  <ArrowsOutSimple size={15} aria-hidden />
                </Link>
              </Button>

              <Button
                type="button"
                size="sm"
                variant="ghost"
                className="h-7 w-7 p-0"
                title={t("Minimizar assistente")}
                aria-label={t("Minimizar assistente")}
                ref={minimizar}
                onClick={minimizarPainel}
              >
                <X size={16} aria-hidden />
              </Button>
            </div>
          </div>

          {/* Faixa automática de contexto da tela aberta */}
          {contextoDaTela.temEntidadeAncorada ? (
            <div className="flex items-center gap-1.5 border-b bg-primary/5 px-4 py-1.5 text-[11px] font-medium text-primary">
              <span className="h-1.5 w-1.5 rounded-full bg-primary" aria-hidden />
              <span className="truncate">
                {t("Contexto desta tela conectado automaticamente")}
              </span>
            </div>
          ) : null}

          {/* Barra viva de Voz (Ouvindo / Transcrevendo / Maestro falando) */}
          {capturaVoz.isRecording || capturaVoz.isTranscribing || falandoMissaoId ? (
            <div className="flex items-center justify-between gap-2 border-b bg-primary/10 px-3.5 py-2 text-xs">
              {capturaVoz.isRecording ? (
                <>
                  <div className="flex min-w-0 flex-1 items-center gap-2">
                    <span className="h-2 w-2 shrink-0 animate-pulse rounded-full bg-destructive" />
                    <span className="truncate font-medium">{t("Ouvindo você...")}</span>
                    <span className="text-muted-foreground tabular-nums">
                      {formatarSegundosCurto(capturaVoz.elapsedSeconds)}
                    </span>
                    <div className="h-1.5 w-14 overflow-hidden rounded-full bg-background/70">
                      <div
                        className="h-full bg-primary transition-[width] duration-75 ease-out"
                        style={{ width: `${Math.max(8, capturaVoz.audioLevel)}%` }}
                      />
                    </div>
                  </div>
                  <div className="flex items-center gap-1">
                    <Button
                      type="button"
                      size="sm"
                      variant="ghost"
                      className="h-6 px-2 text-[11px] text-destructive"
                      aria-label={t("Cancelar")}
                      onClick={() => capturaVoz.cancelRecording()}
                    >
                      <Trash size={13} aria-hidden />
                    </Button>
                    <Button
                      type="button"
                      size="sm"
                      variant="default"
                      className="h-6 px-2.5 text-[11px]"
                      onClick={() => {
                        void capturaVoz.stopRecording();
                      }}
                    >
                      {t("Enviar agora")}
                    </Button>
                  </div>
                </>
              ) : capturaVoz.isTranscribing ? (
                <div className="flex items-center gap-2 font-medium text-primary">
                  <CircleNotch size={14} className="animate-spin" aria-hidden />
                  <span>{t("Transcrevendo e executando com os especialistas...")}</span>
                </div>
              ) : (
                <>
                  <div className="flex min-w-0 items-center gap-2 font-medium text-primary">
                    <Waveform size={15} className="animate-pulse" aria-hidden />
                    <span className="truncate">
                      {t("Maestro falando")} · {vozPreferida}
                    </span>
                  </div>
                  <div className="flex items-center gap-1">
                    <Button
                      type="button"
                      size="sm"
                      variant="secondary"
                      className="h-6 px-2 text-[11px]"
                      onClick={() => {
                        pararAudioAtual();
                        void capturaVoz.startRecording({ autoStopOnSilence: true });
                      }}
                    >
                      {t("Interromper e falar")}
                    </Button>
                    <Button
                      type="button"
                      size="sm"
                      variant="ghost"
                      className="h-6 px-2 text-[11px]"
                      onClick={pararAudioAtual}
                    >
                      {t("Silenciar")}
                    </Button>
                  </div>
                </>
              )}
            </div>
          ) : null}

          {/* Corpo da conversa contínua */}
          <div className="flex-1 space-y-3 overflow-y-auto px-3.5 py-3">
            {missoes.length === 0 ? (
              <div className="space-y-3 py-2">
                <p className="rounded-xl border border-border/70 bg-muted/40 p-3 text-xs leading-relaxed text-muted-foreground">
                  {t(
                    "Sou o Maestro, orquestrador geral da sua empresa. Consultas eu respondo na hora; tarefas e execuções eu delego aos especialistas.",
                  )}
                </p>

                <div className="space-y-1.5">
                  {[
                    t("Resuma os negócios abertos e prioridades de hoje"),
                    t("Quais tarefas e retornos estão pendentes?"),
                    t("Como está o financeiro desta semana?"),
                    ...(obterSugestaoDaTelaAtual(pathname)
                      ? [t(obterSugestaoDaTelaAtual(pathname)!)]
                      : []),
                  ].map((sugestao) => (
                    <button
                      key={sugestao}
                      type="button"
                      disabled={enviando}
                      onClick={() => {
                        void enviarPedido(sugestao, "text");
                      }}
                      className="w-full rounded-xl border border-border/80 bg-background px-3 py-2 text-left text-xs font-medium text-foreground transition-colors hover:border-primary/40 hover:bg-accent-soft/25 disabled:opacity-50"
                    >
                      {sugestao}
                    </button>
                  ))}
                </div>
              </div>
            ) : (
              missoes.map((missao) => {
                const passosPendentesConfirmacao = missao.steps.filter(
                  (s) => s.status === "awaiting_confirmation",
                );
                const estaExecutando =
                  missao.status === "queued" ||
                  missao.status === "planning" ||
                  missao.status === "running" ||
                  missao.status === "reviewing";

                return (
                  <div key={missao.id} className="space-y-2">
                    {/* Bolha do pedido do usuário */}
                    <div className="flex justify-end">
                      <div className="max-w-[85%] rounded-2xl rounded-br-sm bg-primary px-3 py-2 text-xs text-primary-foreground shadow-2xs">
                        {missao.raw_text}
                      </div>
                    </div>

                    {/* Resposta do Maestro */}
                    <div className="flex justify-start">
                      <div className="w-full max-w-[92%] space-y-2 rounded-2xl rounded-bl-sm border border-border bg-muted/35 p-3 text-xs">
                        {estaExecutando ? (
                          <div className="flex items-center gap-2 font-medium text-primary">
                            <CircleNotch size={14} className="animate-spin" aria-hidden />
                            <span>
                              {missao.steps.length === 0 &&
                              ehConsultaRapidaNoCliente(missao.raw_text)
                                ? t("Consultando dados agora...")
                                : t("Acionando especialistas...")}
                            </span>
                          </div>
                        ) : missao.status === "failed" ? (
                          <div className="flex items-start gap-2 text-destructive">
                            <Warning size={15} className="mt-0.5 shrink-0" aria-hidden />
                            <span>{missao.error_message || t("Falha na execução")}</span>
                          </div>
                        ) : (
                          <div className="space-y-2">
                            {missao.steps.length > 0 ? (
                              <div className="flex flex-wrap items-center gap-1 text-[11px] text-muted-foreground">
                                <span className="font-medium text-foreground">
                                  {t("Especialistas na missão:")}
                                </span>
                                {[
                                  ...new Set(
                                    missao.steps.flatMap((st) => [
                                      st.specialist_key,
                                      ...(st.peer_specialists ?? []),
                                    ]),
                                  ),
                                ]
                                  .filter(Boolean)
                                  .map((espKey) => (
                                    <span
                                      key={espKey}
                                      className="rounded-md border border-border/80 bg-background/80 px-1.5 py-0.5 font-medium text-foreground"
                                    >
                                      {t(rotuloCurtoEspecialista(espKey))}
                                    </span>
                                  ))}
                              </div>
                            ) : null}
                            <p className="whitespace-pre-wrap leading-relaxed text-foreground">
                              {missao.final_summary || t("Concluído")}
                            </p>
                          </div>
                        )}

                        {/* Confirmação de risco crítico direto no balão */}
                        {passosPendentesConfirmacao.map((passo) => (
                          <div
                            key={passo.id}
                            className="space-y-2 rounded-xl border border-warning/40 bg-warning-bg p-2.5"
                          >
                            <p className="font-semibold text-warning-fg">
                              {t("Aguardando sua confirmação")}: {passo.title}
                            </p>
                            {passo.confirmation_preview ? (
                              <p className="text-xs text-text-muted">
                                {passo.confirmation_preview}
                              </p>
                            ) : null}
                            <Button
                              type="button"
                              size="sm"
                              className="h-7 gap-1.5 text-xs"
                              disabled={confirmandoStepId === passo.id}
                              onClick={() => {
                                void confirmarPassoCritico(missao.id, passo.id);
                              }}
                            >
                              {confirmandoStepId === passo.id ? (
                                <CircleNotch size={13} className="animate-spin" aria-hidden />
                              ) : (
                                <Check size={13} weight="bold" aria-hidden />
                              )}
                              {t("Confirmar e executar")}
                            </Button>
                          </div>
                        ))}

                        {/* Rodapé da resposta: Ouvir áudio + Desfazer ação */}
                        {missao.final_summary && !missao.id.startsWith("temp-") ? (
                          <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
                            <button
                              type="button"
                              disabled={sintetizandoMissaoId === missao.id}
                              onClick={() => {
                                void reproduzirRespostaDaMissao(missao);
                              }}
                              className="inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 text-[11px] font-medium text-primary hover:bg-primary/10 disabled:opacity-50"
                            >
                              {sintetizandoMissaoId === missao.id ? (
                                <CircleNotch size={12} className="animate-spin" aria-hidden />
                              ) : falandoMissaoId === missao.id ? (
                                <Pause size={12} weight="fill" aria-hidden />
                              ) : (
                                <Play size={12} weight="fill" aria-hidden />
                              )}
                              {falandoMissaoId === missao.id
                                ? t("Parar áudio")
                                : t("Ouvir resposta")}
                            </button>

                            {missao.steps.some((s) => s.undo_status === "available") ? (
                              <button
                                type="button"
                                data-testid={`maestro-floating-undo-${missao.id}`}
                                disabled={desfazendoMissaoId === missao.id}
                                onClick={() => {
                                  void desfazerMissao(missao.id);
                                }}
                                className="inline-flex items-center gap-1 rounded-md border border-border/80 bg-background px-2 py-0.5 text-[11px] font-medium text-muted-foreground transition-colors hover:border-destructive/40 hover:text-destructive disabled:opacity-50"
                              >
                                {desfazendoMissaoId === missao.id ? (
                                  <CircleNotch size={11} className="animate-spin" aria-hidden />
                                ) : null}
                                {t("Desfazer ação")}
                              </button>
                            ) : missao.status === "undone" ||
                              (missao.steps.length > 0 &&
                                missao.steps.every((s) => s.undo_status === "undone")) ? (
                              <span className="rounded-md bg-muted px-2 py-0.5 text-[11px] font-medium text-muted-foreground">
                                {t("Ação desfeita")}
                              </span>
                            ) : null}
                          </div>
                        ) : null}
                      </div>
                    </div>
                  </div>
                );
              })
            )}
            <div ref={fimDaListaRef} />
          </div>

          {/* Rodapé de entrada (Texto + Voz) */}
          <form
            onSubmit={(e) => {
              e.preventDefault();
              void enviarPedido(rascunho, "text");
            }}
            className="border-t bg-background p-3"
          >
            <textarea
              ref={entrada}
              rows={2}
              aria-label={t("Falar com o Maestro")}
              value={rascunho}
              onChange={(e) => setRascunho(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter" && !e.shiftKey) {
                  e.preventDefault();
                  void enviarPedido(rascunho, "text");
                }
              }}
              placeholder={t("Peça qualquer coisa ao Maestro... (Enter envia)")}
              disabled={enviando || capturaVoz.isRecording}
              className="w-full resize-none rounded-xl border border-input bg-card px-3 py-2 text-xs leading-relaxed placeholder:text-muted-foreground focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-60"
            />

            <div className="mt-2 flex items-center justify-between gap-2">
              <button
                type="button"
                aria-pressed={responderComVoz || modoConversaVoz}
                onClick={() => {
                  if (responderComVoz || modoConversaVoz) desligarVoz();
                  else setResponderComVoz(true);
                }}
                className={cn(
                  "inline-flex items-center gap-1.5 rounded-lg px-2 py-1 text-[11px] font-medium transition-colors",
                  responderComVoz || modoConversaVoz
                    ? "bg-primary/10 text-primary"
                    : "bg-muted text-muted-foreground hover:text-foreground",
                )}
              >
                <Waveform size={13} aria-hidden />
                {responderComVoz || modoConversaVoz ? t("Voz ligada") : t("Só texto")}
              </button>

              <div className="flex items-center gap-1.5">
                <Button
                  type="button"
                  size="sm"
                  variant={capturaVoz.isRecording ? "destructive" : "outline"}
                  className="h-8 gap-1.5 px-2.5 text-xs"
                  disabled={enviando || capturaVoz.isTranscribing}
                  aria-label={t("Gravar pedido por voz")}
                  onClick={() => {
                    if (capturaVoz.isRecording) {
                      void capturaVoz.stopRecording();
                    } else {
                      pararAudioAtual();
                      void capturaVoz.startRecording({ autoStopOnSilence: true });
                    }
                  }}
                >
                  <Microphone size={14} weight="fill" aria-hidden />
                  {t("Voz")}
                </Button>

                <Button
                  type="submit"
                  size="sm"
                  className="h-8 gap-1.5 px-3 text-xs"
                  disabled={enviando || !rascunho.trim()}
                  aria-label={t("Enviar pedido")}
                >
                  {enviando ? (
                    <CircleNotch size={14} className="animate-spin" aria-hidden />
                  ) : (
                    <PaperPlaneTilt size={14} weight="fill" aria-hidden />
                  )}
                  {t("Enviar pedido")}
                </Button>
              </div>
            </div>
          </form>
        </section>
      )}
    </>,
    topo ?? document.body,
  );
}
