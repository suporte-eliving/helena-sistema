import assert from "node:assert/strict";
import { test } from "node:test";
import { assertEditBrief, MAX_EDIT_BRIEF_CHARS, nativeSequenceGuidance } from "../apps/web/src/operations/edit-brief.mjs";
import { assessExportMetadata } from "../apps/web/src/operations/export-quality.mjs";
import { aacPrerollPackets, canCopyExportAudio } from "../apps/web/src/operations/export-audio.mjs";
import { verifyEditBriefReceipt } from "../apps/web/src/operations/edit-brief.mjs";
import { createHash } from "node:crypto";
import { isNativeStudioApiPath } from "../apps/web/src/operations/native-server-worker.mjs";

test("the server worker permits the scene engine while keeping adjacent and external routes blocked", () => {
	assert.equal(isNativeStudioApiPath("/api/workspace/scenes"), true);
	assert.equal(isNativeStudioApiPath("/api/workspace/assets"), true);
	for (const pathname of ["/api/workspace/settings", "/api/workspace/scenes/admin", "/api/workspace/scenes-extra", "/api/unrelated", "https://other.example/api/workspace/scenes"]) {
		assert.equal(isNativeStudioApiPath(pathname), false, pathname);
	}
});

test("a long master brief survives exactly, including the last rule", () => {
	const brief = "COMANDO MESTRE\r\n" + "Preserve as sete tomadas. Áudio e ação.\n".repeat(900) + "FIM: LOGO OFICIAL OBRIGATÓRIA";
	assert.ok(brief.length > 27_000);
	assert.equal(assertEditBrief(brief), brief);
	assert.throws(() => assertEditBrief("x".repeat(MAX_EDIT_BRIEF_CHARS + 1)), /nada foi truncado/);
});

test("multi-source context defaults to the complete sequence, without mandatory trimming", () => {
	const clips = [1, 2, 3].map((index) => ({ index, name: `Tomada ${index}`, startTime: (index-1)*10, endTime: index*10, mediaId: `m${index}`, trackId: "main", elementId: `e${index}` }));
	const guidance = nativeSequenceGuidance(clips);
	assert.match(guidance, /Preserve todas as tomadas/);
	assert.match(guidance, /somente quando o pedido da pessoa autorizar/);
	assert.match(guidance, /20s a 30s/);
	assert.doesNotMatch(guidance, /no máximo 25|Escolha 1 trecho/);
});

const probe = {
	streams: [
		{ codec_type: "video", codec_name: "h264", width: 1080, height: 1920, duration: "70", start_time: "0", avg_frame_rate: "24000/1001" },
		{ codec_type: "audio", codec_name: "aac", duration: "70.02", start_time: "0", sample_rate: "48000" },
	], format: { duration: "70.02" },
};
test("export gate catches wrong framing, truncation, FPS and missing expected audio", () => {
	assert.deepEqual(assessExportMetadata(probe, { width: 1080, height: 1920, duration: 70, fps: 24000/1001, hasAudio: true }).issues, []);
	assert.equal(assessExportMetadata(probe, { width: 720, duration: 71, fps: 30 }).issues.length, 3);
	assert.match(assessExportMetadata({ ...probe, streams: [probe.streams[0]] }, { hasAudio: true }).issues.join(" "), /áudio esperada/);
	assert.ok(assessExportMetadata({ streams: [], format: {} }).issues.length);
});
test("track timestamp warning does not claim perceptual lip-sync approval", () => {
	const shifted = structuredClone(probe); shifted.streams[1].start_time = "0.8";
	const report = assessExportMetadata(shifted);
	assert.equal(report.warnings.length, 1);
	assert.equal(report.issues.length, 0);
});

test("matching brief receipt passes, truncation and changed text fail before inference", async () => {
	const brief = " Edição inteira. Última regra: preservar a logo.\r\n";
	const receipt = { characters: brief.length, bytes: Buffer.byteLength(brief), sha256: createHash("sha256").update(brief).digest("hex") };
	await verifyEditBriefReceipt(brief, receipt);
	await assert.rejects(verifyEditBriefReceipt(brief.slice(0, -1), receipt), /difere do texto salvo/);
	await assert.rejects(verifyEditBriefReceipt(brief.replace("logo", "fala"), receipt), /difere do texto salvo/);
});

test("compatible AAC is copied; Opus, excess bitrate or unknown bitrate needs encoding", () => {
	const stream = { codec_type: "audio", codec_name: "aac", sample_rate: "48000", channels: 2, bit_rate: "96000" };
	assert.equal(canCopyExportAudio({ streams: [stream] }), true);
	for (const patch of [{ codec_name: "opus" }, { bit_rate: "320000" }, { bit_rate: undefined }, { sample_rate: "44100" }]) {
		assert.equal(canCopyExportAudio({ streams: [{ ...stream, ...patch }] }), false);
	}
});

test("AAC preroll removal follows explicit complete-packet metadata, never a fixed sample trim", () => {
	const probe = (skip, duration = 1024) => ({ streams: [{ codec_type: "audio", sample_rate: "48000", time_base: "1/48000", start_time: "0" }], packets: [
		{ pts_time: String(-duration / 48000), duration, side_data_list: [{ side_data_type: "Skip Samples", skip_samples: skip }] },
		{ pts_time: "0", duration: 1024 },
	] });
	assert.equal(aacPrerollPackets(probe(1024)), 1);
	assert.equal(aacPrerollPackets(probe(2048, 2048)), 1);
	assert.throws(() => aacPrerollPackets(probe(256)), /descarte parcial/);
	assert.throws(() => aacPrerollPackets(probe(0)), /sem metadados/);
	assert.equal(aacPrerollPackets({ streams: [], packets: [] }), 0);
	assert.equal(aacPrerollPackets({ ...probe(0), packets: [{ pts_time: "0", duration: 1024 }] }), 0);
});
