import { describe, expect, it, vi } from "vitest";
import { normalizeExportAudio, selectExportAudioEncoding } from "../../estudio/apps/web/src/services/renderer/audio-encoding";

const input = { format: "mp4" as const, sampleRate: 48_000, numberOfChannels: 2 };
describe("Compatibilidade do áudio de exportação", () => {
	it("tenta os perfis AAC disponíveis antes do fallback", async () => {
		const probe = vi.fn(async ({ bitrate }: { bitrate?: number }) => ({ supported: bitrate === 128_000 }));
		expect(await selectExportAudioEncoding({ ...input, encoder: { isConfigSupported: probe } })).toEqual({ codec: "aac", bitrate: 128_000, needsAacNormalization: false });
		expect(probe).toHaveBeenCalledTimes(2);
	});
	it("usa Opus temporário e exige normalização AAC quando o navegador não oferece AAC", async () => {
		expect(await selectExportAudioEncoding({ ...input, encoder: { isConfigSupported: async () => ({ supported: false }) } })).toEqual({ codec: "opus", bitrate: 128_000, needsAacNormalization: true });
	});
	it("preserva exportação WebM com Opus sem precisar de AAC", async () => {
		const probe = vi.fn(async () => { throw new Error("AAC unavailable"); });
		expect(await selectExportAudioEncoding({ ...input, format: "webm", encoder: { isConfigSupported: probe } })).toEqual({ codec: "opus", bitrate: 128_000, needsAacNormalization: false });
		expect(probe).not.toHaveBeenCalled();
	});
	it("retorna somente o buffer normalizado antes da entrega", async () => {
		const original = new Uint8Array(64).fill(1).buffer;
		const converted = new Uint8Array(64).fill(2).buffer;
		const fetchImpl = vi.fn<typeof fetch>(async () => new Response(converted, { headers: { "content-type": "video/mp4" } }));
		expect(new Uint8Array(await normalizeExportAudio({ buffer: original, fetchImpl }))).toEqual(new Uint8Array(converted));
		expect(fetchImpl).toHaveBeenCalledWith(expect.stringContaining("/api/workspace/normalize-export-audio"), expect.objectContaining({ method: "POST", body: original, headers: expect.objectContaining({ "x-opencut-client": "integrations" }) }));
	});
	it("não devolve Opus como sucesso quando a normalização falha", async () => {
		const fetchImpl = vi.fn<typeof fetch>(async () => Response.json({ error: "FFmpeg indisponível" }, { status: 503 }));
		await expect(normalizeExportAudio({ buffer: new ArrayBuffer(64), fetchImpl })).rejects.toThrow("FFmpeg indisponível");
	});
});
