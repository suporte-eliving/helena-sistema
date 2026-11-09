// @vitest-environment node
import { describe, expect, it } from "vitest";
import { exportMasteringGain, parseLoudnessMeasurement } from "../../estudio/apps/web/src/operations/export-audio.mjs";

describe("masterização medida do export Remotion", () => {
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
