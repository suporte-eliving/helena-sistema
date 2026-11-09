import assert from "node:assert/strict";
import { test } from "node:test";
import { bundledSceneFontCss, prepareSceneDocument } from "../src/operations/custom-scenes.mjs";

test("a cena recebe a fonte real empacotada por data URI sem abrir rede no CSP", () => {
	const html='<!doctype html><html><head><style>body{font-family:"Montserrat"}</style></head><body><script>window.renderAt=()=>{};</script></body></html>';
	const css=bundledSceneFontCss(html);
	assert.match(css,/font-family:"Montserrat"/);
	assert.match(css,/data:font\/ttf;base64,/);
	assert.ok(!css.includes("Playfair Display"));
	const doc=prepareSceneDocument({html,libraries:[],transparent:true});
	assert.ok(doc.includes(css));
	assert.match(doc,/connect-src 'none'/);
	assert.match(doc,/font-src data: https:\/\/fonts.gstatic.com/);
	assert.ok(!doc.includes("https://fonts.googleapis.com/css"));
});

test("texto não pode escolher caminho de arquivo nem acrescentar biblioteca", () => {
	assert.equal(bundledSceneFontCss('<style>body{font-family:"../../secret"}</style>'),"");
	assert.throws(()=>prepareSceneDocument({html:"<html><head></head></html>",libraries:["unknown"],transparent:true}));
});
