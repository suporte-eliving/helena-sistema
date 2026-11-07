import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import vm from "node:vm";
import * as jsxRuntime from "react/jsx-runtime";
import ts from "typescript";

const source = readFileSync(
	new URL("../src/operations/settings.tsx", import.meta.url),
	"utf8",
);
const ast = ts.createSourceFile(
	"settings.tsx",
	source,
	ts.ScriptTarget.Latest,
	true,
	ts.ScriptKind.TSX,
);
const names = new Set(["openAiEditorConnection", "OpenAiEditorSettingsCard"]);
const statements = ast.statements.filter(
	(node) =>
		(ts.isFunctionDeclaration(node) && names.has(node.name?.text)) ||
		(ts.isVariableStatement(node) &&
			node.declarationList.declarations.some(
				(declaration) =>
					declaration.name.getText(ast) === "OPENAI_EDITOR_CONNECTIONS",
			)),
);
assert.equal(statements.length, 3);
const compiled = ts.transpileModule(
	statements.map((node) => node.getText(ast)).join("\n"),
	{
		compilerOptions: {
			module: ts.ModuleKind.CommonJS,
			target: ts.ScriptTarget.ES2022,
			jsx: ts.JsxEmit.ReactJSX,
		},
	},
).outputText;

function fixture() {
	const connection = (authKind, prefix) => ({
		authKind,
		connected: true,
		credentialId: `${prefix}-credential`,
		accountLabel: `${prefix} account`,
		last4: authKind === "api_key" ? "1234" : null,
		validatedAt: "2026-11-07T09:00:00Z",
		models: [`${prefix}-a`, `${prefix}-b`],
		preferredModel: `${prefix}-a`,
		lastError: null,
	});
	return {
		provider: "openai",
		connected: true,
		authKind: "subscription",
		credentialId: "sub-credential",
		accountLabel: "sub account",
		last4: null,
		validatedAt: "2026-11-07T09:00:00Z",
		modelsCount: 2,
		preferredModel: "sub-a",
		lastError: null,
		connections: [
			connection("subscription", "sub"),
			connection("api_key", "api"),
		],
		selection: {
			authKind: "subscription",
			model: "sub-a",
			explicit: true,
			modelAvailable: true,
		},
	};
}

function renderHarness(status = fixture(), overrides = {}) {
	const hooks = [];
	let hookIndex = 0;
	const calls = [];
	const record =
		(action) =>
		(...args) =>
			calls.push({ action, args: JSON.parse(JSON.stringify(args)) });
	const props = {
		status,
		loading: false,
		loadError: "",
		busy: false,
		readOnly: false,
		apiKey: "",
		onApiKeyChange: record("api-key-change"),
		onConnectSubscription: record("connect-subscription"),
		onSaveApiKey: record("save-api-key"),
		onDisconnect: record("disconnect"),
		onTestConnection: record("test-connection"),
		onRefreshModels: record("refresh-models"),
		onSaveSelection: record("save-selection"),
		...overrides,
	};
	const exports = {};
	vm.runInNewContext(compiled, {
		exports,
		require: (name) => {
			assert.equal(name, "react/jsx-runtime");
			return jsxRuntime;
		},
		useId: () => "openai-card-test",
		useState: (initial) => {
			const index = hookIndex++;
			if (!(index in hooks)) hooks[index] = initial;
			return [
				hooks[index],
				(next) => {
					hooks[index] = typeof next === "function" ? next(hooks[index]) : next;
				},
			];
		},
		Sparkles: () => null,
		ExternalLink: () => null,
		CheckCircle2: () => null,
		RefreshCw: () => null,
		Date,
	});
	let tree;
	const render = () => {
		hookIndex = 0;
		tree = exports.OpenAiEditorSettingsCard(props);
		return tree;
	};
	const nodes = () => {
		const result = [];
		const walk = (node) => {
			if (Array.isArray(node)) {
				node.forEach(walk);
				return;
			}
			if (!node || typeof node !== "object") return;
			if (node.type) result.push(node);
			walk(node.props?.children);
		};
		walk(tree);
		return result;
	};
	const text = (node) => {
		if (Array.isArray(node)) return node.map(text).join("");
		if (typeof node === "string" || typeof node === "number")
			return String(node);
		return node?.props ? text(node.props.children) : "";
	};
	const radio = (kind) =>
		nodes().find(
			(node) =>
				node.type === "input" &&
				node.props.type === "radio" &&
				node.props.value === kind,
		);
	const select = () => nodes().find((node) => node.type === "select");
	const button = (label) =>
		nodes().find(
			(node) => node.type === "button" && text(node).includes(label),
		);
	const saved = () => {
		const summary = nodes().find(
			(node) => node.props.className === "ops-openai-saved",
		);
		return text(summary.props.children.find((node) => node?.type === "p"));
	};
	render();
	return { props, calls, render, nodes, text, radio, select, button, saved };
}

test("draft connection and model do not replace the saved choice before acknowledgement", () => {
	const h = renderHarness();
	const saved = h.saved();
	h.radio("api_key").props.onChange();
	h.render();
	assert.equal(h.select().props.value, "api-a");
	assert.deepEqual(
		h
			.nodes()
			.filter((n) => n.type === "option")
			.map((n) => n.props.value),
		["", "api-a", "api-b"],
	);
	h.select().props.onChange({ target: { value: "api-b" } });
	h.render();
	assert.equal(h.saved(), saved);
	assert.equal(h.calls.length, 0);
	h.button("Salvar escolha").props.onClick();
	assert.deepEqual(h.calls, [
		{
			action: "save-selection",
			args: [{ authKind: "api_key", model: "api-b" }],
		},
	]);
	assert.equal(h.saved(), saved);
	h.props.status = {
		...h.props.status,
		selection: {
			authKind: "api_key",
			model: "api-b",
			explicit: true,
			modelAvailable: true,
		},
	};
	h.render();
	assert.match(h.saved(), /API paga · api-b/);
	assert.equal(h.button("Escolha salva").props.disabled, true);
	assert.ok(h.props.status.connections.every((item) => item.connected));
});

test("catalog refresh targets the viewed connection and preserves its draft model", () => {
	const h = renderHarness();
	h.radio("api_key").props.onChange();
	h.render();
	h.select().props.onChange({ target: { value: "api-b" } });
	h.render();
	const saved = h.saved();
	h.button("Atualizar modelos").props.onClick();
	assert.deepEqual(h.calls, [{ action: "refresh-models", args: ["api_key"] }]);
	h.props.status = {
		...h.props.status,
		connections: h.props.status.connections.map((item) =>
			item.authKind === "api_key"
				? { ...item, models: [...item.models, "api-new"] }
				: item,
		),
	};
	h.render();
	assert.equal(h.select().props.value, "api-b");
	assert.equal(h.saved(), saved);
	assert.ok(
		h
			.nodes()
			.some((node) => node.type === "option" && node.props.value === "api-new"),
	);
});

test("an unconnected API cannot replace the connected subscription selection", () => {
	const status = fixture();
	status.connections[1] = {
		...status.connections[1],
		connected: false,
		models: [],
		preferredModel: null,
	};
	const h = renderHarness(status);
	h.radio("api_key").props.onChange();
	h.render();
	assert.equal(h.select().props.disabled, true);
	assert.equal(h.button("Salvar escolha").props.disabled, true);
	assert.match(h.saved(), /Assinatura ChatGPT · sub-a/);
	assert.equal(h.calls.length, 0);
});

test("test and disconnect identify only the viewed credential", () => {
	const h = renderHarness();
	h.radio("api_key").props.onChange();
	h.render();
	h.button("Testar esta conexão").props.onClick();
	h.button("Desconectar API").props.onClick();
	assert.deepEqual(h.calls, [
		{ action: "test-connection", args: ["api_key"] },
		{ action: "disconnect", args: ["api_key", "api-credential"] },
	]);
	assert.match(h.saved(), /Assinatura ChatGPT · sub-a/);
});

test("validating an API key does not submit a new editor selection", () => {
	const h = renderHarness(fixture(), { apiKey: "fixture-key-123456789" });
	h.radio("api_key").props.onChange();
	h.render();
	h.button("Validar e guardar chave").props.onClick();
	assert.deepEqual(h.calls, [{ action: "save-api-key", args: [] }]);
	assert.match(h.saved(), /Assinatura ChatGPT · sub-a/);
	assert.match(h.text(h.nodes()[0]), /cobrado separadamente/);
});

test("an unavailable saved model stays visible and requires an available replacement", () => {
	const status = fixture();
	status.selection = {
		...status.selection,
		model: "retired-model",
		modelAvailable: false,
	};
	const h = renderHarness(status);
	assert.equal(h.select().props.value, "retired-model");
	assert.ok(
		h
			.nodes()
			.some(
				(node) =>
					node.type === "option" &&
					node.props.value === "retired-model" &&
					node.props.disabled,
			),
	);
	assert.equal(h.button("Escolha salva").props.disabled, true);
	h.select().props.onChange({ target: { value: "sub-b" } });
	h.render();
	assert.equal(h.button("Salvar escolha").props.disabled, false);
	assert.match(h.saved(), /retired-model/);
});

test("read-only and busy states disable effects without exposing load errors", () => {
	const h = renderHarness(fixture(), {
		readOnly: true,
		loadError: "private transport detail",
	});
	h.radio("api_key").props.onChange();
	h.render();
	assert.equal(h.button("Atualizar modelos").props.disabled, true);
	assert.equal(h.button("Desconectar API").props.disabled, true);
	assert.equal(h.button("Salvar escolha").props.disabled, true);
	assert.doesNotMatch(h.text(h.nodes()[0]), /private transport detail/);
	h.props.readOnly = false;
	h.props.busy = true;
	h.render();
	assert.equal(h.radio("subscription").props.disabled, true);
	assert.equal(h.select().props.disabled, true);
	assert.equal(h.button("Atualizar modelos").props.disabled, true);
});
