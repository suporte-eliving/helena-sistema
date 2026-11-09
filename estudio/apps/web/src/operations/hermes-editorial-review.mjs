import { evaluateEditorialPlan } from "./editorial-contract.mjs";

/** A valid container is separate from an editorially complete edit. Receipts
 * without instrumented scene evidence stay reviewable, never silently done. */
export function evaluateHermesEditorial(editorial, { request, durationSeconds } = {}) {
	let assessment;
	try {
		assessment = evaluateEditorialPlan(editorial?.plan, { request, durationSeconds,
			evidence: editorial?.evidence, verification: editorial?.verification, preservation: editorial?.preservation });
	} catch {
		assessment = { ok: false, errors: ["Comprovação editorial inválida; plano e MP4 preservados para revisão."], missingBeatIds: [] };
	}
	if (editorial?.agentReportedPartial !== false) assessment = { ...assessment, ok: false,
		errors: [...assessment.errors, "O agente não confirmou o atendimento de todos os requisitos editoriais."] };
	return { assessment, complete: assessment.ok && editorial?.agentReportedPartial === false };
}
