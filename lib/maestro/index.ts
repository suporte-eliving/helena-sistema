/**
 * API pública unificada do Maestro — Orquestrador Geral e Esquadrão de Especialistas.
 */
export {
  DEFAULT_MAESTRO_MODEL,
  DEFAULT_MAESTRO_PROVIDER,
  DEFAULT_MAESTRO_SPECIALIST_MODEL,
  MAESTRO_ORCHESTRATOR_KEY,
  SPECIALIST_KEYS,
  type AmbiguousContactGroup,
  type BlueprintCustomField,
  type BlueprintEventType,
  type BlueprintFinancialAccount,
  type BlueprintOrgMemory,
  type BlueprintPipeline,
  type BlueprintProduct,
  type BlueprintStage,
  type BlueprintTeamMember,
  type ConfirmMaestroStepInput,
  type ExecuteMaestroMissionOptions,
  type ExecuteMaestroMissionResult,
  type InspectorVerdict,
  type MaestroActiveContext,
  type MaestroDagPlan,
  type MaestroDagStep,
  type MaestroInputMode,
  type MaestroMissionRow,
  type MaestroMissionStatus,
  type MaestroMissionStepRow,
  type MaestroMissionWithSteps,
  type MaestroOperatorMemoryCategory,
  type MaestroOperatorMemoryRow,
  type MaestroOrchestratorMeta,
  type MaestroOriginChannel,
  type MaestroPeerDialogueExchange,
  type MaestroRiskLevel,
  type MaestroSessionRow,
  type MaestroSessionTurnDigest,
  type MaestroSpecialistMeta,
  type MaestroSquadStatus,
  type MaestroStepStatus,
  type MaestroToolCallReceipt,
  type MaestroUndoAction,
  type MaestroUndoOperation,
  type MaestroUndoStatus,
  type MaestroUnifiedMemory,
  type MaestroVoiceEngineUsed,
  type MaestroVoicePreference,
  type MaestroWorkingContext,
  type MaestroWorkingEntityRef,
  type ProvisionMaestroSquadInput,
  type ProvisionMaestroSquadResult,
  type ProvisionedMaestroAgentInfo,
  type ResolvedContactCandidate,
  type ResolvedConversationSnapshot,
  type ResolvedEntities,
  type ResolvedLeadCandidate,
  type SpecialistKey,
  type TenantOperationalBlueprint,
  type UndoMaestroStepInput,
  type UndoMaestroStepResult,
  type UndoSupportedTable,
  type WhatsappMaestroCommandInput,
  type WhatsappMaestroCommandResult,
} from "./types";

export {
  DEFAULT_MAESTRO_SESSION_TITLE,
  archiveMaestroSession,
  consolidateMissionIntoContinuousMemory,
  formatUnifiedMemoryForPrompt,
  hasRecentWhatsappMaestroSession,
  loadMaestroUnifiedMemory,
  parseMaestroOperatorMemoryRow,
  parseMaestroSessionRow,
  parseMaestroWorkingContext,
  resolveOrCreateMaestroSession,
  type ConsolidateMissionMemoryParams,
  type LoadMaestroUnifiedMemoryParams,
  type ResolveOrCreateMaestroSessionParams,
} from "./memory";

export {
  buildOrgTranscriptionGlossary,
  loadTenantBlueprint,
  loadTenantOperationalBlueprint,
} from "./blueprint";

export {
  MAESTRO_COMPANION_SPECIALISTS,
  MAESTRO_ORCHESTRATOR_META,
  MAESTRO_ORCHESTRATOR_PRIMARY_SKILL_NAMES,
  MAESTRO_ORCHESTRATOR_SKILL_NAMES,
  MAESTRO_PLATFORM_MODULES_GUIDE,
  MAESTRO_SPECIALISTS,
  MAESTRO_SPECIALIST_PRIMARY_SKILL_NAMES,
  MAESTRO_SPECIALIST_SKILL_NAMES,
  buildMaestroTemporalContextBlock,
  buildPlatformCapabilitiesGuideForPrompt,
  classifyMaestroExecutionMode,
  ehSelecionavelPeloAgente,
  getCompanionSpecialistByMemberKey,
  getSpecialistMeta,
  selectCompanionSpecialistForStep,
  selectPrimarySkillNamesForOrchestrator,
  selectPrimarySkillNamesForSpecialist,
  selectPublishableToolIdsForOrchestrator,
  selectPublishableToolIdsForSpecialist,
  selectReadToolsForMaestroDirectQuery,
  selectSkillNamesForOrchestrator,
  selectSkillNamesForSpecialist,
  selectToolsForSpecialistStep,
  type MaestroCompanionSpecialistMeta,
  type MaestroExecutionMode,
  type MaestroModuleGuideItem,
} from "./specialists";

export {
  extractCandidateSearchTerms,
  resolveEntitiesForCommand,
  resolveMaestroEntities,
  type ResolveEntitiesInput,
} from "./entity-resolver";

export {
  computeTopologicalWaves,
  planMaestroDag,
  planMissionDag,
  type PlanMaestroDagInput,
  type PlanMissionDagInput,
} from "./dag-planner";

export {
  inspectMaestroMission,
  inspectMissionExecution,
  runDeterministicReceiptAudit,
  type InspectMissionInput,
  type InspectMissionOutput,
} from "./inspector";

export {
  getMaestroSquadStatus,
  provisionMaestroSquad,
  resolveMaestroModelForOrg,
  verificarPlatformAdmin,
  type MaestroPointId,
  type ResolvedMaestroRuntimeModel,
} from "./provision-squad";

export {
  claimAndRunPendingMaestroMissions,
  confirmMaestroStep,
  executeMaestroMission,
  loadMaestroMissionWithSteps,
  undoMaestroStep,
} from "./executor";

export {
  buildNormalizedPhoneVariants,
  parseWhatsappMaestroIntent,
  tryHandleTeamWhatsappMaestroCommand,
} from "./whatsapp-command";
