import fs from "node:fs";
import path from "node:path";
import { resolvePublicHostedFile } from "../../../../operations/media-host.mjs";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function resolveMimeType(filePath: string, fallbackMime?: string): string {
	const ext = path.extname(filePath).toLowerCase();
	if (ext === ".png") return "image/png";
	if (ext === ".jpg" || ext === ".jpeg") return "image/jpeg";
	if (ext === ".webp") return "image/webp";
	if (ext === ".mov") return "video/quicktime";
	if (ext === ".webm") return "video/webm";
	if (ext === ".mp3") return "audio/mpeg";
	if (ext === ".wav") return "audio/wav";
	if (fallbackMime && /^(image|video|audio)\//i.test(fallbackMime)) {
		return fallbackMime;
	}
	return "video/mp4";
}

function serveToken(rawSegment: string, request: Request, headOnly: boolean) {
	const token = rawSegment.replace(
		/\.(mp4|mov|webm|mp3|wav|png|jpg|jpeg|webp)$/i,
		"",
	);
	const entry = resolvePublicHostedFile(token);
	if (!entry || !fs.existsSync(entry.file)) {
		return new Response("Not Found", { status: 404 });
	}
	const size = entry.size;
	const range = request.headers.get("range");
	const match = range && /^bytes=(\d+)-(\d*)$/.exec(range);
	const start = match ? Number(match[1]) : 0;
	const end =
		match && match[2] ? Math.min(Number(match[2]), size - 1) : size - 1;
	if ((range && !match) || start > end || start >= size) {
		return new Response(null, {
			status: 416,
			headers: { "Content-Range": `bytes */${size}` },
		});
	}
	const headers: Record<string, string> = {
		"Content-Type": resolveMimeType(entry.file, entry.mimeType),
		"Content-Length": String(end - start + 1),
		"Accept-Ranges": "bytes",
		"Cache-Control": "no-store",
		"X-Content-Type-Options": "nosniff",
		...(match ? { "Content-Range": `bytes ${start}-${end}/${size}` } : {}),
	};
	if (headOnly) {
		return new Response(null, { status: match ? 206 : 200, headers });
	}
	const iterator = fs
		.createReadStream(entry.file, { start, end })
		[Symbol.asyncIterator]();
	const stream = new ReadableStream<Uint8Array>({
		async pull(controller) {
			const next = await iterator.next();
			if (next.done) controller.close();
			else if (Buffer.isBuffer(next.value)) controller.enqueue(next.value);
			else controller.error(new Error("Stream error"));
		},
		async cancel() {
			await iterator.return?.();
		},
	});
	return new Response(stream, { status: match ? 206 : 200, headers });
}

export async function GET(
	request: Request,
	ctx: { params: Promise<{ token: string }> },
) {
	const { token } = await ctx.params;
	return serveToken(token, request, false);
}

export async function HEAD(
	request: Request,
	ctx: { params: Promise<{ token: string }> },
) {
	const { token } = await ctx.params;
	return serveToken(token, request, true);
}

