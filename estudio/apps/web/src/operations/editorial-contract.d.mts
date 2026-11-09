export type EditorialFeature = "scene" | "icon" | "effect" | "transition" | "animated_caption" | "caption" | "brand";
export interface EditorialPlan {
  version: string;
  mode: "simple" | "professional";
  preservation: { fullDuration: boolean; originalFraming: boolean; originalAudio: boolean };
  beats: Array<{ id: string; purpose: string; startSeconds: number; endSeconds: number; features: EditorialFeature[]; tool: string; resourceId: string }>;
}
export interface EditorialEvidence { beatId: string; features: EditorialFeature[]; elementIds: string[]; verified: boolean }
export interface EditorialContext {
  request?: string; durationSeconds?: number; availableTools?: string[];
  evidence?: EditorialEvidence[];
  verification?: { timeline: boolean; visual: boolean };
  preservation?: EditorialPlan["preservation"];
}
export const EDITORIAL_POLICY: Readonly<{ version: string; defaultMode: string; maxPlanBeats: number; maxFinishRepairs: number; instructions: string[] }>;
export const EDITORIAL_FEATURES: EditorialFeature[];
export const EDITORIAL_PLAN_SCHEMA: Record<string, unknown>;
export function deriveEditorialRequirements(request?: string): { mode: "simple" | "professional"; requiredFeatures: EditorialFeature[]; forbiddenFeatures: EditorialFeature[]; preservation: EditorialPlan["preservation"] };
export function validateEditorialPlan(plan: unknown, context?: EditorialContext): { ok: boolean; errors: string[]; requirements: ReturnType<typeof deriveEditorialRequirements> };
export function evaluateEditorialPlan(plan: EditorialPlan | null, context?: EditorialContext): { ok: boolean; errors: string[]; missingBeatIds: string[] };
