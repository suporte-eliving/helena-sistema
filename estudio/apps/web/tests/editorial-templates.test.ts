import assert from "node:assert/strict";
import { test } from "node:test";
import {
  AGENT_TEMPLATES,
  buildAgentTemplateScene,
  describeAgentTemplates,
} from "../src/templates/agent-templates";
import { schemas } from "../src/integrations/catalog";
import {
  EDITORIAL_PRIMITIVE_COVERAGE,
  EDITORIAL_STYLE_COVERAGE,
} from "../src/templates/editorial-resource-map";

const sample = {
  texto: "Uma ideia com contexto",
  apoio: "Texto da pessoa, sem inventar dados",
  itens: "Primeira opção|Segunda opção",
  correta: 2,
  valor: 24,
  valor2: 38,
  unidade: "itens",
  fonte: "Dados de teste, não publicar",
};
const canonical = [
  "caixinha-de-resposta",
  "manchete-viva",
  "licao-divertida",
  "ensaio-editorial",
  "colagem-de-revista",
  "traco-de-atelie",
  "grao-analogico",
  "codigo-vivo",
  "centro-de-comando",
  "demo-real",
  "minimal-monumental",
  "numero-em-cena",
  "diorama-3d",
  "motion-fintech",
];

test("a galeria nativa preserva os 14 IDs uma vez, com builders distintos e aprovação pendente", () => {
  assert.deepEqual(AGENT_TEMPLATES.map((t) => t.id).sort(), [...canonical].sort());
  assert.equal(new Set(AGENT_TEMPLATES.map((t) => t.id)).size, 14);
  const html = new Set<string>();
  for (const t of AGENT_TEMPLATES.filter((t) => t.capability)) {
    const result = buildAgentTemplateScene({
      templateId: t.id,
      sceneId: "principal",
      params: sample,
      durationSeconds: 5,
    });
    assert.match(result.html, /window\.renderAt/);
    assert.ok(result.html.length < 400000);
    assert.equal(t.capability?.creativeApproval, "pending");
    assert.deepEqual(result.libraries, t.id === "diorama-3d" ? ["three"] : []);
    html.add(result.html);
  }
  assert.equal(html.size, 13);
});

test("seleção filtrada leva apenas a receita pedida; descoberta compacta não replica schemas", () => {
  const parsed = schemas.list_scene_templates.parse({ templateId: "diorama-3d" });
  const detail = describeAgentTemplates(parsed);
  assert.equal(detail.length, 1);
  assert.ok(detail[0].scenes?.[0].params.length);
  assert.equal(describeAgentTemplates({ compact: true }).length, 14);
  assert.ok(describeAgentTemplates({ compact: true }).every((t) => !("scenes" in t)));
  assert.throws(() => describeAgentTemplates({ templateId: "inexistente" }), /Unknown/);
  const prompt = AGENT_TEMPLATES.find((t) => t.id === "diorama-3d")!.brief({
    fields: {},
    direction: "",
  });
  assert.ok(prompt.length < 3000);
  assert.ok(!prompt.includes("centro-de-comando"));
});

test("dados incompletos, geometrias inválidas e scripts em texto não viram execução", () => {
  const build = (id: string, params: unknown) =>
    buildAgentTemplateScene({ templateId: id, sceneId: "principal", params, durationSeconds: 5 });
  assert.throws(() => build("numero-em-cena", { texto: "Número" }), /valor real e fonte/);
  assert.throws(
    () => build("centro-de-comando", { texto: "Número", valor: -3, fonte: "A" }),
    /não negativos/,
  );
  assert.throws(
    () => build("licao-divertida", { texto: "Pergunta", itens: "A|B", correta: 3 }),
    /correta/,
  );
  assert.throws(() => build("demo-real", { texto: "Veja" }), /apoio/);
  assert.throws(() => build("minimal-monumental", { texto: "A", topo: 75, altura: 30 }), /92%/);
  const malicious = "<script>window.pwned=1</script>";
  const result = build("manchete-viva", { texto: malicious });
  assert.ok(!result.html.includes(malicious));
  assert.match(result.html, /&lt;script&gt;/);
  assert.throws(() =>
    buildAgentTemplateScene({
      templateId: "manchete-viva",
      sceneId: "principal",
      params: { texto: "A" },
      durationSeconds: Infinity,
    }),
  );
});

test("proporção vem do projeto, não do pedido; caixinha antiga recusa formato não suportado", () => {
  const result = buildAgentTemplateScene({
    templateId: "minimal-monumental",
    sceneId: "principal",
    params: { texto: "Mensagem", largura: 1080, alturaTela: 1920, altura: 55 },
    durationSeconds: 3,
    canvasSize: { width: 1080, height: 1080 },
  });
  assert.match(result.html, /--h:1080px/);
  assert.throws(
    () =>
      buildAgentTemplateScene({
        templateId: "caixinha-de-resposta",
        sceneId: "pergunta",
        params: { texto: "Pergunta?" },
        durationSeconds: 3,
        canvasSize: { width: 1080, height: 1080 },
      }),
    /9:16/,
  );
});

test("direção longa chega inteira e funções indisponíveis não são prometidas no briefing", () => {
  const direction = "Preserve todas as tomadas. ".repeat(600) + "MARCADOR_FINAL_ACEITO";
  for (const template of AGENT_TEMPLATES) {
    assert.ok(template.brief({ fields: {}, direction }).endsWith(direction));
    assert.ok(template.capability?.resources.every((r) => r.state !== "not_ported") ?? true);
  }
  assert.equal(EDITORIAL_PRIMITIVE_COVERAGE.length, 24);
  assert.equal(EDITORIAL_STYLE_COVERAGE.length, 11);
  assert.equal(new Set(EDITORIAL_PRIMITIVE_COVERAGE.map((r) => r.id)).size, 24);
  assert.throws(() =>
    AGENT_TEMPLATES[1].brief({ fields: { mensagem: "a".repeat(101) }, direction: "" }),
  );
});
