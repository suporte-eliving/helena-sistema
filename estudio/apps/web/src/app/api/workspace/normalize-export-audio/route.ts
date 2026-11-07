import { requireLocalRequest, IntegrationError } from "@/integrations/server";
import { workspaceError } from "@/operations/http";
import { dataRoot } from "@/operations/store.mjs";
import { ExportNormalizationError, normalizeExportRequest } from "@/operations/export-audio.mjs";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 300;

export async function POST(request: Request) {
	try {
		// The CRM proxy verifies the user's session and signs the organization. On
		// the local original, the existing localhost/origin guard still applies.
		requireLocalRequest({ request, browser: true });
		const buffer = await normalizeExportRequest(request, { root: dataRoot() });
		return new Response(buffer, { headers: { "Content-Type": "video/mp4", "Cache-Control": "no-store", "Content-Length": String(buffer.byteLength) } });
	} catch (error) {
		return workspaceError(error instanceof ExportNormalizationError
			? new IntegrationError(error.message, error.status) : error);
	}
}
