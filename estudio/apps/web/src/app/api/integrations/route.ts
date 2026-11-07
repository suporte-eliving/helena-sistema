import { z } from "zod";
import {
	complete,
	configure,
	connect,
	disconnect,
	errorResponse,
	getSession,
	IntegrationError,
	poll,
	readBody,
	requireLocalRequest,
	heartbeat,
} from "@/integrations/server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 300;

export async function POST(request: Request) {
	try {
		requireLocalRequest({ request, browser: true });
		const body = z
			.object({ action: z.string() })
			.passthrough()
			.parse(await readBody(request));
		if (body.action === "connect") {
			const args = z
				.object({
					projectId: z.string().min(1).max(200),
					sceneId: z.string().min(1).max(200),
					automated: z.boolean().optional(),
				})
				.parse(body);
			return Response.json(connect(args), {
				headers: { "Cache-Control": "no-store" },
			});
		}
		const session = getSession(body);
		let result: unknown;
		switch (body.action) {
			case "heartbeat":
				result = heartbeat(session);
				break;
			case "configure":
				result = configure({ session, input: body.config });
				break;
			case "disconnect":
				disconnect(session);
				result = { ok: true };
				break;
			case "poll": {
				const args = z
					.object({
						projectId: z.string(),
						sceneId: z.string(),
						focused: z.boolean().optional(),
						awaitingAgent: z.boolean().optional(),
					})
					.parse(body);
				result = poll({ session, ...args });
				break;
			}
			case "result": {
				const args = z
					.object({
						id: z.string().uuid(),
						reply: z.discriminatedUnion("ok", [
							z.object({ ok: z.literal(true), data: z.unknown() }),
							z.object({ ok: z.literal(false), error: z.string().max(2000) }),
						]),
					})
					.parse(body);
				result = complete({ session, ...args });
				break;
			}
			default:
				throw new IntegrationError("Unknown integration action.");
		}
		return Response.json(result, { headers: { "Cache-Control": "no-store" } });
	} catch (error) {
		return errorResponse(error);
	}
}
