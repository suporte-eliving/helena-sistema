// @vitest-environment node
import { describe, expect, it } from "vitest";
import { exportMasteringGain, parseLoudnessMeasurement, snapshotHasAudio } from "../../estudio/apps/web/src/operations/export-audio.mjs";

describe("masterização medida do export Remotion", () => {
	it("não exige PCM separado de fonte sem áudio e reconhece trilha adicionada", async () => {
		const snapshot = { includeAudio: true, audio: [], visual: [{ mediaId: "video", includeSourceAudio: true }] };
		const probe = async file => ({ streams: [{ codec_type: file === "music.wav" ? "audio" : "video" }] });
		expect(await snapshotHasAudio(snapshot, { video: "silent.mp4" }, { probe })).toBe(false);
		expect(await snapshotHasAudio({ ...snapshot, audio: [{ mediaId: "music" }] }, { video: "silent.mp4", music: "music.wav" }, { probe })).toBe(true);
		expect(await snapshotHasAudio({ ...snapshot, includeAudio: false }, {}, { probe })).toBe(false);
		await expect(snapshotHasAudio(snapshot, {}, { probe })).rejects.toThrow("disponível");
	});
	it("reduz o mix de -12 para -14 sem alterar a relação voz/música", () => {
		const measured = parseLoudnessMeasurement('ffmpeg diagnostic\n{"input_i":"-12.0","input_tp":"-0.5"}');
		expect(exportMasteringGain(measured)).toBe(-2);
	});
	it("não promete atingir o alvo aumentando picos acima do teto", () => {
		const measured = parseLoudnessMeasurement('{"input_i":"-24.0","input_tp":"-3.0"}');
		expect(exportMasteringGain(measured)).toBe(1.5);
	});
	it("distingue silêncio de medição inválida e recusa metas incorretas", () => {
		expect(exportMasteringGain(parseLoudnessMeasurement('{"input_i":"-inf","input_tp":"-inf"}'))).toBe(0);
		expect(() => parseLoudnessMeasurement('process failed')).toThrow();
		expect(() => parseLoudnessMeasurement('{"input_i":"NaN","input_tp":"0"}')).toThrow();
		expect(() => exportMasteringGain({ silent: false, integratedLufs: -20, truePeakDb: -10 }, 0)).toThrow();
	});
});
