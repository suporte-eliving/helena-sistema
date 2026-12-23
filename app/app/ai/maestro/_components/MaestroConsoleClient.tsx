"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { toast } from "sonner";

import { showApiError } from "@/components/feedback/ApiErrorToast";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import { useTagDeIdioma } from "@/hooks/i18n/useLocaleDeData";
import { useT } from "@/hooks/i18n/useT";
import { useVoiceCapture } from "@/hooks/useVoiceCapture";
import { apiClient } from "@/lib/api/client";
import type { Database, Json } from "@/lib/database.types";
import {
  Archive,
  ArrowBendUpLeft,
  ArrowsClockwise,
  ArrowSquareOut,
  BellSlash,
  BookOpen,
  Brain,
  Buildings,
  CaretDown,
  CaretUp,
  ChatsCircle,
  Check,
  CheckCircle,
  CircleNotch,
  Clock,
  FlowArrow,
  GoogleLogo,
  Key,
  Microphone,
  MicrophoneSlash,
  PaperPlaneTilt,
  Pause,
  Play,
  Plus,
  Robot,
  ShieldCheck,
  Sparkle,
  Trash,
  UserCircle,
  Warning,
  Waveform,
  X,
  XCircle,
} from "@/lib/ui/icons";
import { cn } from "@/lib/utils";

type MissionRow = Database["public"]["Tables"]["maestro_missions"]["Row"];
type MissionStepRow = Database["public"]["Tables"]["maestro_mission_steps"]["Row"];

export type MaestroMissionWithSteps = MissionRow & {
  steps: MissionStepRow[];
};

export type MaestroSessionItem = Database["public"]["Tables"]["maestro_sessions"]["Row"];
export type MaestroOperatorMemoryItem =
  Database["public"]["Tables"]["maestro_operator_memories"]["Row"];

export interface MaestroSquadAgentItem {
  id: string;
  name: string;
  description: string | null;
  model: string | null;
  is_active: boolean;
  published_version_id: string | null;
  paused_at: string | null;
  archived_at: string | null;
  config: Record<string, unknown> | null;
  updated_at: string;
  versao_publicada?: {
    id: string;
    version_number: number;
    provider: string;
    model: string;
    credential_id: string | null;
    status: string;
  } | null;
}

export interface MaestroOpenAiCredentialItem {
  id: string;
  label: string;
  provider: string;
  api_key_last4: string | null;
  validated_at: string | null;
}

export interface MaestroSpecialistCatalogItem {
  key: string;
  name: string;
  description: string;
}

export interface MaestroInitialVoiceSnapshot {
  voice_name?: string;
  speaking_rate?: number;
  auto_listen?: boolean;
  always_speak?: boolean;
  has_google_key?: boolean;
  google_key_label?: string | null;
  google_key_last4?: string | null;
  google_key_validated?: boolean;
  has_openai_fallback?: boolean;
}

interface ChirpVoiceCatalogItem {
  id: string;
  fullVoiceName: string;
  label: string;
  gender: "female" | "male";
  description: string;
}

interface VoiceConfigApiResponse {
  voice_name: string;
  speaking_rate: number;
  auto_listen: boolean;
  always_speak: boolean;
  has_google_key: boolean;
  google_credential_id: string | null;
  google_key_label: string | null;
  google_key_last4: string | null;
  google_key_validated: boolean;
  has_openai_fallback: boolean;
  active_engine_preview:
    | "google_chirp3_hd"
    | "openai_tts_fallback"
    | "elevenlabs_fallback"
    | "none";
  voices: ChirpVoiceCatalogItem[];
}

interface OrgMemoryEntryItem {
  id: string;
  title: string;
  body: string;
  source: string;
  validUntil?: string | null;
  valid_until?: string | null;
}

interface MemoryApiResponse {
  active_session: MaestroSessionItem | null;
  sessions: MaestroSessionItem[];
  operator_memories: MaestroOperatorMemoryItem[];
  org_policy_document: string | null;
  org_policy_version: number | null;
  org_memory_entries: OrgMemoryEntryItem[];
}

type OperatorMemoryCategory =
  | "preferencia"
  | "rotina"
  | "apelido_atalho"
  | "contexto_pessoal";

interface MaestroConsoleClientProps {
  initialMissions: MaestroMissionWithSteps[];
  initialSquadAgents: MaestroSquadAgentItem[];
  initialCredentials: MaestroOpenAiCredentialItem[];
  specialistCatalog: MaestroSpecialistCatalogItem[];
  defaultProvider: string;
  defaultModel: string;
  canManageSquad: boolean;
  canManageOrgMemory?: boolean;
  initialSelectedMissionId: string | null;
  initialPrompt?: string;
  initialActiveContext?: Record<string, string>;
  initialActiveSession?: MaestroSessionItem | null;
  initialSessions?: MaestroSessionItem[];
  initialOperatorMemories?: MaestroOperatorMemoryItem[];
  initialVoiceSnapshot?: MaestroInitialVoiceSnapshot;
}

const DEFAULT_CHIRP_VOICES: ChirpVoiceCatalogItem[] = [
  {
    id: "Kore",
    fullVoiceName: "pt-BR-Chirp3-HD-Kore",
    label: "Kore",
    gender: "female",
    description: "",
  },
  {
    id: "Charon",
    fullVoiceName: "pt-BR-Chirp3-HD-Charon",
    label: "Charon",
    gender: "male",
    description: "",
  },
  {
    id: "Aoede",
    fullVoiceName: "pt-BR-Chirp3-HD-Aoede",
    label: "Aoede",
    gender: "female",
    description: "",
  },
  {
    id: "Fenrir",
    fullVoiceName: "pt-BR-Chirp3-HD-Fenrir",
    label: "Fenrir",
    gender: "male",
    description: "",
  },
  {
    id: "Orus",
    fullVoiceName: "pt-BR-Chirp3-HD-Orus",
    label: "Orus",
    gender: "male",
    description: "",
  },
  {
    id: "Leda",
    fullVoiceName: "pt-BR-Chirp3-HD-Leda",
    label: "Leda",
    gender: "female",
    description: "",
  },
  {
    id: "Puck",
    fullVoiceName: "pt-BR-Chirp3-HD-Puck",
    label: "Puck",
    gender: "male",
    description: "",
  },
  {
    id: "Zephyr",
    fullVoiceName: "pt-BR-Chirp3-HD-Zephyr",
    label: "Zephyr",
    gender: "female",
    description: "",
  },
];

const SPEAKING_RATE_OPTIONS = [0.9, 1.0, 1.1, 1.2] as const;

const ACTIVE_MISSION_STATUSES = new Set([
  "queued",
  "planning",
  "running",
  "reviewing",
]);

const UUID_REGEX =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

interface ParsedToolCall {
  name: string;
  status: string;
  summary: string | null;
}

function extrairRecibosDeFerramentas(raw: Json): ParsedToolCall[] {
  if (!Array.isArray(raw)) return [];
  const items: ParsedToolCall[] = [];
  for (const entry of raw) {
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) continue;
    const obj = entry as Record<string, unknown>;
    const name =
      typeof obj.tool === "string"
        ? obj.tool
        : typeof obj.name === "string"
          ? obj.name
          : typeof obj.tool_name === "string"
            ? obj.tool_name
            : "mcp_tool";
    const status =
      typeof obj.status === "string"
        ? obj.status
        : obj.ok === false || obj.error || obj.error_message
          ? "failed"
          : "ok";
    const summary =
      typeof obj.summary === "string"
        ? obj.summary
        : typeof obj.message === "string"
          ? obj.message
          : typeof obj.error_message === "string"
            ? obj.error_message
            : typeof obj.error === "string"
              ? obj.error
              : null;
    items.push({ name, status, summary });
  }
  return items;
}

interface ParsedInspectorVerdict {
  hasVerdict: boolean;
  approved: boolean | null;
  summary: string | null;
  issues: string[];
}

function extrairVereditoDoInspetor(raw: Json): ParsedInspectorVerdict {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return { hasVerdict: false, approved: null, summary: null, issues: [] };
  }
  const obj = raw as Record<string, unknown>;
  const keys = Object.keys(obj);
  if (keys.length === 0) {
    return { hasVerdict: false, approved: null, summary: null, issues: [] };
  }
  const approved =
    typeof obj.approved === "boolean"
      ? obj.approved
      : typeof obj.passed === "boolean"
        ? obj.passed
        : obj.status === "approved" || obj.verdict === "approved"
          ? true
          : obj.status === "rejected" || obj.verdict === "rejected"
            ? false
            : null;

  const summary =
    typeof obj.executive_summary === "string"
      ? obj.executive_summary
      : typeof obj.summary === "string"
        ? obj.summary
        : typeof obj.feedback === "string"
          ? obj.feedback
          : typeof obj.reason === "string"
            ? obj.reason
            : null;

  const rawIssues = Array.isArray(obj.discrepancies)
    ? obj.discrepancies
    : Array.isArray(obj.issues)
      ? obj.issues
      : Array.isArray(obj.warnings)
        ? obj.warnings
        : [];
  const issues = rawIssues
    .map((item) => (typeof item === "string" ? item : null))
    .filter((item): item is string => Boolean(item));

  return {
    hasVerdict: approved !== null || Boolean(summary) || issues.length > 0,
    approved,
    summary,
    issues,
  };
}

function formatarSegundos(segundos: number): string {
  return `${Math.floor(segundos / 60)}:${String(segundos % 60).padStart(2, "0")}`;
}

function extrairPapelDoAgente(agent: MaestroSquadAgentItem): string {
  const specialistKey = agent.config?.maestro_specialist_key;
  if (typeof specialistKey === "string" && specialistKey.trim().length > 0) {
    return specialistKey.trim();
  }
  const role = agent.config?.maestro_role;
  return typeof role === "string" ? role : "";
}

interface RetornoMissaoNormalizado {
  mission: MaestroMissionWithSteps | null;
  sessionId: string | null;
  voiceAudioBase64: string | null;
  voiceMimeType: string | null;
  voiceNameUsed: string | null;
}

function extrairRetornoDeMissao(payload: unknown): RetornoMissaoNormalizado {
  if (!payload || typeof payload !== "object") {
    return {
      mission: null,
      sessionId: null,
      voiceAudioBase64: null,
      voiceMimeType: null,
      voiceNameUsed: null,
    };
  }
  const obj = payload as Record<string, unknown>;
  let mission: MaestroMissionWithSteps | null = null;
  if (obj.mission && typeof obj.mission === "object") {
    const inner = obj.mission as Record<string, unknown>;
    if (typeof inner.id === "string") {
      mission = {
        ...(inner as unknown as MissionRow),
        steps: Array.isArray(inner.steps) ? (inner.steps as MissionStepRow[]) : [],
      };
    }
  } else if (typeof obj.id === "string" && typeof obj.raw_text === "string") {
    mission = {
      ...(obj as unknown as MissionRow),
      steps: Array.isArray(obj.steps) ? (obj.steps as MissionStepRow[]) : [],
    };
  }

  const sessionId =
    typeof obj.session_id === "string"
      ? obj.session_id
      : mission && typeof mission.session_id === "string"
        ? mission.session_id
        : null;

  const voiceAudioBase64 =
    typeof obj.voice_audio_base64 === "string" && obj.voice_audio_base64.length > 0
      ? obj.voice_audio_base64
      : null;

  const voiceMimeType =
    typeof obj.voice_mime_type === "string" && obj.voice_mime_type.length > 0
      ? obj.voice_mime_type
      : null;

  const voiceNameUsed =
    typeof obj.voice_name_used === "string" && obj.voice_name_used.length > 0
      ? obj.voice_name_used
      : null;

  return {
    mission,
    sessionId,
    voiceAudioBase64,
    voiceMimeType,
    voiceNameUsed,
  };
}

const ISO_TIMESTAMP_REGEX = /^\d{4}-\d{2}-\d{2}T/;

function ehChaveTecnicaDeContexto(chave: string): boolean {
  const normalizada = chave.trim().toLowerCase();
  if (!normalizada) return true;
  if (
    normalizada === "pathname" ||
    normalizada === "updated_at" ||
    normalizada === "created_at" ||
    normalizada === "timestamp"
  ) {
    return true;
  }
  return normalizada.endsWith("_at") || normalizada.endsWith("_id");
}

interface ChipDeContexto {
  id: string;
  key: string;
  value: string;
  removable: boolean;
}

function coletarChipsDeWorkingContext(
  workingContext: Json | null | undefined,
  activeContext: Record<string, string>,
): ChipDeContexto[] {
  const chips: ChipDeContexto[] = [];
  const vistos = new Set<string>();

  for (const [k, v] of Object.entries(activeContext)) {
    const val = v?.trim() ?? "";
    if (!val || k === "pathname" || ISO_TIMESTAMP_REGEX.test(val)) continue;
    const assinatura = `${k}:${val}`;
    vistos.add(assinatura);
    chips.push({
      id: `local-${assinatura}`,
      key: k,
      value: val.length > 26 ? `${val.slice(0, 8)}…${val.slice(-4)}` : val,
      removable: true,
    });
  }

  if (workingContext && typeof workingContext === "object" && !Array.isArray(workingContext)) {
    const wc = workingContext as Record<string, unknown>;
    for (const [k, rawVal] of Object.entries(wc)) {
      if (ehChaveTecnicaDeContexto(k)) continue;
      if (typeof rawVal === "string" && rawVal.trim().length > 0) {
        const val = rawVal.trim();
        if (ISO_TIMESTAMP_REGEX.test(val)) continue;
        const assinatura = `${k}:${val}`;
        if (vistos.has(assinatura)) continue;
        vistos.add(assinatura);
        chips.push({
          id: `wc-${assinatura}`,
          key: k,
          value:
            UUID_REGEX.test(val) && val.length > 20
              ? `${val.slice(0, 8)}…${val.slice(-4)}`
              : val.slice(0, 48),
          removable: false,
        });
      } else if (Array.isArray(rawVal)) {
        for (const item of rawVal.slice(0, 8)) {
          if (typeof item === "string" && item.trim().length > 0) {
            const val = item.trim();
            if (ISO_TIMESTAMP_REGEX.test(val)) continue;
            const assinatura = `${k}:${val}`;
            if (vistos.has(assinatura)) continue;
            vistos.add(assinatura);
            chips.push({
              id: `wc-arr-${assinatura}`,
              key: k,
              value: val.slice(0, 48),
              removable: false,
            });
          } else if (item && typeof item === "object" && !Array.isArray(item)) {
            const ent = item as Record<string, unknown>;
            const nome =
              typeof ent.name === "string"
                ? ent.name
                : typeof ent.title === "string"
                  ? ent.title
                  : typeof ent.label === "string"
                    ? ent.label
                    : typeof ent.id === "string"
                      ? `${ent.id.slice(0, 8)}…`
                      : null;
            const tipo =
              typeof ent.type === "string"
                ? ent.type
                : typeof ent.kind === "string"
                  ? ent.kind
                  : k;
            if (nome && !ISO_TIMESTAMP_REGEX.test(nome.trim())) {
              const assinatura = `${tipo}:${nome}`;
              if (vistos.has(assinatura)) continue;
              vistos.add(assinatura);
              chips.push({
                id: `wc-ent-${assinatura}`,
                key: tipo,
                value: nome.slice(0, 48),
                removable: false,
              });
            }
          }
        }
      }
    }
  }

  return chips;
}

function criarUrlDeAudioBase64(base64: string, mimeType: string): {
  src: string;
  revogar: () => void;
} {
  if (typeof window !== "undefined" && typeof window.atob === "function") {
    try {
      const binario = window.atob(base64);
      const bytes = new Uint8Array(binario.length);
      for (let i = 0; i < binario.length; i += 1) {
        bytes[i] = binario.charCodeAt(i);
      }
      const blob = new Blob([bytes], { type: mimeType });
      const blobUrl = URL.createObjectURL(blob);
      return {
        src: blobUrl,
        revogar: () => {
          URL.revokeObjectURL(blobUrl);
        },
      };
    } catch {
      // Fallback para Data URI caso o payload tenha formatação fora do padrão
    }
  }
  return {
    src: `data:${mimeType};base64,${base64}`,
    revogar: () => {},
  };
}

export function MaestroConsoleClient({
  initialMissions,
  initialSquadAgents,
  initialCredentials,
  specialistCatalog,
  defaultProvider,
  defaultModel,
  canManageSquad,
  canManageOrgMemory = false,
  initialSelectedMissionId,
  initialPrompt = "",
  initialActiveContext,
  initialActiveSession = null,
  initialSessions = [],
  initialOperatorMemories = [],
  initialVoiceSnapshot,
}: MaestroConsoleClientProps) {
  const t = useT();
  const tagIdioma = useTagDeIdioma();

  const [missions, setMissions] = useState<MaestroMissionWithSteps[]>(initialMissions);
  const [selectedMissionId, setSelectedMissionId] = useState<string | null>(
    initialSelectedMissionId,
  );
  const [squadAgents, setSquadAgents] = useState<MaestroSquadAgentItem[]>(initialSquadAgents);
  const [credentials, setCredentials] =
    useState<MaestroOpenAiCredentialItem[]>(initialCredentials);

  const credenciaisDoEsquadrao = useMemo(() => {
    const compativeis = credentials.filter(
      (c) => c.provider === "openai" || c.provider === defaultProvider,
    );
    return compativeis.length > 0 ? compativeis : credentials;
  }, [credentials, defaultProvider]);

  const [selectedCredentialId, setSelectedCredentialId] = useState<string>(() => {
    const iniciais = initialCredentials.filter(
      (c) => c.provider === "openai" || c.provider === defaultProvider,
    );
    const base = iniciais.length > 0 ? iniciais : initialCredentials;
    return base.find((c) => c.validated_at)?.id ?? base[0]?.id ?? "";
  });

  // ── Sessão Contínua & Contexto Vivo ───────────────────────────────────────
  const [sessions, setSessions] = useState<MaestroSessionItem[]>(initialSessions);
  const [activeSession, setActiveSession] = useState<MaestroSessionItem | null>(
    initialActiveSession ?? initialSessions[0] ?? null,
  );
  const [activeContext, setActiveContext] = useState<Record<string, string>>(
    () => initialActiveContext ?? {},
  );
  const [isCreatingSession, setIsCreatingSession] = useState(false);

  // ── Painéis Expansíveis (Voz Chirp 3: HD & Memória Contínua) ──────────────
  const [voicePanelOpen, setVoicePanelOpen] = useState(false);
  const [memoryPanelOpen, setMemoryPanelOpen] = useState(false);

  // ── Configuração de Voz Google Chirp 3: HD ────────────────────────────────
  const [voicesCatalog, setVoicesCatalog] =
    useState<ChirpVoiceCatalogItem[]>(DEFAULT_CHIRP_VOICES);
  const [selectedVoice, setSelectedVoice] = useState<string>(
    initialVoiceSnapshot?.voice_name ?? "Kore",
  );
  const [speakingRate, setSpeakingRate] = useState<number>(
    initialVoiceSnapshot?.speaking_rate ?? 1.0,
  );
  const [alwaysSpeak, setAlwaysSpeak] = useState<boolean>(
    initialVoiceSnapshot?.always_speak ?? false,
  );
  const [autoListenPref, setAutoListenPref] = useState<boolean>(
    initialVoiceSnapshot?.auto_listen ?? false,
  );
  const [hasGoogleKey, setHasGoogleKey] = useState<boolean>(
    initialVoiceSnapshot?.has_google_key ??
      initialCredentials.some((c) => c.provider === "google"),
  );
  const [googleKeyLabel, setGoogleKeyLabel] = useState<string | null>(
    initialVoiceSnapshot?.google_key_label ??
      initialCredentials.find((c) => c.provider === "google")?.label ??
      null,
  );
  const [googleKeyLast4, setGoogleKeyLast4] = useState<string | null>(
    initialVoiceSnapshot?.google_key_last4 ??
      initialCredentials.find((c) => c.provider === "google")?.api_key_last4 ??
      null,
  );
  const [hasOpenAiFallback, setHasOpenAiFallback] = useState<boolean>(
    initialVoiceSnapshot?.has_openai_fallback ??
      initialCredentials.some((c) => c.provider === "openai"),
  );
  const [activeEnginePreview, setActiveEnginePreview] = useState<string>(
    initialVoiceSnapshot?.has_google_key
      ? "google_chirp3_hd"
      : initialVoiceSnapshot?.has_openai_fallback
        ? "openai_tts_fallback"
        : "none",
  );
  const [editingGoogleKey, setEditingGoogleKey] = useState(false);
  const [googleApiKeyInput, setGoogleApiKeyInput] = useState("");
  const [isSavingVoiceConfig, setIsSavingVoiceConfig] = useState(false);

  // ── Camadas de Memória (Operador + Institucional) ─────────────────────────
  const [operatorMemories, setOperatorMemories] =
    useState<MaestroOperatorMemoryItem[]>(initialOperatorMemories);
  const [orgPolicyDocument, setOrgPolicyDocument] = useState<string | null>(null);
  const [orgPolicyVersion, setOrgPolicyVersion] = useState<number | null>(null);
  const [orgMemoryEntries, setOrgMemoryEntries] = useState<OrgMemoryEntryItem[]>([]);
  const [isLoadingMemory, setIsLoadingMemory] = useState(false);

  const [newPrefCategory, setNewPrefCategory] =
    useState<OperatorMemoryCategory>("preferencia");
  const [newPrefTitle, setNewPrefTitle] = useState("");
  const [newPrefContent, setNewPrefContent] = useState("");
  const [isSavingPref, setIsSavingPref] = useState(false);
  const [archivingMemoryId, setArchivingMemoryId] = useState<string | null>(null);

  const [newOrgRuleTitle, setNewOrgRuleTitle] = useState("");
  const [newOrgRuleBody, setNewOrgRuleBody] = useState("");
  const [isSavingOrgRule, setIsSavingOrgRule] = useState(false);

  // ── Estado de Comando, Missões e Áudio Mãos-Livres ────────────────────────
  const [commandText, setCommandText] = useState<string>(initialPrompt);
  const [inputMode, setInputMode] = useState<"text" | "audio">("text");
  const [replyWithVoice, setReplyWithVoice] = useState<boolean>(
    initialVoiceSnapshot?.always_speak ?? false,
  );
  const [handsFreeMode, setHandsFreeMode] = useState<boolean>(false);

  const [isSubmitting, setIsSubmitting] = useState<boolean>(false);
  const [isSyncingSquad, setIsSyncingSquad] = useState<boolean>(false);
  const [isRefreshing, setIsRefreshing] = useState<boolean>(false);
  const [confirmingStepKey, setConfirmingStepKey] = useState<string | null>(null);
  const [undoingStepKey, setUndoingStepKey] = useState<string | null>(null);

  const [isPlayingVoice, setIsPlayingVoice] = useState<boolean>(false);
  const [playingMissionId, setPlayingMissionId] = useState<string | null>(null);
  const [playingVoiceLabel, setPlayingVoiceLabel] = useState<string>(
    initialVoiceSnapshot?.voice_name ?? "Kore",
  );
  const [loadingTtsKey, setLoadingTtsKey] = useState<string | null>(null);

  const handsFreeModeRef = useRef(false);
  const selectedVoiceRef = useRef(selectedVoice);
  const speakingRateRef = useRef(speakingRate);
  const replyWithVoiceRef = useRef(replyWithVoice);
  const activeSessionIdRef = useRef<string | null>(activeSession?.id ?? null);
  const activeContextRef = useRef<Record<string, string>>(activeContext);

  const audioRef = useRef<HTMLAudioElement | null>(null);
  const audioRevokeRef = useRef<(() => void) | null>(null);
  const reopenMicTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const missionAudioCacheRef = useRef<
    Map<string, { base64: string; mime: string; voiceName: string }>
  >(new Map());
  const enviarMissaoDiretaRef = useRef<
    (texto: string, modo: "text" | "audio", forcarVoz?: boolean) => Promise<void>
  >(async () => {});

  useEffect(() => {
    handsFreeModeRef.current = handsFreeMode;
  }, [handsFreeMode]);

  useEffect(() => {
    selectedVoiceRef.current = selectedVoice;
  }, [selectedVoice]);

  useEffect(() => {
    speakingRateRef.current = speakingRate;
  }, [speakingRate]);

  useEffect(() => {
    replyWithVoiceRef.current = replyWithVoice;
  }, [replyWithVoice]);

  useEffect(() => {
    activeSessionIdRef.current = activeSession?.id ?? null;
  }, [activeSession]);

  useEffect(() => {
    activeContextRef.current = activeContext;
  }, [activeContext]);

  const pararAudioAtual = useCallback(() => {
    if (reopenMicTimerRef.current !== null) {
      clearTimeout(reopenMicTimerRef.current);
      reopenMicTimerRef.current = null;
    }
    if (audioRef.current) {
      const player = audioRef.current;
      audioRef.current = null;
      player.onended = null;
      player.onerror = null;
      player.pause();
      player.removeAttribute("src");
    }
    if (audioRevokeRef.current) {
      audioRevokeRef.current();
      audioRevokeRef.current = null;
    }
    setIsPlayingVoice(false);
    setPlayingMissionId(null);
  }, []);

  useEffect(() => {
    return () => {
      pararAudioAtual();
    };
  }, [pararAudioAtual]);

  const voz = useVoiceCapture({
    autoStopOnSilence: handsFreeMode,
    silenceDurationMs: 1500,
    silenceRmsThreshold: 0.018,
    maxDurationMs: 45_000,
    onTranscribed: (texto) => {
      const limpo = texto.trim();
      if (!limpo) {
        if (handsFreeModeRef.current) {
          reopenMicTimerRef.current = setTimeout(() => {
            if (handsFreeModeRef.current) {
              void voz.startRecording({ autoStopOnSilence: true });
            }
          }, 400);
        }
        return;
      }

      if (handsFreeModeRef.current) {
        setCommandText("");
        void enviarMissaoDiretaRef.current(limpo, "audio", true);
        return;
      }

      setInputMode("audio");
      setCommandText((atual) => (atual.trim() ? `${atual.trim()} ${limpo}` : limpo));
      toast.success(t("Áudio transcrito e pronto para envio."));
    },
    onSilenceTimeout: () => {
      if (handsFreeModeRef.current) {
        setHandsFreeMode(false);
        handsFreeModeRef.current = false;
        toast.info(t("Conversa por voz pausada por ausência de fala."));
      }
    },
  });

  const tocarAudioBase64 = useCallback(
    async (
      base64: string,
      mimeType?: string | null,
      opcoes?: {
        missionId?: string;
        voiceName?: string | null;
        autoReopenMicOnEnd?: boolean;
      },
    ) => {
      pararAudioAtual();
      const mime = mimeType && mimeType.trim().length > 0 ? mimeType : "audio/mp3";
      const { src, revogar } = criarUrlDeAudioBase64(base64, mime);
      audioRevokeRef.current = revogar;

      const player = new Audio(src);
      audioRef.current = player;

      const rotuloVoz = opcoes?.voiceName || selectedVoiceRef.current;
      setPlayingVoiceLabel(rotuloVoz);
      setPlayingMissionId(opcoes?.missionId ?? null);
      setIsPlayingVoice(true);

      player.onended = () => {
        if (audioRef.current === player) {
          audioRef.current = null;
        }
        if (audioRevokeRef.current === revogar) {
          revogar();
          audioRevokeRef.current = null;
        }
        setIsPlayingVoice(false);
        setPlayingMissionId(null);

        if (opcoes?.autoReopenMicOnEnd && handsFreeModeRef.current) {
          reopenMicTimerRef.current = setTimeout(() => {
            if (handsFreeModeRef.current) {
              void voz.startRecording({ autoStopOnSilence: true });
            }
          }, 350);
        }
      };

      player.onerror = () => {
        if (audioRef.current === player) {
          audioRef.current = null;
        }
        if (audioRevokeRef.current === revogar) {
          revogar();
          audioRevokeRef.current = null;
        }
        setIsPlayingVoice(false);
        setPlayingMissionId(null);
      };

      try {
        await player.play();
      } catch {
        pararAudioAtual();
        toast.info(
          t("Clique em Ouvir resposta para reproduzir o áudio permitido pelo navegador."),
        );
      }
    },
    [pararAudioAtual, t, voz],
  );

  // ── Hidratação de Configuração de Voz e Memória Viva ──────────────────────
  const carregarConfiguracaoDeVoz = useCallback(async () => {
    try {
      const res = await apiClient.get<{ data: VoiceConfigApiResponse }>(
        "/api/v1/ai/maestro/voice-config",
      );
      const d = res.data;
      if (!d) return;
      if (d.voice_name) setSelectedVoice(d.voice_name);
      if (typeof d.speaking_rate === "number") setSpeakingRate(d.speaking_rate);
      if (typeof d.always_speak === "boolean") {
        setAlwaysSpeak(d.always_speak);
        if (d.always_speak) setReplyWithVoice(true);
      }
      if (typeof d.auto_listen === "boolean") setAutoListenPref(d.auto_listen);
      setHasGoogleKey(Boolean(d.has_google_key));
      setGoogleKeyLabel(d.google_key_label ?? null);
      setGoogleKeyLast4(d.google_key_last4 ?? null);
      setHasOpenAiFallback(Boolean(d.has_openai_fallback));
      setActiveEnginePreview(d.active_engine_preview ?? "none");
      if (Array.isArray(d.voices) && d.voices.length > 0) {
        setVoicesCatalog(d.voices);
      }
    } catch {
      // Degrada silenciosamente usando o snapshot SSR caso a rota ainda esteja inicializando.
    }
  }, []);

  const carregarMemoriaViva = useCallback(
    async (sessionIdAlvo?: string | null, silencioso = true) => {
      if (!silencioso) setIsLoadingMemory(true);
      try {
        const query = sessionIdAlvo
          ? `?session_id=${encodeURIComponent(sessionIdAlvo)}`
          : "";
        const res = await apiClient.get<{ data: MemoryApiResponse }>(
          `/api/v1/ai/maestro/memory${query}`,
        );
        const d = res.data;
        if (!d) return;
        if (Array.isArray(d.sessions)) setSessions(d.sessions);
        if (d.active_session) setActiveSession(d.active_session);
        if (Array.isArray(d.operator_memories)) setOperatorMemories(d.operator_memories);
        setOrgPolicyDocument(d.org_policy_document ?? null);
        setOrgPolicyVersion(
          typeof d.org_policy_version === "number" ? d.org_policy_version : null,
        );
        if (Array.isArray(d.org_memory_entries)) {
          setOrgMemoryEntries(d.org_memory_entries);
        }
      } catch (err) {
        if (!silencioso) showApiError(err);
      } finally {
        if (!silencioso) setIsLoadingMemory(false);
      }
    },
    [],
  );

  useEffect(() => {
    const timer = setTimeout(() => {
      void carregarConfiguracaoDeVoz();
      void carregarMemoriaViva(initialActiveSession?.id ?? null, true);
    }, 0);
    return () => clearTimeout(timer);
  }, [carregarConfiguracaoDeVoz, carregarMemoriaViva, initialActiveSession?.id]);

  const selectedMission = useMemo(
    () => missions.find((m) => m.id === selectedMissionId) ?? missions[0] ?? null,
    [missions, selectedMissionId],
  );

  const possuiMissaoEmAndamento = useMemo(
    () => missions.some((m) => ACTIVE_MISSION_STATUSES.has(m.status)),
    [missions],
  );

  const atualizarMissoes = useCallback(async (silencioso = false) => {
    if (!silencioso) setIsRefreshing(true);
    try {
      const res = await apiClient.get<{ data: { missions: MaestroMissionWithSteps[] } }>(
        "/api/v1/ai/maestro/missions?limit=20",
      );
      if (res.data?.missions) {
        setMissions(res.data.missions);
      }
    } catch (err) {
      if (!silencioso) showApiError(err);
    } finally {
      if (!silencioso) setIsRefreshing(false);
    }
  }, []);

  const recarregarEsquadrao = useCallback(async () => {
    const res = await apiClient.get<{
      data: {
        agents: MaestroSquadAgentItem[];
        credentials: MaestroOpenAiCredentialItem[];
      };
    }>("/api/v1/ai/maestro/squad");
    if (res.data?.agents) setSquadAgents(res.data.agents);
    if (res.data?.credentials) setCredentials(res.data.credentials);
  }, []);

  useEffect(() => {
    if (!possuiMissaoEmAndamento) return;
    const interval = setInterval(() => {
      void atualizarMissoes(true);
    }, 2500);
    return () => clearInterval(interval);
  }, [possuiMissaoEmAndamento, atualizarMissoes]);

  // ── Envio Contínuo de Missão (Texto + Mãos-Livres) ────────────────────────
  const enviarMissaoDireta = useCallback(
    async (
      textoBruto: string,
      modo: "text" | "audio",
      forcarRespostaEmVoz?: boolean,
    ) => {
      const texto = textoBruto.trim();
      if (!texto || isSubmitting) return;

      const responderComVoz =
        forcarRespostaEmVoz ??
        (handsFreeModeRef.current || replyWithVoiceRef.current || alwaysSpeak);

      setIsSubmitting(true);
      try {
        const res = await apiClient.post<{ data: unknown }>(
          "/api/v1/ai/maestro/missions",
          {
            raw_text: texto,
            text: texto,
            input_mode: modo,
            reply_with_voice: responderComVoz,
            session_id: activeSessionIdRef.current,
            active_context: {
              pathname:
                typeof window !== "undefined"
                  ? window.location.pathname
                  : "/app/ai/maestro",
              ...activeContextRef.current,
            },
            run_sync: true,
          },
          { timeoutMs: 65_000 },
        );

        const normalizado = extrairRetornoDeMissao(res.data);
        const criada = normalizado.mission;
        if (criada) {
          setMissions((atuais) => [
            criada,
            ...atuais.filter((m) => m.id !== criada.id),
          ]);
          setSelectedMissionId(criada.id);

          if (normalizado.voiceAudioBase64) {
            missionAudioCacheRef.current.set(criada.id, {
              base64: normalizado.voiceAudioBase64,
              mime: normalizado.voiceMimeType ?? "audio/mp3",
              voiceName: normalizado.voiceNameUsed ?? selectedVoiceRef.current,
            });
          }
        }

        setCommandText("");
        setInputMode("text");

        const proximoSessionId =
          normalizado.sessionId ?? activeSessionIdRef.current ?? null;
        void carregarMemoriaViva(proximoSessionId, true);

        if (normalizado.voiceAudioBase64 && responderComVoz) {
          await tocarAudioBase64(
            normalizado.voiceAudioBase64,
            normalizado.voiceMimeType,
            {
              missionId: criada?.id,
              voiceName: normalizado.voiceNameUsed ?? selectedVoiceRef.current,
              autoReopenMicOnEnd: handsFreeModeRef.current,
            },
          );
        } else if (handsFreeModeRef.current && criada?.final_summary) {
          // Caso o backend não tenha embutido o base64 no retorno síncrono, sintetiza na hora
          try {
            const ttsRes = await apiClient.post<{
              data: {
                audio_base64: string;
                mime_type: string;
                voice_name: string;
              };
            }>("/api/v1/ai/maestro/tts", {
              mission_id: criada.id,
              voice_name: selectedVoiceRef.current,
              speaking_rate: speakingRateRef.current,
            });
            if (ttsRes.data?.audio_base64) {
              missionAudioCacheRef.current.set(criada.id, {
                base64: ttsRes.data.audio_base64,
                mime: ttsRes.data.mime_type || "audio/mp3",
                voiceName: ttsRes.data.voice_name || selectedVoiceRef.current,
              });
              await tocarAudioBase64(
                ttsRes.data.audio_base64,
                ttsRes.data.mime_type,
                {
                  missionId: criada.id,
                  voiceName: ttsRes.data.voice_name || selectedVoiceRef.current,
                  autoReopenMicOnEnd: handsFreeModeRef.current,
                },
              );
            }
          } catch {
            if (handsFreeModeRef.current) {
              reopenMicTimerRef.current = setTimeout(() => {
                if (handsFreeModeRef.current) {
                  void voz.startRecording({ autoStopOnSilence: true });
                }
              }, 350);
            }
          }
        } else if (handsFreeModeRef.current) {
          reopenMicTimerRef.current = setTimeout(() => {
            if (handsFreeModeRef.current) {
              void voz.startRecording({ autoStopOnSilence: true });
            }
          }, 350);
        } else {
          toast.success(t("Missão enviada ao Maestro."));
        }
      } catch (err) {
        showApiError(err);
      } finally {
        setIsSubmitting(false);
      }
    },
    [alwaysSpeak, carregarMemoriaViva, isSubmitting, t, tocarAudioBase64, voz],
  );

  useEffect(() => {
    enviarMissaoDiretaRef.current = enviarMissaoDireta;
  }, [enviarMissaoDireta]);

  async function handleEnviarMissao() {
    await enviarMissaoDireta(commandText, inputMode);
  }

  // ── Controles Mãos-Livres, Barge-In e Reprodução de Resposta ──────────────
  async function handleAlternarModoMaosLivres() {
    if (handsFreeMode) {
      setHandsFreeMode(false);
      handsFreeModeRef.current = false;
      pararAudioAtual();
      if (voz.isRecording) {
        voz.cancelRecording();
      }
      return;
    }

    pararAudioAtual();
    setHandsFreeMode(true);
    handsFreeModeRef.current = true;
    setReplyWithVoice(true);
    replyWithVoiceRef.current = true;

    const abriu = await voz.startRecording({ autoStopOnSilence: true });
    if (!abriu) {
      setHandsFreeMode(false);
      handsFreeModeRef.current = false;
    }
  }

  async function handleInterromperEFalar() {
    pararAudioAtual();
    setHandsFreeMode(true);
    handsFreeModeRef.current = true;
    setReplyWithVoice(true);
    replyWithVoiceRef.current = true;
    await voz.startRecording({ autoStopOnSilence: true });
  }

  async function handleOuvirMissao(mission: MaestroMissionWithSteps) {
    if (isPlayingVoice && playingMissionId === mission.id) {
      pararAudioAtual();
      return;
    }

    const emCache = missionAudioCacheRef.current.get(mission.id);
    if (emCache && emCache.voiceName === selectedVoice) {
      await tocarAudioBase64(emCache.base64, emCache.mime, {
        missionId: mission.id,
        voiceName: emCache.voiceName,
      });
      return;
    }

    if (loadingTtsKey) return;
    setLoadingTtsKey(mission.id);
    try {
      const res = await apiClient.post<{
        data: {
          audio_base64: string;
          mime_type: string;
          voice_name: string;
        };
      }>("/api/v1/ai/maestro/tts", {
        mission_id: mission.id,
        voice_name: selectedVoice,
        speaking_rate: speakingRate,
      });
      if (res.data?.audio_base64) {
        const vozUsada = res.data.voice_name || selectedVoice;
        missionAudioCacheRef.current.set(mission.id, {
          base64: res.data.audio_base64,
          mime: res.data.mime_type || "audio/mp3",
          voiceName: vozUsada,
        });
        await tocarAudioBase64(res.data.audio_base64, res.data.mime_type, {
          missionId: mission.id,
          voiceName: vozUsada,
        });
      }
    } catch (err) {
      showApiError(err);
    } finally {
      setLoadingTtsKey(null);
    }
  }

  async function handleOuvirAmostraDeVoz() {
    if (loadingTtsKey) return;
    setLoadingTtsKey("sample");
    try {
      const res = await apiClient.post<{
        data: {
          audio_base64: string;
          mime_type: string;
          voice_name: string;
        };
      }>("/api/v1/ai/maestro/tts", {
        text: t(
          "Olá! Eu sou o Maestro com voz Google Chirp 3 HD. Estou pronto para coordenar sua operação com precisão.",
        ),
        voice_name: selectedVoice,
        speaking_rate: speakingRate,
      });
      if (res.data?.audio_base64) {
        await tocarAudioBase64(res.data.audio_base64, res.data.mime_type, {
          voiceName: res.data.voice_name || selectedVoice,
        });
      }
    } catch (err) {
      showApiError(err);
    } finally {
      setLoadingTtsKey(null);
    }
  }

  // ── Persistência de Voz Google Chirp 3: HD ────────────────────────────────
  async function salvarPreferenciasDeVoz(patch: {
    voice_name?: string;
    speaking_rate?: number;
    always_speak?: boolean;
    auto_listen?: boolean;
    google_api_key?: string;
    google_key_label?: string;
  }) {
    setIsSavingVoiceConfig(true);
    try {
      await apiClient.put("/api/v1/ai/maestro/voice-config", patch);
      await carregarConfiguracaoDeVoz();
      if (patch.google_api_key) {
        setGoogleApiKeyInput("");
        setEditingGoogleKey(false);
        toast.success(
          t("Chave Google validada e timbre Chirp 3: HD ativado com sucesso."),
        );
      }
    } catch (err) {
      showApiError(err);
    } finally {
      setIsSavingVoiceConfig(false);
    }
  }

  // ── Gestão de Conversa Contínua e Memórias ────────────────────────────────
  async function handleIniciarNovaConversa() {
    if (isCreatingSession) return;
    setIsCreatingSession(true);
    try {
      const res = await apiClient.post<{ data: { session: MaestroSessionItem } }>(
        "/api/v1/ai/maestro/memory",
        { kind: "new_session" },
      );
      const nova = res.data?.session;
      if (nova) {
        setActiveSession(nova);
        setSessions((prev) => [nova, ...prev.filter((s) => s.id !== nova.id)]);
      }
      setActiveContext({});
      toast.success(t("Nova conversa contínua iniciada."));
    } catch (err) {
      showApiError(err);
    } finally {
      setIsCreatingSession(false);
    }
  }

  async function handleSelecionarSessao(sessionId: string) {
    const achada = sessions.find((s) => s.id === sessionId) ?? null;
    if (achada) {
      setActiveSession(achada);
    }
    await carregarMemoriaViva(sessionId, false);
  }

  async function handleSalvarPreferenciaOperador() {
    const titulo = newPrefTitle.trim();
    const conteudo = newPrefContent.trim();
    if (!titulo || !conteudo || isSavingPref) return;

    setIsSavingPref(true);
    try {
      const res = await apiClient.post<{
        data: { memory: MaestroOperatorMemoryItem };
      }>("/api/v1/ai/maestro/memory", {
        kind: "operator_memory",
        category: newPrefCategory,
        title: titulo,
        content: conteudo,
      });
      if (res.data?.memory) {
        setOperatorMemories((prev) => [
          res.data.memory,
          ...prev.filter((m) => m.id !== res.data.memory.id),
        ]);
      } else {
        await carregarMemoriaViva(activeSession?.id ?? null, true);
      }
      setNewPrefTitle("");
      setNewPrefContent("");
      toast.success(t("Preferência salva na memória do Maestro."));
    } catch (err) {
      showApiError(err);
    } finally {
      setIsSavingPref(false);
    }
  }

  async function handleArquivarPreferencia(memoryId: string) {
    if (archivingMemoryId) return;
    setArchivingMemoryId(memoryId);
    try {
      await apiClient.delete(
        `/api/v1/ai/maestro/memory?operator_memory_id=${encodeURIComponent(memoryId)}`,
      );
      setOperatorMemories((prev) => prev.filter((m) => m.id !== memoryId));
      toast.success(t("Preferência arquivada."));
    } catch (err) {
      showApiError(err);
    } finally {
      setArchivingMemoryId(null);
    }
  }

  async function handleSalvarRegraInstitucional() {
    const titulo = newOrgRuleTitle.trim();
    const corpo = newOrgRuleBody.trim();
    if (!titulo || !corpo || isSavingOrgRule) return;

    setIsSavingOrgRule(true);
    try {
      await apiClient.post("/api/v1/ai/maestro/memory", {
        kind: "org_memory_entry",
        title: titulo,
        body: corpo,
      });
      setNewOrgRuleTitle("");
      setNewOrgRuleBody("");
      await carregarMemoriaViva(activeSession?.id ?? null, true);
      toast.success(t("Regra institucional adicionada à memória da empresa."));
    } catch (err) {
      showApiError(err);
    } finally {
      setIsSavingOrgRule(false);
    }
  }

  // ── Esquadrão, Confirmação e Reversão ─────────────────────────────────────
  async function handleSincronizarEsquadrao() {
    if (isSyncingSquad) return;
    setIsSyncingSquad(true);
    try {
      await apiClient.post(
        "/api/v1/ai/maestro/squad",
        {
          ...(selectedCredentialId
            ? { preferred_credential_id: selectedCredentialId }
            : {}),
        },
        { timeoutMs: 45_000 },
      );
      await recarregarEsquadrao();
      toast.success(
        t("Esquadrão de Especialistas sincronizado e publicado com sucesso."),
      );
    } catch (err) {
      showApiError(err);
    } finally {
      setIsSyncingSquad(false);
    }
  }

  async function handleConfirmarPasso(missionId: string, stepId?: string) {
    const lockKey = `${missionId}:${stepId ?? "all"}`;
    if (confirmingStepKey) return;
    setConfirmingStepKey(lockKey);
    try {
      const res = await apiClient.post<{ data: unknown }>(
        `/api/v1/ai/maestro/missions/${missionId}/confirm`,
        stepId ? { step_id: stepId } : {},
        { timeoutMs: 65_000 },
      );

      const normalizado = extrairRetornoDeMissao(res.data);
      const missionAtualizada = normalizado.mission;
      if (missionAtualizada) {
        setMissions((prev) =>
          prev.map((m) => (m.id === missionAtualizada.id ? missionAtualizada : m)),
        );
        if (normalizado.voiceAudioBase64) {
          missionAudioCacheRef.current.set(missionAtualizada.id, {
            base64: normalizado.voiceAudioBase64,
            mime: normalizado.voiceMimeType ?? "audio/mp3",
            voiceName: normalizado.voiceNameUsed ?? selectedVoiceRef.current,
          });
        }
      } else {
        await atualizarMissoes(true);
      }

      if (
        normalizado.voiceAudioBase64 &&
        (handsFreeModeRef.current || replyWithVoiceRef.current || alwaysSpeak)
      ) {
        await tocarAudioBase64(
          normalizado.voiceAudioBase64,
          normalizado.voiceMimeType,
          {
            missionId: missionAtualizada?.id ?? missionId,
            voiceName: normalizado.voiceNameUsed ?? selectedVoiceRef.current,
            autoReopenMicOnEnd: handsFreeModeRef.current,
          },
        );
      }

      toast.success(t("Ação crítica confirmada e execução retomada."));
    } catch (err) {
      showApiError(err);
    } finally {
      setConfirmingStepKey(null);
    }
  }

  async function handleDesfazerPasso(missionId: string, stepId?: string) {
    const lockKey = `${missionId}:${stepId ?? "all"}`;
    if (undoingStepKey) return;
    setUndoingStepKey(lockKey);
    try {
      const res = await apiClient.post<{
        data: {
          undoneCount: number;
          details: string[];
          mission: MaestroMissionWithSteps | null;
        };
      }>(
        `/api/v1/ai/maestro/missions/${missionId}/undo`,
        stepId ? { step_id: stepId } : {},
        { timeoutMs: 45_000 },
      );

      const missionAtualizada = res.data?.mission;
      if (missionAtualizada) {
        setMissions((prev) =>
          prev.map((m) => (m.id === missionAtualizada.id ? missionAtualizada : m)),
        );
      } else {
        await atualizarMissoes(true);
      }
      toast.success(t("Ação revertida com sucesso pelo snapshot de segurança."));
    } catch (err) {
      showApiError(err);
    } finally {
      setUndoingStepKey(null);
    }
  }

  // ── Rótulos Traduzidos Estáticos ──────────────────────────────────────────
  function rotuloStatusMissao(status: string): {
    label: string;
    variant: "default" | "neutral" | "success" | "warning" | "error" | "info";
  } {
    switch (status) {
      case "queued":
        return { label: t("Na fila"), variant: "neutral" };
      case "planning":
        return { label: t("Planejando"), variant: "info" };
      case "running":
        return { label: t("Em execução"), variant: "info" };
      case "awaiting_confirmation":
        return { label: t("Aguardando SIM"), variant: "warning" };
      case "reviewing":
        return { label: t("Revisão do Inspetor"), variant: "info" };
      case "completed":
        return { label: t("Concluída"), variant: "success" };
      case "partial":
        return { label: t("Concluída parcialmente"), variant: "warning" };
      case "failed":
        return { label: t("Falhou"), variant: "error" };
      case "cancelled":
        return { label: t("Cancelada"), variant: "neutral" };
      case "undone":
        return { label: t("Desfeita"), variant: "neutral" };
      default:
        return { label: t("Em processamento"), variant: "neutral" };
    }
  }

  function rotuloStatusPasso(status: string): {
    label: string;
    variant: "default" | "neutral" | "success" | "warning" | "error" | "info";
  } {
    switch (status) {
      case "pending":
        return { label: t("Pendente"), variant: "neutral" };
      case "running":
        return { label: t("Executando"), variant: "info" };
      case "awaiting_confirmation":
        return { label: t("Exige confirmação"), variant: "warning" };
      case "completed":
        return { label: t("Concluído"), variant: "success" };
      case "failed":
        return { label: t("Falhou"), variant: "error" };
      case "skipped":
        return { label: t("Ignorado"), variant: "neutral" };
      case "undone":
        return { label: t("Revertido"), variant: "neutral" };
      default:
        return { label: t("Pendente"), variant: "neutral" };
    }
  }

  function rotuloRiscoPasso(riskLevel: string): {
    label: string;
    variant: "neutral" | "warning" | "error" | "success";
  } {
    switch (riskLevel) {
      case "critico":
        return { label: t("Risco crítico"), variant: "error" };
      case "atencao":
        return { label: t("Reversível"), variant: "warning" };
      default:
        return { label: t("Seguro"), variant: "success" };
    }
  }

  function descricaoTimbreVoz(voice: ChirpVoiceCatalogItem): string {
    switch (voice.id) {
      case "Kore":
        return t("Feminina · Firme, executiva e cristalina");
      case "Charon":
        return t("Masculina · Grave, analítica e serena");
      case "Aoede":
        return t("Feminina · Calorosa, fluida e natural");
      case "Fenrir":
        return t("Masculina · Dinâmica, direta e enérgica");
      case "Orus":
        return t("Masculina · Sólida, corporativa e objetiva");
      case "Leda":
        return t("Feminina · Articulada, leve e ágil");
      case "Puck":
        return t("Masculina · Conversacional, próxima e expressiva");
      case "Zephyr":
        return t("Feminina · Suave, acolhedora e equilibrada");
      default:
        return voice.description || t("Timbre neural de alta definição");
    }
  }

  function rotuloCategoriaMemoria(category: string): string {
    switch (category) {
      case "preferencia":
        return t("Preferência");
      case "rotina":
        return t("Rotina");
      case "apelido_atalho":
        return t("Apelido / Atalho");
      case "contexto_pessoal":
        return t("Contexto pessoal");
      default:
        return t("Preferência");
    }
  }

  function rotuloChaveContexto(key: string): string | null {
    switch (key) {
      case "lead_id":
      case "leadId":
      case "lead":
      case "leads":
        return t("Negócio");
      case "contact_id":
      case "contactId":
      case "contact":
      case "contacts":
        return t("Contato");
      case "conversation_id":
      case "conversationId":
      case "conversation":
      case "conversations":
        return t("Conversa");
      case "pipeline_id":
      case "pipelineId":
      case "pipeline":
      case "pipelines":
        return t("Funil");
      case "proposal":
      case "proposals":
      case "proposal_id":
        return t("Proposta");
      case "task":
      case "tasks":
      case "task_id":
        return t("Tarefa");
      default:
        return null;
    }
  }

  const exemplosMultiSetor = useMemo(
    () => [
      {
        id: "clinica",
        setor: t("Clínica / Saúde"),
        comando: t(
          "Liste os pacientes sem retorno há mais de 15 dias no funil principal e crie tarefas de acompanhamento para amanhã às 9h.",
        ),
      },
      {
        id: "imobiliaria",
        setor: t("Imobiliária"),
        comando: t(
          "Localize negócios abertos acima de R$ 500 mil parados na etapa de visita e gere um resumo das pendências por corretor.",
        ),
      },
      {
        id: "ecommerce",
        setor: t("Comercial & Funil"),
        comando: t(
          "Audite os leads criados hoje, identifique oportunidades sem responsável atribuído e sugira os próximos passos prioritários.",
        ),
      },
      {
        id: "financeiro",
        setor: t("Financeiro & Operações"),
        comando: t(
          "Verifique lançamentos vencidos nesta semana e prepare um diagnóstico consolidado de recebíveis e obrigações.",
        ),
      },
    ],
    [t],
  );

  const membrosDoEsquadrao = useMemo(() => {
    const porPapel = new Map<string, MaestroSquadAgentItem>();
    for (const ag of squadAgents) {
      const papel = extrairPapelDoAgente(ag);
      if (papel) porPapel.set(papel, ag);
    }

    if (specialistCatalog.length > 0) {
      return specialistCatalog.map((item) => ({
        key: item.key,
        displayName: porPapel.get(item.key)?.name ?? item.name,
        description: porPapel.get(item.key)?.description ?? item.description,
        agent: porPapel.get(item.key) ?? null,
      }));
    }

    return squadAgents.map((ag) => ({
      key: extrairPapelDoAgente(ag) || ag.id,
      displayName: ag.name,
      description: ag.description ?? "",
      agent: ag,
    }));
  }, [specialistCatalog, squadAgents]);

  const agentePorPapel = useMemo(() => {
    const map = new Map<string, MaestroSquadAgentItem>();
    for (const ag of squadAgents) {
      const papel = extrairPapelDoAgente(ag);
      if (papel) map.set(papel, ag);
    }
    return map;
  }, [squadAgents]);

  const ondasDaMissaoSelecionada = useMemo(() => {
    if (!selectedMission) return [];
    const grouped = new Map<number, MissionStepRow[]>();
    for (const step of selectedMission.steps) {
      const wave = grouped.get(step.wave_index) ?? [];
      wave.push(step);
      grouped.set(step.wave_index, wave);
    }
    return [...grouped.entries()].sort((a, b) => a[0] - b[0]);
  }, [selectedMission]);

  const vereditoInspetor = useMemo(
    () =>
      selectedMission
        ? extrairVereditoDoInspetor(selectedMission.inspector_verdict)
        : { hasVerdict: false, approved: null, summary: null, issues: [] },
    [selectedMission],
  );

  const credencialValidada = useMemo(
    () =>
      credenciaisDoEsquadrao.find((c) => c.id === selectedCredentialId) ??
      credenciaisDoEsquadrao[0] ??
      null,
    [credenciaisDoEsquadrao, selectedCredentialId],
  );

  const qtdPublicados = useMemo(
    () => squadAgents.filter((a) => Boolean(a.published_version_id) && a.is_active).length,
    [squadAgents],
  );

  const chipsEmFoco = useMemo(
    () => coletarChipsDeWorkingContext(activeSession?.working_context, activeContext),
    [activeSession?.working_context, activeContext],
  );

  const turnosDaSessao = activeSession?.turn_count ?? 0;
  const mostrarBarraVivaDeVoz =
    handsFreeMode ||
    isPlayingVoice ||
    (voz.isRecording && handsFreeMode) ||
    (voz.isTranscribing && handsFreeMode);

  return (
    <div className="flex flex-col gap-5">
      {/* 0. BARRA DE CONVERSA CONTÍNUA, VOZ CHIRP 3: HD & MEMÓRIA VIVA */}
      <Card className="border-border bg-surface shadow-xs">
        <CardContent className="flex flex-col gap-3 p-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            {/* Sessão Contínua Ativa */}
            <div className="flex min-w-[260px] flex-1 items-center gap-3">
              <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg border border-border bg-surface-elevated text-primary">
                <ChatsCircle size={18} weight="fill" aria-hidden="true" />
              </span>
              <div className="min-w-0">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="truncate text-sm font-semibold text-foreground">
                    {activeSession?.title?.trim()
                      ? activeSession.title
                      : t("Conversa contínua ativa")}
                  </span>
                  <span className="text-xs font-medium text-muted-foreground tabular-nums">
                    · {turnosDaSessao}{" "}
                    {turnosDaSessao === 1 ? t("turno") : t("turnos")}
                  </span>
                </div>
                <p className="max-w-[68ch] text-xs leading-relaxed text-muted-foreground">
                  {t(
                    "O Maestro mantém o fio da meada entre os pedidos para você continuar falando naturalmente.",
                  )}
                </p>
              </div>
            </div>

            {/* Controles Rápidos: Sessões, Memória, Voz Chirp 3: HD e Modo Mãos-Livres */}
            <div className="flex flex-wrap items-center gap-2">
              {sessions.length > 1 && (
                <select
                  aria-label={t("Alternar conversa do Maestro")}
                  value={activeSession?.id ?? ""}
                  onChange={(e) => {
                    if (e.target.value) {
                      void handleSelecionarSessao(e.target.value);
                    }
                  }}
                  className="h-8 max-w-[220px] truncate rounded-md border border-border bg-surface px-2.5 text-xs text-foreground transition-colors duration-150 hover:border-border-strong focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring"
                >
                  {sessions.map((sess) => (
                    <option key={sess.id} value={sess.id}>
                      {sess.title || t("Conversa sem título")} ({sess.turn_count})
                    </option>
                  ))}
                </select>
              )}

              <Button
                type="button"
                size="sm"
                variant="outline"
                disabled={isCreatingSession}
                onClick={() => {
                  void handleIniciarNovaConversa();
                }}
                className="h-8 gap-1.5 text-xs"
              >
                {isCreatingSession ? (
                  <CircleNotch size={14} className="animate-spin" aria-hidden="true" />
                ) : (
                  <Plus size={14} weight="bold" aria-hidden="true" />
                )}
                {t("Nova conversa")}
              </Button>

              <Button
                type="button"
                size="sm"
                variant={memoryPanelOpen ? "secondary" : "outline"}
                aria-expanded={memoryPanelOpen}
                onClick={() => setMemoryPanelOpen((v) => !v)}
                className="h-8 gap-1.5 text-xs"
              >
                <Brain size={15} aria-hidden="true" />
                {t("Memória Contínua")}
                {operatorMemories.length + orgMemoryEntries.length > 0 && (
                  <span className="inline-flex h-4 min-w-4 items-center justify-center rounded-full bg-surface-elevated px-1.5 text-[11px] font-semibold text-foreground tabular-nums">
                    {operatorMemories.length + orgMemoryEntries.length}
                  </span>
                )}
                {memoryPanelOpen ? (
                  <CaretUp size={12} aria-hidden="true" />
                ) : (
                  <CaretDown size={12} aria-hidden="true" />
                )}
              </Button>

              <Button
                type="button"
                size="sm"
                variant={voicePanelOpen ? "secondary" : "outline"}
                aria-expanded={voicePanelOpen}
                onClick={() => setVoicePanelOpen((v) => !v)}
                className="h-8 gap-1.5 text-xs"
              >
                <Waveform size={15} aria-hidden="true" />
                <span>
                  {t("Voz Chirp 3: HD")} · {selectedVoice}
                </span>
                <span
                  className={cn(
                    "h-2 w-2 rounded-full",
                    hasGoogleKey ? "bg-success" : "bg-warning",
                  )}
                  aria-hidden="true"
                />
                {voicePanelOpen ? (
                  <CaretUp size={12} aria-hidden="true" />
                ) : (
                  <CaretDown size={12} aria-hidden="true" />
                )}
              </Button>

              <Button
                type="button"
                size="sm"
                variant={handsFreeMode ? "destructive" : "default"}
                onClick={() => {
                  void handleAlternarModoMaosLivres();
                }}
                className="h-8 gap-1.5 text-xs"
              >
                {handsFreeMode ? (
                  <>
                    <MicrophoneSlash size={15} weight="fill" aria-hidden="true" />
                    {t("Encerrar conversa por voz")}
                  </>
                ) : (
                  <>
                    <Microphone size={15} weight="fill" aria-hidden="true" />
                    {t("Conversar por voz (Chirp 3: HD)")}
                  </>
                )}
              </Button>
            </div>
          </div>

          {/* Chips de Contexto Preservados na Sessão */}
          {chipsEmFoco.length > 0 && (
            <div className="flex flex-wrap items-center gap-1.5 border-t border-border/60 pt-2.5">
              <span className="shrink-0 text-xs font-medium text-muted-foreground">
                {t("Em foco nesta conversa:")}
              </span>
              {chipsEmFoco.map((chip) => {
                const rotulo = rotuloChaveContexto(chip.key);
                return (
                  <span
                    key={chip.id}
                    className="inline-flex items-center gap-1 rounded-md border border-border bg-surface-elevated/60 px-2 py-0.5 text-xs text-foreground"
                  >
                    {rotulo ? <span className="font-medium text-primary">{rotulo}:</span> : null}
                    <span>{chip.value}</span>
                    {chip.removable && (
                      <button
                        type="button"
                        aria-label={t("Remover item do foco da conversa")}
                        onClick={() => {
                          setActiveContext((prev) => {
                            const copia = { ...prev };
                            delete copia[chip.key];
                            return copia;
                          });
                        }}
                        className="ml-0.5 rounded-xs p-0.5 text-muted-foreground transition-colors duration-150 hover:bg-surface hover:text-foreground focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring"
                      >
                        <X size={12} aria-hidden="true" />
                      </button>
                    )}
                  </span>
                );
              })}
            </div>
          )}

          {/* Barra Viva de Estado da Conversa por Voz (Mãos-Livres / Reprodução) */}
          {mostrarBarraVivaDeVoz && (
            <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-primary/35 bg-accent-soft/35 px-3.5 py-2.5">
              {isPlayingVoice ? (
                <>
                  <div className="flex items-center gap-2.5">
                    <span className="flex h-7 w-7 items-center justify-center rounded-full bg-primary text-primary-foreground">
                      <Waveform size={15} className="animate-pulse" aria-hidden="true" />
                    </span>
                    <div className="text-xs">
                      <p className="font-semibold text-foreground">
                        {t("Maestro falando")} ({playingVoiceLabel})...
                      </p>
                      <p className="text-xs text-muted-foreground">
                        {hasGoogleKey
                          ? t("Timbre neural Google Chirp 3: HD ativo")
                          : t("Síntese de voz ativa")}
                      </p>
                    </div>
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    <Button
                      type="button"
                      size="sm"
                      variant="secondary"
                      onClick={() => {
                        void handleInterromperEFalar();
                      }}
                      className="h-7 gap-1.5 text-xs"
                    >
                      <Microphone size={13} weight="fill" aria-hidden="true" />
                      {t("Interromper e falar")}
                    </Button>
                    <Button
                      type="button"
                      size="sm"
                      variant="ghost"
                      onClick={() => pararAudioAtual()}
                      className="h-7 gap-1 text-xs"
                    >
                      <BellSlash size={13} aria-hidden="true" />
                      {t("Silenciar")}
                    </Button>
                  </div>
                </>
              ) : voz.isTranscribing || isSubmitting ? (
                <div className="flex items-center gap-2.5 text-xs font-medium text-foreground">
                  <CircleNotch size={16} className="animate-spin text-primary" aria-hidden="true" />
                  <span>{t("Transcrevendo e executando com os especialistas...")}</span>
                </div>
              ) : voz.isRecording ? (
                <>
                  <div className="flex min-w-[220px] flex-1 items-center gap-3">
                    <span
                      className="h-3 w-3 shrink-0 animate-pulse rounded-full bg-destructive"
                      aria-hidden="true"
                    />
                    <div className="min-w-0 flex-1 space-y-1">
                      <div className="flex items-center gap-2 text-xs font-semibold text-foreground">
                        <span>{t("Ouvindo você...")}</span>
                        <span className="font-normal text-muted-foreground tabular-nums">
                          {formatarSegundos(voz.elapsedSeconds)}
                        </span>
                      </div>
                      <div className="h-1.5 w-full max-w-xs overflow-hidden rounded-full bg-muted">
                        <div
                          className="h-full rounded-full bg-primary transition-[width] duration-75 ease-out"
                          style={{ width: `${Math.max(6, voz.audioLevel)}%` }}
                        />
                      </div>
                    </div>
                  </div>
                  <div className="flex items-center gap-2">
                    <Button
                      type="button"
                      size="sm"
                      variant="secondary"
                      onClick={() => {
                        void voz.stopRecording();
                      }}
                      className="h-7 gap-1.5 text-xs"
                    >
                      <PaperPlaneTilt size={13} weight="fill" aria-hidden="true" />
                      {t("Enviar agora")}
                    </Button>
                  </div>
                </>
              ) : (
                <div className="flex w-full flex-wrap items-center justify-between gap-2 text-xs">
                  <span className="text-muted-foreground">
                    {t("Modo mãos-livres conectado. Pronto para o próximo turno.")}
                  </span>
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    onClick={() => {
                      void voz.startRecording({ autoStopOnSilence: true });
                    }}
                    className="h-7 gap-1.5 text-xs"
                  >
                    <Microphone size={13} weight="fill" aria-hidden="true" />
                    {t("Falar agora")}
                  </Button>
                </div>
              )}
            </div>
          )}
        </CardContent>
      </Card>

      {/* PAINEL EXPANSÍVEL A: VOZ GOOGLE CHIRP 3: HD (CONFIGURAÇÃO EM 1 CLIQUE) */}
      {voicePanelOpen && (
        <Card className="border-primary/30 shadow-xs">
          <CardHeader className="pb-3">
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div className="space-y-1">
                <div className="flex flex-wrap items-center gap-2">
                  <CardTitle className="text-base">
                    {t("Voz Oficial Google Chirp 3: HD")}
                  </CardTitle>
                  {hasGoogleKey ? (
                    <Badge variant="success">
                      <GoogleLogo size={12} aria-hidden />
                      {t("Google Chirp 3: HD conectado")}
                      {googleKeyLast4 ? ` (•••• ${googleKeyLast4})` : ""}
                    </Badge>
                  ) : hasOpenAiFallback || activeEnginePreview === "openai_tts_fallback" ? (
                    <Badge variant="warning">
                      {t("Usando voz provisória OpenAI")}
                    </Badge>
                  ) : (
                    <Badge variant="neutral">{t("Aguardando chave de voz")}</Badge>
                  )}
                </div>
                <CardDescription>
                  {t(
                    "Escolha quem fala com você nas reuniões operacionais, ajuste a cadência e ative a resposta falada em tempo real.",
                  )}
                </CardDescription>
              </div>

              <div className="flex flex-wrap items-center gap-2">
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  disabled={Boolean(loadingTtsKey)}
                  onClick={() => {
                    void handleOuvirAmostraDeVoz();
                  }}
                  className="gap-1.5 text-xs"
                >
                  {loadingTtsKey === "sample" ? (
                    <CircleNotch size={14} className="animate-spin" aria-hidden />
                  ) : (
                    <Play size={14} weight="fill" aria-hidden />
                  )}
                  {t("Ouvir amostra desta voz")}
                </Button>
              </div>
            </div>
          </CardHeader>

          <CardContent className="space-y-5">
            {/* Status e Conexão de 1 Clique da Chave Google */}
            {hasGoogleKey && !editingGoogleKey ? (
              <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-success/35 bg-success-bg px-3.5 py-2.5 text-xs">
                <div className="flex items-center gap-2">
                  <CheckCircle
                    size={16}
                    weight="fill"
                    className="shrink-0 text-success-fg"
                    aria-hidden="true"
                  />
                  <span className="text-foreground">
                    {t("Timbre oficial Google Chirp 3: HD ativo na organização")}
                    {googleKeyLabel ? ` · ${googleKeyLabel}` : ""}
                    {googleKeyLast4 ? ` (•••• ${googleKeyLast4})` : ""}
                  </span>
                </div>
                {canManageSquad && (
                  <Button
                    type="button"
                    size="sm"
                    variant="ghost"
                    onClick={() => setEditingGoogleKey(true)}
                    className="h-7 text-xs"
                  >
                    <Key size={13} aria-hidden="true" />
                    {t("Trocar chave Google")}
                  </Button>
                )}
              </div>
            ) : (
              <div className="space-y-3 rounded-lg border border-warning/35 bg-warning-bg p-3.5">
                <div className="space-y-1">
                  <p className="text-xs font-semibold text-foreground">
                    {hasGoogleKey
                      ? t("Atualizar chave do Google para o Chirp 3: HD")
                      : t("Ative o timbre ultrarrealista Google Chirp 3: HD em 1 passo")}
                  </p>
                  <p className="max-w-[68ch] text-xs leading-relaxed text-muted-foreground">
                    {hasOpenAiFallback
                      ? t(
                          "O Maestro já está falando com voz provisória da OpenAI. Para ativar as 8 vozes oficiais Google Chirp 3: HD em português brasileiro, cole sua chave AIza... abaixo.",
                        )
                      : t(
                          "Cole sua chave AIza... do Google para liberar imediatamente as 8 vozes neurais Chirp 3: HD.",
                        )}
                  </p>
                </div>

                {canManageSquad ? (
                  <div className="flex flex-wrap items-center gap-2">
                    <Input
                      type="password"
                      value={googleApiKeyInput}
                      onChange={(e) => setGoogleApiKeyInput(e.target.value)}
                      placeholder={t("Cole sua chave AIza...")}
                      aria-label={t("Chave de API do Google")}
                      className="h-9 max-w-md bg-surface text-xs"
                    />
                    <Button
                      type="button"
                      size="sm"
                      disabled={!googleApiKeyInput.trim() || isSavingVoiceConfig}
                      onClick={() => {
                        void salvarPreferenciasDeVoz({
                          google_api_key: googleApiKeyInput.trim(),
                          voice_name: selectedVoice,
                          speaking_rate: speakingRate,
                        });
                      }}
                      className="h-9 gap-1.5 text-xs"
                    >
                      {isSavingVoiceConfig ? (
                        <CircleNotch size={14} className="animate-spin" aria-hidden="true" />
                      ) : (
                        <Check size={14} weight="bold" aria-hidden="true" />
                      )}
                      {t("Ativar Google Chirp 3: HD")}
                    </Button>
                    {hasGoogleKey && (
                      <Button
                        type="button"
                        size="sm"
                        variant="ghost"
                        onClick={() => {
                          setEditingGoogleKey(false);
                          setGoogleApiKeyInput("");
                        }}
                        className="h-9 text-xs"
                      >
                        {t("Cancelar")}
                      </Button>
                    )}
                  </div>
                ) : (
                  <p className="text-xs text-muted-foreground">
                    {t(
                      "Peça a um administrador da empresa para colar a chave Google aqui e ativar o timbre Chirp 3: HD.",
                    )}
                  </p>
                )}
              </div>
            )}

            {/* Grade das 8 Vozes Chirp 3: HD */}
            <div className="space-y-2.5">
              <p className="text-xs font-semibold text-foreground">
                {t("Escolha a voz do Maestro (8 timbres Chirp 3: HD)")}
              </p>
              <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-4">
                {voicesCatalog.map((voice) => {
                  const ativa = selectedVoice === voice.id;
                  return (
                    <button
                      key={voice.id}
                      type="button"
                      aria-pressed={ativa}
                      disabled={isSavingVoiceConfig}
                      onClick={() => {
                        setSelectedVoice(voice.id);
                        void salvarPreferenciasDeVoz({ voice_name: voice.id });
                      }}
                      className={cn(
                        "flex flex-col items-start gap-1 rounded-lg border p-3 text-left transition-[border-color,background-color,box-shadow,transform] duration-150 ease-out active:scale-[0.98] focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring",
                        ativa
                          ? "border-primary bg-accent-soft/35 ring-1 ring-primary/25"
                          : "border-border bg-surface hover:border-border-strong hover:bg-surface-elevated/60",
                      )}
                    >
                      <div className="flex w-full items-center justify-between gap-2">
                        <span className="text-xs font-semibold text-foreground">
                          {voice.label}
                        </span>
                        <span
                          className={cn(
                            "text-[11px] font-medium",
                            ativa ? "text-primary" : "text-muted-foreground",
                          )}
                        >
                          {voice.gender === "female" ? t("Feminina") : t("Masculina")}
                        </span>
                      </div>
                      <span className="text-xs leading-snug text-muted-foreground">
                        {descricaoTimbreVoz(voice)}
                      </span>
                    </button>
                  );
                })}
              </div>
            </div>

            {/* Velocidade da Fala + Switches */}
            <div className="flex flex-wrap items-center justify-between gap-4 border-t pt-3.5">
              <div className="flex flex-wrap items-center gap-2">
                <span className="text-xs font-medium text-muted-foreground">
                  {t("Velocidade da fala:")}
                </span>
                <div className="inline-flex rounded-md border border-border bg-muted/20 p-0.5">
                  {SPEAKING_RATE_OPTIONS.map((rate) => {
                    const selecionado = Math.abs(speakingRate - rate) < 0.02;
                    return (
                      <button
                        key={rate}
                        type="button"
                        aria-pressed={selecionado}
                        onClick={() => {
                          setSpeakingRate(rate);
                          void salvarPreferenciasDeVoz({ speaking_rate: rate });
                        }}
                        className={cn(
                          "rounded-xs px-2.5 py-1 text-xs font-medium tabular-nums transition-colors duration-150 focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring",
                          selecionado
                            ? "bg-primary text-primary-foreground"
                            : "text-muted-foreground hover:text-foreground",
                        )}
                      >
                        {rate.toFixed(1)}x
                      </button>
                    );
                  })}
                </div>
              </div>

              <div className="flex flex-wrap items-center gap-5 text-xs">
                <div className="flex items-center gap-2">
                  <Switch
                    id="maestro-always-speak"
                    aria-label={t("Responder sempre com voz")}
                    checked={alwaysSpeak}
                    onCheckedChange={(val) => {
                      setAlwaysSpeak(val);
                      setReplyWithVoice(val);
                      void salvarPreferenciasDeVoz({ always_speak: val });
                    }}
                  />
                  <label
                    htmlFor="maestro-always-speak"
                    className="cursor-pointer font-medium text-foreground select-none"
                  >
                    {t("Responder sempre com voz")}
                  </label>
                </div>

                <div className="flex items-center gap-2">
                  <Switch
                    id="maestro-auto-listen"
                    aria-label={t("Detectar silêncio automaticamente")}
                    checked={autoListenPref}
                    onCheckedChange={(val) => {
                      setAutoListenPref(val);
                      void salvarPreferenciasDeVoz({ auto_listen: val });
                    }}
                  />
                  <label
                    htmlFor="maestro-auto-listen"
                    className="cursor-pointer text-muted-foreground select-none"
                  >
                    {t("Detectar silêncio automaticamente")}
                  </label>
                </div>
              </div>
            </div>
          </CardContent>
        </Card>
      )}

      {/* PAINEL EXPANSÍVEL B: MEMÓRIA CONTÍNUA (TRANSPARÊNCIA TOTAL DAS CAMADAS) */}
      {memoryPanelOpen && (
        <Card className="border-primary/25 shadow-xs">
          <CardHeader className="pb-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="space-y-1">
                <CardTitle className="flex items-center gap-2 text-base">
                  <Brain size={18} className="text-primary" aria-hidden />
                  {t("Memória Contínua do Maestro")}
                </CardTitle>
                <CardDescription>
                  {t(
                    "Veja e ensine exatamente o que o Maestro lembra nesta conversa, nas suas preferências pessoais e nas regras da empresa.",
                  )}
                </CardDescription>
              </div>
              <Button
                type="button"
                size="sm"
                variant="ghost"
                disabled={isLoadingMemory}
                onClick={() => {
                  void carregarMemoriaViva(activeSession?.id ?? null, false);
                }}
                className="gap-1.5 text-xs"
              >
                <ArrowsClockwise
                  size={14}
                  className={cn(isLoadingMemory && "animate-spin")}
                  aria-hidden
                />
                {t("Atualizar memória")}
              </Button>
            </div>
          </CardHeader>

          <CardContent className="grid grid-cols-1 divide-y divide-border/70 p-0 lg:grid-cols-3 lg:divide-x lg:divide-y-0">
            {/* Camada 1: Em foco nesta conversa */}
            <div className="flex flex-col justify-between gap-3 p-5">
              <div className="space-y-3">
                <div className="flex items-center gap-2">
                  <ChatsCircle size={16} className="text-primary" aria-hidden="true" />
                  <h3 className="text-sm font-semibold text-foreground">
                    {t("1. Em foco nesta conversa")}
                  </h3>
                </div>

                {chipsEmFoco.length > 0 ? (
                  <div className="flex flex-wrap gap-1.5">
                    {chipsEmFoco.map((chip) => {
                      const rotulo = rotuloChaveContexto(chip.key);
                      return (
                        <Badge key={chip.id} variant="outline" className="text-xs">
                          {rotulo ? `${rotulo}: ${chip.value}` : chip.value}
                        </Badge>
                      );
                    })}
                  </div>
                ) : (
                  <p className="text-xs leading-relaxed text-muted-foreground">
                    {t(
                      "Conforme você cita clientes, funis, propostas ou tarefas, eles ficam ancorados aqui para os próximos pedidos.",
                    )}
                  </p>
                )}

                <div className="space-y-1 border-t border-border/60 pt-3">
                  <p className="text-xs font-medium text-muted-foreground">
                    {t("Resumo vivo da sessão:")}
                  </p>
                  <p className="whitespace-pre-line text-xs leading-relaxed text-foreground">
                    {activeSession?.rolling_summary?.trim()
                      ? activeSession.rolling_summary
                      : t(
                          "Ainda não há resumo acumulado nesta conversa. Envie o primeiro comando para iniciar o histórico contínuo.",
                        )}
                  </p>
                </div>
              </div>
            </div>

            {/* Camada 2: Suas preferências pessoais */}
            <div className="flex flex-col justify-between gap-4 p-5">
              <div className="space-y-3">
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <UserCircle size={16} className="text-primary" aria-hidden="true" />
                    <h3 className="text-sm font-semibold text-foreground">
                      {t("2. Suas preferências pessoais")}
                    </h3>
                  </div>
                  <span className="text-xs font-medium text-muted-foreground tabular-nums">
                    {operatorMemories.length}
                  </span>
                </div>

                {operatorMemories.length === 0 ? (
                  <p className="text-xs leading-relaxed text-muted-foreground">
                    {t(
                      "Nenhuma preferência pessoal salva ainda. Ensine abaixo como você gosta de trabalhar.",
                    )}
                  </p>
                ) : (
                  <div className="max-h-48 divide-y divide-border/60 overflow-y-auto rounded-lg border border-border/70 bg-surface-elevated/35">
                    {operatorMemories.map((mem) => (
                      <div key={mem.id} className="p-2.5 text-xs">
                        <div className="flex items-start justify-between gap-2">
                          <div className="space-y-0.5">
                            <div className="flex flex-wrap items-center gap-1.5">
                              <span className="font-semibold text-foreground">
                                {mem.title}
                              </span>
                              <span className="text-[11px] text-muted-foreground">
                                · {rotuloCategoriaMemoria(mem.category)}
                              </span>
                            </div>
                            <p className="text-xs leading-snug text-muted-foreground">
                              {mem.content}
                            </p>
                          </div>
                          <Button
                            type="button"
                            size="sm"
                            variant="ghost"
                            disabled={archivingMemoryId === mem.id}
                            aria-label={t("Arquivar preferência")}
                            onClick={() => {
                              void handleArquivarPreferencia(mem.id);
                            }}
                            className="h-7 w-7 shrink-0 p-0 text-muted-foreground hover:text-destructive"
                          >
                            <Archive size={14} aria-hidden="true" />
                          </Button>
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>

              <div className="space-y-2 border-t border-border/60 pt-3">
                <p className="text-xs font-semibold text-foreground">
                  {t("Ensinar preferência ao Maestro")}
                </p>
                <div className="grid grid-cols-1 gap-2">
                  <select
                    aria-label={t("Categoria da preferência")}
                    value={newPrefCategory}
                    onChange={(e) =>
                      setNewPrefCategory(e.target.value as OperatorMemoryCategory)
                    }
                    className="h-8 rounded-md border border-border bg-surface px-2.5 text-xs text-foreground focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring"
                  >
                    <option value="preferencia">{t("Preferência")}</option>
                    <option value="rotina">{t("Rotina")}</option>
                    <option value="apelido_atalho">{t("Apelido / Atalho")}</option>
                    <option value="contexto_pessoal">{t("Contexto pessoal")}</option>
                  </select>
                  <Input
                    value={newPrefTitle}
                    onChange={(e) => setNewPrefTitle(e.target.value)}
                    placeholder={t("Título curto (ex.: Resumo matinal)")}
                    aria-label={t("Título curto (ex.: Resumo matinal)")}
                    className="h-8 bg-surface text-xs"
                  />
                  <Textarea
                    value={newPrefContent}
                    onChange={(e) => setNewPrefContent(e.target.value)}
                    rows={2}
                    placeholder={t(
                      "Instrução (ex.: Sempre priorize negócios acima de R$ 20 mil e responda em tópicos curtos)",
                    )}
                    aria-label={t(
                      "Instrução (ex.: Sempre priorize negócios acima de R$ 20 mil e responda em tópicos curtos)",
                    )}
                    className="bg-surface text-xs"
                  />
                  <Button
                    type="button"
                    size="sm"
                    disabled={
                      !newPrefTitle.trim() || !newPrefContent.trim() || isSavingPref
                    }
                    onClick={() => {
                      void handleSalvarPreferenciaOperador();
                    }}
                    className="h-8 gap-1.5 text-xs"
                  >
                    {isSavingPref ? (
                      <CircleNotch size={13} className="animate-spin" aria-hidden="true" />
                    ) : (
                      <Plus size={13} weight="bold" aria-hidden="true" />
                    )}
                    {t("Salvar preferência")}
                  </Button>
                </div>
              </div>
            </div>

            {/* Camada 3: Memória institucional da empresa */}
            <div className="flex flex-col justify-between gap-4 p-5">
              <div className="space-y-3">
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <Buildings size={16} className="text-primary" aria-hidden="true" />
                    <h3 className="text-sm font-semibold text-foreground">
                      {t("3. Memória institucional da empresa")}
                    </h3>
                  </div>
                  {orgPolicyVersion !== null && (
                    <span className="text-xs font-medium text-muted-foreground tabular-nums">
                      v{orgPolicyVersion}
                    </span>
                  )}
                </div>

                {orgPolicyDocument ? (
                  <div className="rounded-lg bg-surface-elevated/55 p-3 text-xs">
                    <p className="mb-1 flex items-center gap-1.5 font-semibold text-foreground">
                      <BookOpen size={13} className="text-primary" aria-hidden="true" />
                      {t("Política Principal da Empresa")}
                    </p>
                    <p className="line-clamp-4 whitespace-pre-line text-xs leading-relaxed text-muted-foreground">
                      {orgPolicyDocument}
                    </p>
                  </div>
                ) : (
                  <p className="text-xs leading-relaxed text-muted-foreground">
                    {t(
                      "Diretrizes e regras institucionais consultadas pelo Maestro e pelos 8 especialistas antes de agir.",
                    )}
                  </p>
                )}

                {orgMemoryEntries.length > 0 && (
                  <div className="max-h-40 divide-y divide-border/60 overflow-y-auto rounded-lg border border-border/70 bg-surface-elevated/35">
                    {orgMemoryEntries.map((entry) => (
                      <div key={entry.id} className="p-2.5 text-xs">
                        <p className="font-semibold text-foreground">{entry.title}</p>
                        <p className="mt-0.5 text-xs leading-snug text-muted-foreground">
                          {entry.body}
                        </p>
                      </div>
                    ))}
                  </div>
                )}
              </div>

              {canManageOrgMemory ? (
                <div className="space-y-2 border-t border-border/60 pt-3">
                  <p className="text-xs font-semibold text-foreground">
                    {t("Nova regra institucional")}
                  </p>
                  <Input
                    value={newOrgRuleTitle}
                    onChange={(e) => setNewOrgRuleTitle(e.target.value)}
                    placeholder={t("Título da regra (ex.: Alçada de desconto)")}
                    aria-label={t("Título da regra (ex.: Alçada de desconto)")}
                    className="h-8 bg-surface text-xs"
                  />
                  <Textarea
                    value={newOrgRuleBody}
                    onChange={(e) => setNewOrgRuleBody(e.target.value)}
                    rows={2}
                    placeholder={t(
                      "Regra da empresa (ex.: Descontos acima de 10% exigem aprovação da diretoria comercial)",
                    )}
                    aria-label={t(
                      "Regra da empresa (ex.: Descontos acima de 10% exigem aprovação da diretoria comercial)",
                    )}
                    className="bg-surface text-xs"
                  />
                  <Button
                    type="button"
                    size="sm"
                    variant="secondary"
                    disabled={
                      !newOrgRuleTitle.trim() ||
                      !newOrgRuleBody.trim() ||
                      isSavingOrgRule
                    }
                    onClick={() => {
                      void handleSalvarRegraInstitucional();
                    }}
                    className="h-8 w-full gap-1.5 text-xs"
                  >
                    {isSavingOrgRule ? (
                      <CircleNotch size={13} className="animate-spin" aria-hidden="true" />
                    ) : (
                      <Plus size={13} weight="bold" aria-hidden="true" />
                    )}
                    {t("Salvar regra da empresa")}
                  </Button>
                </div>
              ) : (
                <p className="border-t border-border/60 pt-2.5 text-xs text-muted-foreground">
                  {t("Gestores e administradores podem cadastrar novas regras da empresa.")}
                </p>
              )}
            </div>
          </CardContent>
        </Card>
      )}

      {/* 1. COMPOSITOR MULTIMODAL DE COMANDO ÚNICO */}
      <Card className="border-border bg-surface shadow-xs">
        <CardHeader className="pb-3">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex min-w-0 items-center gap-3">
              <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-accent-soft text-primary">
                <Sparkle size={18} weight="fill" aria-hidden="true" />
              </span>
              <div className="min-w-0">
                <CardTitle className="text-base">{t("Comando Único Multimodal")}</CardTitle>
                <CardDescription className="max-w-[68ch]">
                  {t(
                    "Descreva em linguagem natural ou fale por áudio o que precisa acontecer no CRM, Agenda, Funil ou Financeiro.",
                  )}
                </CardDescription>
              </div>
            </div>

            <div className="flex items-center gap-2 text-xs text-muted-foreground">
              <Switch
                id="maestro-reply-voice"
                aria-label={t("Responder também em áudio")}
                checked={replyWithVoice}
                onCheckedChange={setReplyWithVoice}
              />
              <label htmlFor="maestro-reply-voice" className="cursor-pointer select-none">
                {t("Responder também em áudio")}
              </label>
            </div>
          </div>
        </CardHeader>

        <CardContent className="space-y-4">
          <Textarea
            value={commandText}
            aria-label={t("Comando Único Multimodal")}
            onChange={(e) => {
              setCommandText(e.target.value);
              if (!e.target.value.trim()) setInputMode("text");
            }}
            onKeyDown={(e) => {
              if ((e.metaKey || e.ctrlKey) && e.key === "Enter") {
                e.preventDefault();
                void handleEnviarMissao();
              }
            }}
            rows={3}
            disabled={isSubmitting}
            placeholder={t(
              "Ex.: Verifique os negócios parados há mais de 7 dias no funil comercial, agende tarefas para os responsáveis e me traga o diagnóstico...",
            )}
            className="resize-y leading-relaxed"
          />

          <div className="flex flex-wrap items-center justify-between gap-3">
            {/* Controles de gravação de voz */}
            <div className="flex flex-wrap items-center gap-2">
              {voz.isRecording ? (
                <div className="flex items-center gap-2 rounded-md border border-destructive/30 bg-error-bg/40 px-3 py-1.5">
                  <span
                    className="h-2.5 w-2.5 animate-pulse rounded-full bg-destructive"
                    aria-hidden="true"
                  />
                  <span className="text-xs font-semibold text-destructive tabular-nums">
                    {t("Gravando")} {formatarSegundos(voz.elapsedSeconds)}
                  </span>
                  <div className="hidden h-1.5 w-16 overflow-hidden rounded-full bg-destructive/20 sm:block">
                    <div
                      className="h-full rounded-full bg-destructive transition-[width] duration-75 ease-out"
                      style={{ width: `${Math.max(8, voz.audioLevel)}%` }}
                    />
                  </div>
                  <Button
                    type="button"
                    size="sm"
                    variant="ghost"
                    className="h-7 px-2 text-xs text-destructive"
                    onClick={() => voz.cancelRecording()}
                  >
                    <Trash size={14} aria-hidden="true" />
                    {t("Descartar")}
                  </Button>
                  <Button
                    type="button"
                    size="sm"
                    variant="secondary"
                    className="h-7 gap-1 px-2.5 text-xs"
                    onClick={() => {
                      void voz.stopRecording();
                    }}
                  >
                    <Check size={14} weight="bold" aria-hidden="true" />
                    {handsFreeMode ? t("Enviar agora") : t("Concluir e transcrever")}
                  </Button>
                </div>
              ) : (
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  className="gap-2"
                  disabled={voz.isTranscribing || isSubmitting}
                  onClick={() => {
                    void voz.startRecording({
                      autoStopOnSilence: handsFreeMode || autoListenPref,
                    });
                  }}
                >
                  {voz.isTranscribing ? (
                    <>
                      <CircleNotch size={16} className="animate-spin" aria-hidden="true" />
                      {t("Transcrevendo com glossário da empresa...")}
                    </>
                  ) : (
                    <>
                      <Microphone size={16} weight="fill" aria-hidden="true" />
                      {t("Gravar comando por voz")}
                    </>
                  )}
                </Button>
              )}

              {inputMode === "audio" && commandText.trim().length > 0 && (
                <Badge variant="info">
                  <Waveform size={12} aria-hidden="true" />
                  {t("Capturado por voz")}
                </Badge>
              )}
            </div>

            <div className="flex items-center gap-2">
              {commandText.trim().length > 0 && !isSubmitting && (
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  onClick={() => {
                    setCommandText("");
                    setInputMode("text");
                  }}
                >
                  {t("Limpar")}
                </Button>
              )}
              <Button
                type="button"
                disabled={
                  !commandText.trim() ||
                  isSubmitting ||
                  voz.isRecording ||
                  voz.isTranscribing
                }
                onClick={() => {
                  void handleEnviarMissao();
                }}
                className="gap-2"
              >
                {isSubmitting ? (
                  <>
                    <CircleNotch size={16} className="animate-spin" aria-hidden="true" />
                    {t("Orquestrando missão...")}
                  </>
                ) : (
                  <>
                    <PaperPlaneTilt size={16} weight="fill" aria-hidden="true" />
                    {t("Executar missão")}
                  </>
                )}
              </Button>
            </div>
          </div>

          {/* Atalhos de exemplos multi-setor */}
          <div className="space-y-2 border-t border-border/70 pt-3">
            <p className="text-xs font-medium text-muted-foreground">
              {t("Exemplos rápidos multi-setor (clique para preencher):")}
            </p>
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-4">
              {exemplosMultiSetor.map((ex) => (
                <button
                  key={ex.id}
                  type="button"
                  onClick={() => {
                    setInputMode("text");
                    setCommandText(ex.comando);
                  }}
                  className="flex flex-col items-start gap-1 rounded-lg bg-surface-elevated/55 p-3 text-left transition-[background-color,transform] duration-150 ease-out hover:bg-surface-elevated active:scale-[0.99] focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring"
                >
                  <span className="text-xs font-semibold text-foreground">{ex.setor}</span>
                  <span className="line-clamp-2 text-xs leading-snug text-muted-foreground">
                    {ex.comando}
                  </span>
                </button>
              ))}
            </div>
          </div>
        </CardContent>
      </Card>

      {/* 2. HISTÓRICO E EXECUÇÃO EM TEMPO REAL (ONDAS DAG + INSPETOR + CONFIRMAÇÃO / UNDO) */}
      <div className="grid grid-cols-1 items-start gap-5 lg:grid-cols-12">
        {/* Coluna Esquerda: Histórico de Missões */}
        <Card className="border-border bg-surface shadow-xs lg:col-span-4">
          <CardHeader className="border-b border-border/70 pb-3">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-baseline gap-2">
                <CardTitle className="text-base">{t("Missões Recentes")}</CardTitle>
                <span className="text-xs font-medium text-muted-foreground tabular-nums">
                  {missions.length}
                </span>
              </div>
              <Button
                type="button"
                size="sm"
                variant="ghost"
                disabled={isRefreshing}
                onClick={() => {
                  void atualizarMissoes(false);
                }}
                aria-label={t("Atualizar missões")}
              >
                <ArrowsClockwise
                  size={15}
                  className={cn(isRefreshing && "animate-spin")}
                  aria-hidden="true"
                />
              </Button>
            </div>
          </CardHeader>

          <CardContent className="p-3">
            {missions.length === 0 ? (
              <p className="py-10 text-center text-xs text-muted-foreground">
                {t("Nenhuma missão enviada ainda. Use o compositor acima para começar.")}
              </p>
            ) : (
              <ul className="max-h-[640px] space-y-2 overflow-y-auto pr-1">
                {missions.map((mission) => {
                  const selecionada = selectedMission?.id === mission.id;
                  const st = rotuloStatusMissao(mission.status);
                  const tocandoEsta = isPlayingVoice && playingMissionId === mission.id;
                  const carregandoAudioDesta = loadingTtsKey === mission.id;
                  const dataFormatada = new Date(mission.created_at).toLocaleString(tagIdioma, {
                    dateStyle: "short",
                    timeStyle: "short",
                  });

                  return (
                    <li
                      key={mission.id}
                      className={cn(
                        "rounded-lg border transition-[border-color,background-color,box-shadow] duration-150 ease-out",
                        selecionada
                          ? "border-primary/50 bg-accent-soft/30 ring-1 ring-primary/20"
                          : "border-border/70 bg-surface hover:border-border-strong hover:bg-surface-elevated/45",
                      )}
                    >
                      <button
                        type="button"
                        aria-pressed={selecionada}
                        onClick={() => setSelectedMissionId(mission.id)}
                        className="flex w-full flex-col items-start gap-2 rounded-t-lg p-3 text-left focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
                      >
                        <div className="flex w-full items-center justify-between gap-2">
                          <Badge variant={st.variant}>{st.label}</Badge>
                          <span className="text-xs text-muted-foreground tabular-nums">
                            {dataFormatada}
                          </span>
                        </div>

                        <p className="line-clamp-2 text-xs font-medium leading-relaxed text-foreground">
                          {mission.raw_text}
                        </p>
                      </button>

                      <div className="flex w-full items-center justify-between gap-2 border-t border-border/50 px-3 py-2 text-xs text-muted-foreground">
                        <span className="tabular-nums">
                          {mission.input_mode === "audio" ? t("Voz") : t("Texto")} ·{" "}
                          {mission.steps.length} {t("passos")}
                        </span>
                        <div className="flex items-center gap-2">
                          {mission.final_summary && (
                            <Button
                              type="button"
                              size="sm"
                              variant={tocandoEsta ? "secondary" : "ghost"}
                              disabled={Boolean(loadingTtsKey && !carregandoAudioDesta)}
                              onClick={() => {
                                void handleOuvirMissao(mission);
                              }}
                              className="h-6 gap-1 px-2 text-xs"
                            >
                              {carregandoAudioDesta ? (
                                <CircleNotch size={12} className="animate-spin" aria-hidden="true" />
                              ) : tocandoEsta ? (
                                <Pause size={12} weight="fill" aria-hidden="true" />
                              ) : (
                                <Play size={12} weight="fill" aria-hidden="true" />
                              )}
                              {tocandoEsta ? t("Parar áudio") : t("Ouvir resposta")}
                            </Button>
                          )}
                          {mission.cost_cents > 0 && (
                            <span className="tabular-nums">
                              US$ {(mission.cost_cents / 100).toFixed(2)}
                            </span>
                          )}
                        </div>
                      </div>
                    </li>
                  );
                })}
              </ul>
            )}
          </CardContent>
        </Card>

        {/* Coluna Direita: Execução da Missão Selecionada */}
        <Card className="border-border bg-surface shadow-xs lg:col-span-8">
          {!selectedMission ? (
            <CardContent className="flex min-h-[340px] flex-col items-center justify-center p-8 text-center">
              <Sparkle size={28} className="mb-2 text-muted-foreground" aria-hidden="true" />
              <p className="text-sm font-medium text-foreground">
                {t("Selecione ou envie uma missão para inspecionar o grafo de execução")}
              </p>
              <p className="mt-1 max-w-[54ch] text-xs leading-relaxed text-muted-foreground">
                {t(
                  "Aqui você acompanha cada onda do DAG, os recibos das ferramentas chamadas, o veredito do Inspetor e os botões de confirmação ou reversão.",
                )}
              </p>
            </CardContent>
          ) : (
            <>
              <CardHeader className="space-y-3 border-b border-border/70 pb-4">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex flex-wrap items-center gap-2">
                    <Badge variant={rotuloStatusMissao(selectedMission.status).variant}>
                      {ACTIVE_MISSION_STATUSES.has(selectedMission.status) && (
                        <CircleNotch size={12} className="animate-spin" aria-hidden="true" />
                      )}
                      {rotuloStatusMissao(selectedMission.status).label}
                    </Badge>
                    <span className="text-xs font-medium text-muted-foreground">
                      {selectedMission.input_mode === "audio"
                        ? t("Entrada por voz")
                        : t("Entrada por texto")}
                    </span>
                    <span className="text-xs text-muted-foreground" aria-hidden="true">
                      ·
                    </span>
                    <span className="flex items-center gap-1 text-xs text-muted-foreground tabular-nums">
                      <Clock size={13} aria-hidden="true" />
                      {new Date(selectedMission.created_at).toLocaleString(tagIdioma, {
                        dateStyle: "short",
                        timeStyle: "medium",
                      })}
                    </span>
                  </div>

                  <div className="flex items-center gap-2.5 text-xs text-muted-foreground tabular-nums">
                    <span>
                      {(selectedMission.tokens_in + selectedMission.tokens_out).toLocaleString(
                        tagIdioma,
                      )}{" "}
                      {t("tokens")}
                    </span>
                    {selectedMission.steps.some((s) => s.undo_status === "available") && (
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        disabled={Boolean(undoingStepKey)}
                        onClick={() => {
                          void handleDesfazerPasso(selectedMission.id);
                        }}
                        className="h-7 gap-1.5 text-xs"
                      >
                        <ArrowBendUpLeft size={13} aria-hidden="true" />
                        {t("Desfazer missão")}
                      </Button>
                    )}
                  </div>
                </div>

                <div>
                  <p className="text-xs font-medium text-muted-foreground">
                    {t("Ordem recebida")}
                  </p>
                  <p className="mt-1 max-w-[68ch] text-sm font-medium leading-relaxed text-foreground">
                    {selectedMission.raw_text}
                  </p>
                </div>
              </CardHeader>

              <CardContent className="space-y-5 pt-5">
                {/* Erro global da missão */}
                {selectedMission.error_message && (
                  <div
                    role="alert"
                    className="flex items-start gap-2.5 rounded-lg border border-error/35 bg-error-bg p-3.5 text-xs text-error-fg"
                  >
                    <XCircle size={16} className="mt-0.5 shrink-0" aria-hidden="true" />
                    <div className="max-w-[68ch]">
                      <p className="font-semibold">{t("Motivo da interrupção")}</p>
                      <p className="mt-0.5 leading-relaxed">{selectedMission.error_message}</p>
                    </div>
                  </div>
                )}

                {/* Resumo Executivo Final + Botão Ouvir Resposta */}
                {selectedMission.final_summary && (
                  <div className="rounded-lg border border-primary/25 bg-accent-soft/25 p-4">
                    <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
                      <div className="flex items-center gap-1.5 text-xs font-semibold text-primary">
                        <CheckCircle size={15} weight="fill" aria-hidden="true" />
                        {t("Síntese Executiva do Maestro")}
                      </div>
                      <Button
                        type="button"
                        size="sm"
                        variant={
                          isPlayingVoice && playingMissionId === selectedMission.id
                            ? "secondary"
                            : "outline"
                        }
                        disabled={Boolean(
                          loadingTtsKey && loadingTtsKey !== selectedMission.id,
                        )}
                        onClick={() => {
                          void handleOuvirMissao(selectedMission);
                        }}
                        className="h-7 gap-1.5 text-xs"
                      >
                        {loadingTtsKey === selectedMission.id ? (
                          <CircleNotch size={13} className="animate-spin" aria-hidden="true" />
                        ) : isPlayingVoice && playingMissionId === selectedMission.id ? (
                          <Pause size={13} weight="fill" aria-hidden="true" />
                        ) : (
                          <Play size={13} weight="fill" aria-hidden="true" />
                        )}
                        {isPlayingVoice && playingMissionId === selectedMission.id
                          ? t("Parar áudio")
                          : t("Ouvir resposta")}
                      </Button>
                    </div>
                    <p className="max-w-[68ch] whitespace-pre-line text-sm leading-relaxed text-foreground">
                      {selectedMission.final_summary}
                    </p>
                  </div>
                )}

                {/* Selo de Revisão do Inspetor */}
                {vereditoInspetor.hasVerdict && (
                  <div
                    className={cn(
                      "rounded-lg border p-3.5",
                      vereditoInspetor.approved === false
                        ? "border-warning/40 bg-warning-bg"
                        : "border-border bg-surface-elevated/45",
                    )}
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex items-center gap-2 text-xs font-semibold text-foreground">
                        <ShieldCheck
                          size={16}
                          weight="fill"
                          className="text-primary"
                          aria-hidden="true"
                        />
                        {t("Auditoria de Qualidade do Inspetor")}
                      </div>
                      {vereditoInspetor.approved !== null && (
                        <Badge variant={vereditoInspetor.approved ? "success" : "warning"}>
                          {vereditoInspetor.approved
                            ? t("Aprovado pelo Inspetor")
                            : t("Ressalvas apontadas")}
                        </Badge>
                      )}
                    </div>
                    {vereditoInspetor.summary && (
                      <p className="mt-1.5 max-w-[68ch] text-xs leading-relaxed text-muted-foreground">
                        {vereditoInspetor.summary}
                      </p>
                    )}
                    {vereditoInspetor.issues.length > 0 && (
                      <ul className="mt-2 max-w-[68ch] list-disc space-y-1 pl-4 text-xs leading-relaxed text-muted-foreground">
                        {vereditoInspetor.issues.map((issue, idx) => (
                          <li key={idx}>{issue}</li>
                        ))}
                      </ul>
                    )}
                  </div>
                )}

                {/* Grafo de Ondas (DAG) */}
                <div className="space-y-4">
                  <div className="flex items-center gap-2 text-sm font-semibold text-foreground">
                    <FlowArrow size={16} className="text-primary" aria-hidden="true" />
                    <h3>{t("Grafo de Execução em Ondas (DAG)")}</h3>
                  </div>

                  {ondasDaMissaoSelecionada.length === 0 ? (
                    <div className="rounded-lg border border-dashed border-border p-6 text-center text-xs text-muted-foreground">
                      {ACTIVE_MISSION_STATUSES.has(selectedMission.status)
                        ? t("O Maestro está montando o plano de ondas para esta missão...")
                        : t("Nenhum passo registrado para esta missão.")}
                    </div>
                  ) : (
                    ondasDaMissaoSelecionada.map(([waveIdx, waveSteps]) => (
                      <div key={waveIdx} className="space-y-2.5">
                        <div className="flex items-center gap-2">
                          <span className="inline-flex items-center rounded-md bg-surface-elevated px-2 py-0.5 text-xs font-semibold text-foreground tabular-nums">
                            {t("Onda")} {waveIdx + 1}
                          </span>
                          <span className="text-xs text-muted-foreground">
                            {waveSteps.length === 1
                              ? t("Execução direta")
                              : t("Execução paralela de especialistas")}
                          </span>
                        </div>

                        <div className="divide-y divide-border/70 rounded-lg border border-border bg-surface">
                          {waveSteps.map((step) => {
                            const statusInfo = rotuloStatusPasso(step.status);
                            const riscoInfo = rotuloRiscoPasso(step.risk_level);
                            const receipts = extrairRecibosDeFerramentas(step.tool_calls);
                            const specialistAgent = agentePorPapel.get(step.specialist_key);
                            const stepAgentId = step.agent_id ?? specialistAgent?.id ?? null;
                            const stepAgentName =
                              specialistAgent?.name ?? step.specialist_key;
                            const aguardandoConfirmacao =
                              step.status === "awaiting_confirmation";
                            const podeDesfazer = step.undo_status === "available";
                            const foiDesfeito =
                              step.status === "undone" || step.undo_status === "undone";

                            const lockKey = `${selectedMission.id}:${step.id}`;
                            const confirmandoEste = confirmingStepKey === lockKey;
                            const desfazendoEste = undoingStepKey === lockKey;

                            return (
                              <div
                                key={step.id}
                                className={cn(
                                  "p-4 transition-colors duration-150",
                                  aguardandoConfirmacao && "bg-warning-bg/50",
                                )}
                              >
                                <div className="flex flex-wrap items-start justify-between gap-3">
                                  <div className="min-w-0 flex-1 space-y-1">
                                    <div className="flex flex-wrap items-center gap-2">
                                      <span className="text-sm font-semibold text-foreground">
                                        {step.title}
                                      </span>
                                      <Badge variant={statusInfo.variant}>
                                        {statusInfo.label}
                                      </Badge>
                                      <Badge variant={riscoInfo.variant}>
                                        {riscoInfo.label}
                                      </Badge>
                                      {foiDesfeito && (
                                        <Badge variant="neutral">{t("Desfeito")}</Badge>
                                      )}
                                    </div>

                                    <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
                                      <span>{t("Especialista:")}</span>
                                      {stepAgentId ? (
                                        <Link
                                          href={`/app/ai/agents/${stepAgentId}`}
                                          className="inline-flex items-center gap-1 font-medium text-primary hover:underline focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring rounded-xs"
                                        >
                                          {stepAgentName}
                                          <ArrowSquareOut size={12} aria-hidden="true" />
                                        </Link>
                                      ) : (
                                        <span className="font-medium text-foreground">
                                          {stepAgentName}
                                        </span>
                                      )}

                                      {step.depends_on.length > 0 && (
                                        <span>
                                          · {t("Depende de:")} {step.depends_on.join(", ")}
                                        </span>
                                      )}
                                    </div>
                                  </div>

                                  {/* Botão Desfazer em passos reversíveis */}
                                  {podeDesfazer && !aguardandoConfirmacao && (
                                    <Button
                                      type="button"
                                      size="sm"
                                      variant="outline"
                                      disabled={Boolean(undoingStepKey)}
                                      onClick={() => {
                                        void handleDesfazerPasso(selectedMission.id, step.id);
                                      }}
                                      className="h-7 shrink-0 gap-1.5 text-xs"
                                    >
                                      {desfazendoEste ? (
                                        <CircleNotch
                                          size={13}
                                          className="animate-spin"
                                          aria-hidden="true"
                                        />
                                      ) : (
                                        <ArrowBendUpLeft size={13} aria-hidden="true" />
                                      )}
                                      {t("Desfazer")}
                                    </Button>
                                  )}
                                </div>

                                <p className="mt-2 max-w-[68ch] text-xs leading-relaxed text-muted-foreground">
                                  {step.instruction}
                                </p>

                                {/* Cartão Semântico de Alerta para Confirmação de Passo Crítico */}
                                {aguardandoConfirmacao && (
                                  <div className="mt-3 flex flex-wrap items-center justify-between gap-3 rounded-lg border border-warning/45 bg-warning-bg p-3.5">
                                    <div className="min-w-0 flex-1 space-y-1">
                                      <div className="flex items-center gap-1.5 text-xs font-semibold text-warning-fg">
                                        <Warning size={15} weight="fill" aria-hidden="true" />
                                        {t("Ação crítica aguardando sua autorização")}
                                      </div>
                                      {step.confirmation_preview && (
                                        <p className="max-w-[68ch] text-xs leading-relaxed text-foreground">
                                          {step.confirmation_preview}
                                        </p>
                                      )}
                                    </div>

                                    <Button
                                      type="button"
                                      size="sm"
                                      disabled={Boolean(confirmingStepKey)}
                                      onClick={() => {
                                        void handleConfirmarPasso(selectedMission.id, step.id);
                                      }}
                                      className="shrink-0 gap-1.5"
                                    >
                                      {confirmandoEste ? (
                                        <CircleNotch
                                          size={14}
                                          className="animate-spin"
                                          aria-hidden="true"
                                        />
                                      ) : (
                                        <Check size={14} weight="bold" aria-hidden="true" />
                                      )}
                                      {t("Confirmar (SIM)")}
                                    </Button>
                                  </div>
                                )}

                                {/* Resumo do Passo */}
                                {step.summary && (
                                  <div className="mt-3 max-w-[68ch] rounded-md bg-surface-elevated/60 p-3 text-xs leading-relaxed text-foreground">
                                    {step.summary}
                                  </div>
                                )}

                                {/* Erro do Passo */}
                                {step.error_message && (
                                  <div
                                    role="alert"
                                    className="mt-3 max-w-[68ch] rounded-md border border-error/35 bg-error-bg p-3 text-xs leading-relaxed text-error-fg"
                                  >
                                    {step.error_message}
                                  </div>
                                )}

                                {/* Recibos das Ferramentas Chamadas */}
                                {receipts.length > 0 && (
                                  <div className="mt-3 space-y-1.5 border-t border-border/60 pt-2.5">
                                    <p className="text-xs font-medium text-muted-foreground tabular-nums">
                                      {t("Recibos de ferramentas executadas")} ({receipts.length})
                                    </p>
                                    <div className="flex flex-wrap gap-1.5">
                                      {receipts.map((rc, rIdx) => (
                                        <div
                                          key={`${rc.name}-${rIdx}`}
                                          className="inline-flex items-center gap-1.5 rounded-md bg-surface-elevated px-2 py-1 text-xs"
                                        >
                                          <span className="font-mono text-[11px] font-medium text-foreground">
                                            {rc.name}
                                          </span>
                                          {rc.summary && (
                                            <span className="max-w-[260px] truncate text-muted-foreground">
                                              · {rc.summary}
                                            </span>
                                          )}
                                        </div>
                                      ))}
                                    </div>
                                  </div>
                                )}
                              </div>
                            );
                          })}
                        </div>
                      </div>
                    ))
                  )}
                </div>
              </CardContent>
            </>
          )}
        </Card>
      </div>

      {/* 3. PAINEL DO ESQUADRÃO DE ESPECIALISTAS */}
      <Card className="border-border bg-surface shadow-xs">
        <CardHeader className="border-b border-border/70 pb-4">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div className="min-w-0 space-y-1">
              <div className="flex flex-wrap items-center gap-2.5">
                <CardTitle className="text-base">{t("Esquadrão de Especialistas")}</CardTitle>
                <Badge variant={qtdPublicados > 0 ? "success" : "warning"} className="tabular-nums">
                  {qtdPublicados} {t("ativos")}
                </Badge>
                <span className="text-xs text-muted-foreground">
                  {defaultProvider} · {defaultModel}
                </span>
              </div>
              <CardDescription className="max-w-[68ch]">
                {t(
                  "Agentes nativos publicados na sua conta que executam cada onda da missão sob supervisão do Maestro e do Inspetor.",
                )}
              </CardDescription>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              {credencialValidada ? (
                <span className="inline-flex items-center gap-1.5 text-xs text-muted-foreground tabular-nums">
                  <Key size={13} aria-hidden="true" />
                  {credencialValidada.label}
                  {credencialValidada.api_key_last4
                    ? ` (•••• ${credencialValidada.api_key_last4})`
                    : ""}
                </span>
              ) : (
                <Badge variant="warning">
                  <Warning size={12} aria-hidden="true" />
                  {t("Sem chave OpenAI conectada")}
                </Badge>
              )}

              {canManageSquad && credenciaisDoEsquadrao.length > 1 && (
                <select
                  aria-label={t("Credencial OpenAI do Esquadrão")}
                  value={selectedCredentialId}
                  onChange={(e) => setSelectedCredentialId(e.target.value)}
                  className="h-8 rounded-md border border-border bg-surface px-2.5 text-xs text-foreground focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring"
                >
                  {credenciaisDoEsquadrao.map((cred) => (
                    <option key={cred.id} value={cred.id}>
                      {cred.label}
                      {cred.api_key_last4 ? ` (•••• ${cred.api_key_last4})` : ""}
                    </option>
                  ))}
                </select>
              )}

              {canManageSquad && (
                <Button
                  type="button"
                  size="sm"
                  variant={squadAgents.length === 0 ? "default" : "outline"}
                  disabled={isSyncingSquad}
                  onClick={() => {
                    void handleSincronizarEsquadrao();
                  }}
                  className="gap-1.5"
                >
                  <ArrowsClockwise
                    size={15}
                    className={cn(isSyncingSquad && "animate-spin")}
                    aria-hidden="true"
                  />
                  {isSyncingSquad ? t("Sincronizando...") : t("Sincronizar Esquadrão")}
                </Button>
              )}
            </div>
          </div>
        </CardHeader>

        <CardContent className="pt-5">
          {membrosDoEsquadrao.length === 0 ? (
            <div className="rounded-lg border border-dashed border-border p-6 text-center text-sm text-muted-foreground">
              <p className="font-medium text-foreground">
                {t("O Esquadrão de Especialistas ainda não foi sincronizado nesta empresa.")}
              </p>
              <p className="mx-auto mt-1 max-w-[54ch] text-xs leading-relaxed">
                {canManageSquad
                  ? t(
                      "Clique em 'Sincronizar Esquadrão' para provisionar o Maestro, os Especialistas setoriais e o Inspetor.",
                    )
                  : t(
                      "Solicite a um administrador da conta para sincronizar o Esquadrão de Especialistas.",
                    )}
              </p>
            </div>
          ) : (
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
              {membrosDoEsquadrao.map((item) => {
                const ag = item.agent;
                const publicado = Boolean(ag?.published_version_id) && Boolean(ag?.is_active);
                const modeloEfetivo =
                  ag?.versao_publicada?.model ?? ag?.model ?? defaultModel;

                return (
                  <div
                    key={item.key}
                    className="flex flex-col justify-between gap-3 rounded-lg bg-surface-elevated/45 p-3.5 transition-colors duration-150 hover:bg-surface-elevated/80"
                  >
                    <div className="space-y-1.5">
                      <div className="flex items-start justify-between gap-2">
                        <div className="flex min-w-0 items-center gap-2">
                          <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-md bg-surface text-primary shadow-xs">
                            <Robot size={15} aria-hidden="true" />
                          </span>
                          <div className="min-w-0">
                            <p className="truncate text-sm font-semibold leading-tight text-foreground">
                              {item.displayName}
                            </p>
                            <p className="truncate font-mono text-[11px] text-muted-foreground">
                              {modeloEfetivo}
                            </p>
                          </div>
                        </div>

                        {ag ? (
                          <Badge variant={publicado ? "success" : "warning"}>
                            {publicado ? t("Publicado") : t("Rascunho")}
                          </Badge>
                        ) : (
                          <Badge variant="neutral">{t("Pendente")}</Badge>
                        )}
                      </div>

                      {item.description && (
                        <p className="line-clamp-2 text-xs leading-relaxed text-muted-foreground">
                          {item.description}
                        </p>
                      )}
                    </div>

                    {ag && (
                      <div className="mt-auto flex items-center justify-end border-t border-border/50 pt-2">
                        <Link
                          href={`/app/ai/agents/${ag.id}`}
                          className="inline-flex items-center gap-1 rounded-xs text-xs font-medium text-primary hover:underline focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring"
                        >
                          {t("Abrir agente")}
                          <ArrowSquareOut size={13} aria-hidden="true" />
                        </Link>
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
