/**
 * Contratos centrais do Maestro — Orquestrador Geral e Esquadrão de Especialistas.
 *
 * Mantém tipagem estrita alinhada às tabelas `maestro_missions` e
 * `maestro_mission_steps` sem acoplar a nenhum provedor de canal nem marca fixa.
 */
import type { Role } from "@/lib/auth/types";
import type { ModuloOpcional } from "@/lib/instalacao/modulos";
import type { McpToolCategory, McpToolDefinition } from "@/lib/mcp/types";
import type { CapacidadeDaOrganizacao } from "@/lib/organizacao/capacidades";

export const DEFAULT_MAESTRO_PROVIDER = "openai";
export const DEFAULT_MAESTRO_MODEL = "gpt-6.1-sol";
export const DEFAULT_MAESTRO_SPECIALIST_MODEL = "gpt-6.1-terra";

export const MAESTRO_ORCHESTRATOR_KEY = "maestro_orchestrator" as const;

export const SPECIALIST_KEYS = [
  "esp_atendimento",
  "esp_comercial",
  "esp_agenda_tarefas",
  "esp_receita_erp",
  "esp_crescimento",
  "esp_arquitetura_ia",
  "esp_governanca_dados",
  "esp_plataforma_saas",
] as const;

export type SpecialistKey = (typeof SPECIALIST_KEYS)[number];

export type MaestroOriginChannel = "web" | "whatsapp" | "api";
export type MaestroInputMode = "text" | "audio";
export type MaestroRiskLevel = "seguro" | "atencao" | "critico";

export type MaestroMissionStatus =
  | "queued"
  | "planning"
  | "running"
  | "awaiting_confirmation"
  | "reviewing"
  | "completed"
  | "partial"
  | "failed"
  | "cancelled"
  | "undone";

export type MaestroStepStatus =
  | "pending"
  | "running"
  | "awaiting_confirmation"
  | "completed"
  | "failed"
  | "skipped"
  | "undone";

export type MaestroUndoStatus = "not_applicable" | "available" | "undone" | "failed";

/** Contexto ativo da tela aberta no momento em que o usuário acionou o Maestro. */
export interface MaestroActiveContext {
  pathname?: string | null;
  screenModule?: string | null;
  leadId?: string | null;
  contactId?: string | null;
  conversationId?: string | null;
  pipelineId?: string | null;
  proposalId?: string | null;
  productId?: string | null;
  agentId?: string | null;
  companyId?: string | null;
}

export interface BlueprintCustomField {
  key: string;
  label: string;
  fieldType: string;
  required: boolean;
}

export interface BlueprintStage {
  id: string;
  name: string;
  slug: string;
  position: number;
  isWon: boolean;
  isLost: boolean;
}

export interface BlueprintPipeline {
  id: string;
  name: string;
  slug: string;
  isDefault: boolean;
  isClientPipeline: boolean;
  vocabulary: Record<string, unknown>;
  customFields: BlueprintCustomField[];
  stages: BlueprintStage[];
}

export interface BlueprintEventType {
  id: string;
  slug?: string | null;
  name: string;
  category: string;
  durationMinutes: number;
  defaultPriceCents: number | null;
  defaultOwnerUserId: string | null;
}

export type BlueprintEventTypeSummary = BlueprintEventType;

export interface BlueprintProduct {
  id: string;
  nome: string;
  codigo: string | null;
  categoria: string | null;
  precoCents: number;
  moeda: string;
  quantidade: number | null;
}

export interface BlueprintTeamMember {
  userId: string;
  fullName: string | null;
  role: string;
  whatsappE164: string | null;
}

export interface BlueprintFinancialAccount {
  id: string;
  name: string;
  kind: string;
  currency: string;
  openingBalanceCents: number;
}

export interface BlueprintFinancialCategory {
  id: string;
  code: string | null;
  name: string;
  direction: string | null;
  dreGroup: string | null;
}

export interface BlueprintOrgMemory {
  id: string;
  title: string;
  body: string;
  source: string;
  validUntil: string | null;
}

/** DNA operacional vivo carregado em paralelo para qualquer organização e setor. */
export interface TenantOperationalBlueprint {
  organizationId: string;
  organizationName: string;
  legalName: string;
  timezone: string;
  locale: string;
  currency: string;
  pipelines: BlueprintPipeline[];
  eventTypes: BlueprintEventType[];
  topProducts: BlueprintProduct[];
  teamMembers: BlueprintTeamMember[];
  financialAccounts: BlueprintFinancialAccount[];
  financialCategories?: BlueprintFinancialCategory[];
  orgMemories: BlueprintOrgMemory[];
  /** Documento-mãe de políticas e regras da organização publicado em /app/ai/memory. */
  orgPolicyDocument?: string | null;
  suppliers?: Array<{
    id: string;
    legalName: string;
    tradeName: string | null;
    category: string | null;
  }>;
  aiAgents?: Array<{ id: string; name: string; isDefault: boolean; isActive: boolean }>;
  followupFlows?: Array<{ id: string; name: string; status: string }>;
  paymentMethods?: Array<{ id: string; name: string; accountId: string | null }>;
  attendantSectors?: Array<{ id: string; name: string }>;
  channelSessions?: Array<{
    id: string;
    displayName: string | null;
    phoneNumber: string | null;
    status: string;
  }>;
  tags?: string[];
  enabledModules: readonly ModuloOpcional[];
  enabledCapabilities: readonly CapacidadeDaOrganizacao[];
}

export interface ResolvedContactCandidate {
  id: string;
  name: string | null;
  displayName: string | null;
  phoneNumber: string | null;
  email: string | null;
  tags: string[];
  matchedBy: "active_context" | "search" | "session_memory";
}

export interface AmbiguousContactGroup {
  term: string;
  candidates: ResolvedContactCandidate[];
}

export interface ResolvedLeadCandidate {
  id: string;
  title: string;
  status: string;
  pipelineId: string;
  pipelineName: string | null;
  stageId: string;
  stageName: string | null;
  contactId: string | null;
  contactName: string | null;
  valueCents: number | null;
  currency: string | null;
  ownerUserId: string | null;
  matchedBy: "active_context" | "contact_link" | "search" | "session_memory";
}

export interface ResolvedConversationSnapshot {
  id: string;
  contactId: string | null;
  status: string | null;
  assignedToUserId: string | null;
}

export interface ResolvedEntities {
  extractedTerms: string[];
  activeContact: ResolvedContactCandidate | null;
  activeLead: ResolvedLeadCandidate | null;
  activeConversation: ResolvedConversationSnapshot | null;
  activePipelineId: string | null;
  contacts: ResolvedContactCandidate[];
  ambiguousContacts: AmbiguousContactGroup[];
  openLeads: ResolvedLeadCandidate[];
  pipelines: Array<{ id: string; name: string; stages: Array<{ id: string; name: string }> }>;
  products: BlueprintProduct[];
  teamMembers: BlueprintTeamMember[];
  financialEntries?: Array<{
    id: string;
    type: string;
    status: string;
    description: string;
    amountCents: number;
    dueDate: string | null;
  }>;
  suppliers?: Array<{ id: string; name: string; category: string | null }>;
}

export type MaestroResolvedEntityBag = ResolvedEntities;

export interface MaestroSpecialistMeta {
  key: SpecialistKey;
  agentName: string;
  shortRole: string;
  description: string;
  requiresPlatformAdmin?: boolean;
  systemPrompt: string;
  explicitTools: readonly string[];
  toolPrefixes: readonly string[];
  domainKeywords: readonly string[];
  matchTool: (toolName: string) => boolean;
}

export interface MaestroOrchestratorMeta {
  key: typeof MAESTRO_ORCHESTRATOR_KEY;
  agentName: string;
  shortRole: string;
  description: string;
  systemPrompt: string;
}

export interface MaestroDagStep {
  step_key: string;
  specialist_key: SpecialistKey;
  title: string;
  instruction: string;
  depends_on: string[];
  wave_index: number;
  risk_level: MaestroRiskLevel;
  requires_confirmation_reason?: string | null;
}

export interface MaestroDagPlan {
  goal_summary: string;
  direct_answer_only: boolean;
  direct_answer?: string | null;
  steps: MaestroDagStep[];
  planner_provider: string;
  planner_model: string;
  tokens_in: number;
  tokens_out: number;
  cost_cents: number;
}

export interface MaestroToolCallReceipt {
  tool_name: string;
  category: McpToolCategory;
  args: Record<string, unknown>;
  ok: boolean;
  result_preview: unknown;
  error_message?: string | null;
  duration_ms: number;
  executed_at: string;
  executed_by_specialist?: SpecialistKey;
  auto_activated_functions?: string[];
}

export interface MaestroPeerDialogueExchange {
  from_agent: SpecialistKey | typeof MAESTRO_ORCHESTRATOR_KEY;
  to_agent: SpecialistKey;
  kind: "orchestrator_dispatch" | "wave_handoff" | "peer_consultation";
  request: string;
  response_summary: string;
  passed_ids?: Array<{ key: string; id: string; label?: string }>;
  peer_tool_calls_count?: number;
  occurred_at: string;
}

export type UndoSupportedTable =
  | "crm_leads"
  | "crm_tasks"
  | "contacts"
  | "financial_entries"
  | "conversation_notes"
  | "lead_notes"
  | "calendar_appointments"
  | "catalog_products"
  | "crm_proposals"
  | "proposals";

export type MaestroUndoOperation =
  | {
      kind: "restore_row";
      table: UndoSupportedTable;
      record_id: string;
      previous_values: Record<string, unknown>;
      description: string;
    }
  | {
      kind: "delete_row";
      table: UndoSupportedTable;
      record_id: string;
      description: string;
    };

export interface MaestroUndoAction {
  operations: MaestroUndoOperation[];
}

export interface InspectorVerdict {
  approved: boolean;
  score: number;
  deterministic_passed: boolean;
  discrepancies: string[];
  missing_receipt_steps: string[];
  executive_summary: string;
  inspected_at: string;
}

export interface MaestroMissionRow {
  id: string;
  organization_id: string;
  session_id?: string | null;
  requested_by_user_id: string;
  requested_by_role: string;
  origin_channel: string;
  input_mode: string;
  raw_text: string;
  audio_storage_path: string | null;
  reply_with_voice: boolean;
  active_context: MaestroActiveContext;
  resolved_entities: ResolvedEntities | Record<string, unknown>;
  dag_plan: MaestroDagStep[];
  status: MaestroMissionStatus;
  inspector_verdict: InspectorVerdict | Record<string, unknown>;
  final_summary: string | null;
  final_voice_path: string | null;
  error_message: string | null;
  cost_cents: number;
  tokens_in: number;
  tokens_out: number;
  attempts: number;
  locked_by: string | null;
  locked_at: string | null;
  created_at: string;
  updated_at: string;
  completed_at: string | null;
}

export type MaestroOperatorMemoryCategory =
  | "preferencia"
  | "rotina"
  | "apelido_atalho"
  | "contexto_pessoal";

export interface MaestroWorkingEntityRef {
  id: string;
  label: string;
  extra?: string | null;
  touchedAt: string;
}

export interface MaestroWorkingContext {
  lastActiveContext?: MaestroActiveContext | null;
  recentContacts?: MaestroWorkingEntityRef[];
  recentLeads?: MaestroWorkingEntityRef[];
  recentPipelines?: MaestroWorkingEntityRef[];
  recentProposals?: MaestroWorkingEntityRef[];
  recentTasks?: MaestroWorkingEntityRef[];
  recentAppointments?: MaestroWorkingEntityRef[];
  recentFinancialEntries?: MaestroWorkingEntityRef[];
  recentProducts?: MaestroWorkingEntityRef[];
  recentSuppliers?: MaestroWorkingEntityRef[];
  lastTopic?: string | null;
  updatedAt?: string;
}

export interface MaestroSessionRow {
  id: string;
  organization_id: string;
  user_id: string;
  origin_channel: MaestroOriginChannel;
  title: string;
  rolling_summary: string;
  working_context: MaestroWorkingContext;
  status: "active" | "archived";
  turn_count: number;
  last_mission_at: string;
  created_at: string;
  updated_at: string;
}

export interface MaestroOperatorMemoryRow {
  id: string;
  organization_id: string;
  user_id: string;
  category: MaestroOperatorMemoryCategory;
  title: string;
  content: string;
  source_mission_id: string | null;
  status: "active" | "archived";
  created_at: string;
  updated_at: string;
}

export interface MaestroSessionTurnDigest {
  missionId: string;
  createdAt: string;
  rawText: string;
  status: string;
  finalSummary: string | null;
  specialistKeys: string[];
  keyReceipts: string[];
}

export interface MaestroUnifiedMemory {
  session: MaestroSessionRow | null;
  recentTurns: MaestroSessionTurnDigest[];
  orgPolicyDocument: string | null;
  orgPolicyVersionNumber: number | null;
  orgMemoryEntries: BlueprintOrgMemory[];
  operatorMemories: MaestroOperatorMemoryRow[];
}

export type MaestroVoiceEngineUsed =
  | "google_cloud_chirp3_hd"
  | "google_gemini_chirp3_hd"
  | "openai_tts_fallback"
  | "elevenlabs_fallback";

export interface MaestroVoicePreference {
  voiceName: string;
  speakingRate: number;
  autoListen: boolean;
  alwaysSpeak: boolean;
}

export interface MaestroMissionStepRow {
  id: string;
  mission_id: string;
  organization_id: string;
  step_key: string;
  wave_index: number;
  specialist_key: SpecialistKey;
  agent_id: string | null;
  title: string;
  instruction: string;
  depends_on: string[];
  risk_level: MaestroRiskLevel;
  status: MaestroStepStatus;
  confirmation_code: string | null;
  confirmation_preview: string | null;
  confirmed_by_user_id: string | null;
  confirmed_at: string | null;
  tool_calls: MaestroToolCallReceipt[];
  output_data: Record<string, unknown>;
  before_snapshot: Record<string, unknown> | null;
  undo_action: MaestroUndoAction | null;
  undo_status: MaestroUndoStatus;
  undone_at: string | null;
  summary: string | null;
  error_message: string | null;
  created_at: string;
  updated_at: string;
}

export interface MaestroMissionWithSteps extends MaestroMissionRow {
  steps: MaestroMissionStepRow[];
}

export interface ProvisionMaestroSquadInput {
  organizationId: string;
  userId: string;
  isPlatformAdmin?: boolean;
  preferredProvider?: string;
  preferredModel?: string;
  preferredCredentialId?: string | null;
}

export interface ProvisionedMaestroAgentInfo {
  agentId: string;
  versionId: string;
  role: "orchestrator" | "specialist";
  specialistKey: SpecialistKey | null;
  name: string;
  provider: string;
  model: string;
  credentialId: string | null;
  toolCount: number;
  reusedVersion: boolean;
  createdAgent: boolean;
}

export interface ProvisionMaestroSquadResult {
  organizationId: string;
  provider: string;
  model: string;
  credentialId: string | null;
  credentialLabel: string | null;
  pipelineCount: number;
  knowledgeSourceCount: number;
  agents: ProvisionedMaestroAgentInfo[];
  purposeBindingsUpdated: string[];
}

export interface MaestroSquadStatus {
  organizationId: string;
  isProvisioned: boolean;
  orchestrator: {
    agentId: string;
    name: string;
    model: string;
    isActive: boolean;
    publishedVersionId: string | null;
  } | null;
  specialists: Array<{
    specialistKey: SpecialistKey;
    agentId: string;
    name: string;
    model: string;
    isActive: boolean;
    publishedVersionId: string | null;
  }>;
  missingSpecialists: SpecialistKey[];
  bindings: Array<{
    pointId: string;
    provider: string;
    modelId: string;
    credentialId: string | null;
    isEnabled: boolean;
  }>;
}

export interface ExecuteMaestroMissionOptions {
  missionId: string;
  organizationId: string;
  isPlatformAdmin?: boolean;
  availableToolsOverride?: ReadonlyArray<McpToolDefinition>;
  uploadVoice?: (audio: Buffer, mimeType: string, missionId: string) => Promise<string>;
}

export interface ExecuteMaestroMissionResult {
  mission: MaestroMissionWithSteps;
  voiceAudioBase64?: string | null;
  voiceMimeType?: string | null;
  voiceEngineUsed?: MaestroVoiceEngineUsed | null;
  voiceNameUsed?: string | null;
}

export interface ConfirmMaestroStepInput {
  organizationId: string;
  missionId: string;
  stepId: string;
  userId: string;
  userRole: Role;
  isPlatformAdmin?: boolean;
  confirmationCode?: string | null;
  uploadVoice?: (audio: Buffer, mimeType: string, missionId: string) => Promise<string>;
}

export interface UndoMaestroStepInput {
  organizationId: string;
  missionId: string;
  stepId: string;
  userId: string;
  userRole: Role;
  isPlatformAdmin?: boolean;
}

export interface UndoMaestroStepResult {
  step: MaestroMissionStepRow;
  missionStatus: MaestroMissionStatus;
  revertedOperations: number;
  message: string;
}

export interface WhatsappMaestroCommandInput {
  organizationId: string;
  senderPhone: string;
  text: string;
  inputMode?: MaestroInputMode;
  audioStoragePath?: string | null;
  replyWithVoice?: boolean;
  isPlatformAdmin?: boolean;
  uploadVoice?: (audio: Buffer, mimeType: string, missionId: string) => Promise<string>;
}

export type WhatsappMaestroCommandResult =
  | {
      handled: false;
      reason: "not_team_member" | "not_maestro_command" | "empty_command" | "error";
    }
  | {
      handled: true;
      action: "executed_mission" | "confirmed_step" | "undid_step" | "nothing_pending";
      missionId: string | null;
      memberUserId: string;
      memberRole: Role;
      replyText: string;
      voiceAudioBase64?: string | null;
      voiceMimeType?: string | null;
      voicePath?: string | null;
    };
