import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import vm from "node:vm";
import ts from "typescript";

function loadFunctions(file, names, context = {}) {
	const source = readFileSync(new URL(file, import.meta.url), "utf8");
	const ast = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true);
	const declarations = ast.statements.filter((node) => ts.isFunctionDeclaration(node) && names.includes(node.name?.text));
	assert.equal(declarations.length, names.length);
	const code = ts.transpileModule(declarations.map((node) => node.getText(ast)).join("\n"), {
		compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
	}).outputText;
	const exports = {};
	vm.runInNewContext(code, { exports, Error, ...context });
	return exports;
}

const { editingTemplateAvailability } = loadFunctions("../src/templates/editing-commands.ts", ["editingSource", "editingTemplateAvailability"], {
	mediaTimeToSeconds: ({ time }) => time,
	mediaTimeFromSeconds: ({ seconds }) => seconds,
});

function fixture(clipCount = 2) {
	const clips = Array.from({ length: clipCount }, (_, index) => ({
		type: "video", mediaId: `media-${index}`, startTime: index * 5, duration: 5, trimStart: 0,
		params: {},
	}));
	const scene = { id: "scene", tracks: { main: { elements: clips }, overlay: [], audio: [] } };
	const settings = {};
	return {
		scene, settings,
		editor: {
			scenes: { getActiveScene: () => scene, getScenes: () => [scene] },
			project: { getActive: () => ({ settings }) },
			media: { getAssets: () => clips.map((clip) => ({ id: clip.mediaId, file: {}, width: 1080, height: 1920, duration: 5, hasAudio: true })) },
		},
	};
}

test("uma sequência de vídeos brutos usa a mesma elegibilidade do motor nativo", () => {
	assert.equal(editingTemplateAvailability({ editor: fixture(1).editor }).eligible, true);
	assert.equal(editingTemplateAvailability({ editor: fixture(3).editor }).eligible, true);
});

test("locução dedicada e tela dividida preservam seus caminhos próprios", () => {
	assert.equal(editingTemplateAvailability({ editor: fixture().editor, dedicatedVoiceover: true }).eligible, false);
	assert.equal(editingTemplateAvailability({ editor: fixture().editor, splitLayout: true }).eligible, false);
});

test("efeitos, máscaras, animações, sobreposições e templates já aplicados continuam protegidos", () => {
	for (const update of [
		(f) => { f.scene.tracks.main.elements[0].effects = [{}]; },
		(f) => { f.scene.tracks.main.elements[0].masks = [{}]; },
		(f) => { f.scene.tracks.main.elements[0].animations = { opacity: {} }; },
		(f) => { f.scene.tracks.overlay.push({ elements: [{}] }); },
		(f) => { f.settings.editingTemplates = { scene: {} }; },
	]) {
		const f = fixture(); update(f);
		const result = editingTemplateAvailability({ editor: f.editor });
		assert.equal(result.eligible, false);
		assert.ok(result.reason.length > 0);
	}
});

import { assertEditBrief, nativeSequenceGuidance } from "../src/operations/edit-brief.mjs";

function queuedBrief(options = {}) {
	const source = readFileSync(new URL("../src/operations/worker.tsx", import.meta.url), "utf8");
	const ast = ts.createSourceFile("worker.tsx", source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
	const names = new Set(["elevenLabsCfg", "templateAvailability", "usesNativeTemplate", "multiVideoBlock", "editBrief"]);
	const declarations = [];
	function visit(node) {
		if (ts.isVariableDeclaration(node) && names.has(node.name.getText(ast))) declarations.push(`const ${node.getText(ast)};`);
		ts.forEachChild(node, visit);
	}
	visit(ast);
	assert.equal(declarations.length, names.size);
	const code = ts.transpileModule(declarations.join("\n") + "\nresult = { editBrief, multiVideoBlock, usesNativeTemplate };", {
		compilerOptions: { target: ts.ScriptTarget.ES2022 },
	}).outputText;
	const context = {
		editingTemplateAvailability, assertEditBrief, nativeSequenceGuidance,
		editor: fixture(3).editor, extData: {}, layout: null,
		isMultiVideo: true, compiledClips: [], multiMainTrackId: "main", result: null,
		claimed: { templateId: "clean", templateName: "Clean", prompt: "Aplique o template escolhido: get_editing_template_context e apply_editing_template. Não faça alterações preliminares." },
		...options,
	};
	context.compiledClips = [{ index: 0, name: "Primeiro", startTime: 0, endTime: 5, duration: 5 }, { index: 1, name: "Segundo", startTime: 5, endTime: 10, duration: 5 }];
	vm.runInNewContext(code, context);
	return context.result;
}

test("o pedido real da fila preserva o template selecionado em múltiplos brutos, sem instruir edição preliminar", () => {
	const result = queuedBrief();
	assert.equal(result.usesNativeTemplate, true);
	assert.match(result.editBrief, /get_editing_template_context e apply_editing_template/);
	assert.match(result.multiVideoBlock, /\[SEQUÊNCIA IMPORTADA — CONTEXTO DO ESTÚDIO\]/);
	assert.doesNotMatch(result.multiVideoBlock, /\[CAPACIDADE DA TIMELINE\]|split_element|não chame.*apply_editing_template/i);
});

test("o pedido real da fila informa o motivo em capacidade da timeline e desativa usesNativeTemplate quando há locução dedicada", () => {
	const result = queuedBrief({ extData: { elevenLabs: { enabled: true } } });
	assert.equal(result.usesNativeTemplate, false);
	assert.match(result.editBrief, /get_editing_template_context e apply_editing_template/);
	assert.match(result.multiVideoBlock, /\[CAPACIDADE DA TIMELINE\].*locução dedicada/);
});

test("Spotlight recupera tamanho, fonte, verde e caixa do original preservando a margem segura", () => {
	const { getBuiltinCaptionStyle } = loadFunctions("../src/subtitles/builtin-caption-styles.ts", ["getBuiltinCaptionStyle"], { EDGE_MARGIN: 0.13, VERTICAL_EDGE_MARGIN: 0.22 });
	const result = getBuiltinCaptionStyle({ style: "spotlight", canvasSize: { width: 1080, height: 1920 } });
	assert.equal(result.fontSizeRatioOfPlayHeight, 0.055);
	assert.equal(result.fontFamily, "Arial");
	assert.equal(result.color.toLowerCase(), "#b9f443");
	assert.equal(result.background.enabled, true);
	assert.equal(result.textTransform, undefined);
	assert.equal(result.placement.marginVerticalRatio, 0.22);
});
