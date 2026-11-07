import fs from "node:fs";
import { z } from "zod";
import {
	IntegrationError,
	readBody,
	requireLocalRequest,
} from "@/integrations/server";
import { workspaceError } from "@/operations/http";
import {
	cancelCustomScene,
	customSceneFrame,
	discardCustomScene,
	getCustomScene,
	startCustomScene,
} from "@/operations/custom-scenes.mjs";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 300;

const sceneId = z.string().uuid();
const noStore = { "Cache-Control": "no-store" };

/** Status of a scene render, or one of its PNG frames with `frame=N`. */
export async function GET(request: Request) {
	try {
		requireLocalRequest({ request, browser: false });
		if (request.headers.get("x-opencut-client") !== "integrations")
			throw new IntegrationError("Use the editor of this local app.", 403);
		const params = new URL(request.url).searchParams;
		const id = sceneId.parse(params.get("id"));
		const frame = params.get("frame");
		if (frame === null) {
			const job = getCustomScene(id);
			if (!job) throw new IntegrationError("Cena não encontrada.", 404);
			return Response.json(job, { headers: noStore });
		}
		const file = customSceneFrame({
			id,
			frame: z.coerce.number().int().min(0).max(100000).parse(frame),
		});
		if (!file) throw new IntegrationError("Quadro não encontrado.", 404);
		return new Response(new Uint8Array(await fs.promises.readFile(file)), {
			headers: { ...noStore, "Content-Type": "image/png" },
		});
	} catch (error) {
		return workspaceError(error);
	}
}

export async function POST(request: Request) {
	try {
		requireLocalRequest({ request, browser: true });
		if (process.env.AI_EDITA_LOCAL_MODE !== "1")
			throw new IntegrationError("Render local indisponível.", 400);
		const body = z
			.discriminatedUnion("action", [
				z.strictObject({ action: z.literal("start"), input: z.unknown() }),
				z.strictObject({ action: z.literal("cancel"), id: sceneId }),
				z.strictObject({ action: z.literal("discard"), id: sceneId }),
			])
			.parse(await readBody(request));
		const result =
			body.action === "start"
				? startCustomScene(body.input)
				: body.action === "cancel"
					? cancelCustomScene(body.id)
					: { discarded: discardCustomScene(body.id) };
		return Response.json(result, { headers: noStore });
	} catch (error) {
		return workspaceError(error);
	}
}
