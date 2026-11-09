import { z } from "zod";
import { readBody } from "@/integrations/server";
import { createNativeSkillLibrary } from "@/operations/native-skill-library.mjs";
import { verifyProxyHeaders } from "@/operations/request-context.mjs";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
const bodySchema = z.discriminatedUnion("action", [
	z.strictObject({ action: z.literal("list") }),
	z.strictObject({ action: z.literal("read"), id: z.string().regex(/^[a-z0-9][a-z0-9-]{0,95}$/), file: z.string().max(240).optional(), offset: z.number().int().min(0).max(2_097_152).optional(), maxCharacters: z.number().int().min(1).max(12_000).optional() }),
]);

export async function POST(request: Request) {
	try {
		const signature = verifyProxyHeaders(request.headers);
		if (!signature?.ok || signature.context?.role !== "native-editor")
			return Response.json({ error: "Biblioteca reservada ao executor nativo do Estúdio." }, { status: 403 });
		const body = bodySchema.parse(await readBody(request));
		const library = createNativeSkillLibrary();
		return Response.json(body.action === "list" ? library.list() : library.read(body), { headers: { "Cache-Control": "no-store" } });
	} catch {
		return Response.json({ error: "Não foi possível consultar a orientação solicitada." }, { status: 400 });
	}
}
