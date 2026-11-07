import { z } from "zod";
import {
	IntegrationError,
	readBody,
	requireLocalRequest,
} from "@/integrations/server";
import { workspaceError } from "@/operations/http";
import {
	editingGuideForAgent,
	editingGuideSnapshot,
	resetEditingGuide,
	saveEditingGuide,
} from "@/operations/editing-guide.mjs";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const saveInput = z.strictObject({ content: z.string() });

function snapshot() {
	return Response.json(editingGuideSnapshot(), {
		headers: { "Cache-Control": "no-store" },
	});
}

export async function GET(request: Request) {
	try {
		// A same-origin GET carries no Origin header, so the browser check used
		// for mutations cannot apply; the custom header still rules out a plain
		// cross-site read.
		requireLocalRequest({ request, browser: false });
		if (request.headers.get("x-opencut-client") !== "integrations")
			throw new IntegrationError("Open the Cérebro tab in this local app.", 403);
		// The editor tab asks for the agent's copy when it answers get_edit_request.
		if (new URL(request.url).searchParams.get("for") === "agent")
			return Response.json(editingGuideForAgent(), {
				headers: { "Cache-Control": "no-store" },
			});
		return snapshot();
	} catch (error) {
		return workspaceError(error);
	}
}

export async function PUT(request: Request) {
	try {
		requireLocalRequest({ request, browser: true });
		const { content } = saveInput.parse(await readBody(request));
		saveEditingGuide(content);
		return snapshot();
	} catch (error) {
		return workspaceError(error);
	}
}

export async function DELETE(request: Request) {
	try {
		requireLocalRequest({ request, browser: true });
		resetEditingGuide();
		return snapshot();
	} catch (error) {
		return workspaceError(error);
	}
}
