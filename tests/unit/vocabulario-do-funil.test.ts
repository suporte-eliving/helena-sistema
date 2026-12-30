/**
 * "PIPELINE" E "KANBAN" NÃO VOLTAM PARA A INTERFACE.
 *
 * ═══ O QUE ISTO GUARDA ═══
 *
 * O produto tinha CINCO vocabulários para a mesma coisa, e três deles chegavam
 * ao usuário no MESMO viewport: o `<h1>` de /app/kanban dizia "Pipelines", o
 * estado vazio logo abaixo dizia "Sem pipelines configurados", e o botão abaixo
 * dele dizia "Criar meu primeiro funil". No menu, "Kanban" e "Funis" eram dois
 * itens vizinhos que listavam as MESMAS linhas de `crm_pipelines`.
 *
 * "Pipeline" é palavra de quem construiu o sistema. "Funil de vendas" é palavra
 * de quem vende — e é o público deste produto.
 *
 * ⚠️ O QUE ESTE TESTE NÃO PROÍBE: `pipeline` como identificador. A rota é
 * `/app/pipelines/[id]`, a tabela é `crm_pipelines`, o campo é `pipeline_ids` e
 * o ícone importado se chama `Kanban`. Nada disso é lido por quem usa o produto;
 * renomeá-los seria custo sem ganho, e um teste que os proibisse viraria ruído
 * que se aprende a silenciar.
 */
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it } from "vitest";
import ts from "typescript";

import { NAV_DESTINATIONS } from "@/lib/navigation/registry";

/**
 * `app/design` é o catálogo interno de componentes — uma tela de quem CONSTRÓI o
 * produto, não de quem o usa. Lá "Kanban · pipeline de pedidos" é o nome correto
 * do padrão que está sendo demonstrado.
 */
const FORA = ["design"];

function telas(raiz: string): string[] {
  const saida: string[] = [];
  const andar = (dir: string) => {
    for (const nome of readdirSync(dir)) {
      const caminho = join(dir, nome);
      if (statSync(caminho).isDirectory()) {
        if (nome === "node_modules" || nome === ".next" || FORA.includes(nome)) continue;
        andar(caminho);
      } else if (/\.tsx$/.test(nome) && !/\.test\.tsx$/.test(nome)) {
        saida.push(caminho);
      }
    }
  };
  andar(raiz);
  return saida;
}

const ARQUIVOS = [...telas("app"), ...telas("components")];

/** Palavras do sistema que não podem virar texto de tela. */
const PROIBIDAS = /\b(pipelines?|kanban)\b/i;

/**
 * Texto realmente renderizado em JSX. Ler entre `>` e `<` confundia genéricos
 * TypeScript (`useState<boolean>` seguido de uma variável `pipelines`) com copy.
 * O AST separa tags/atributos de tipos, identificadores e valores de API.
 */
function textosVisiveis(src: string): string[] {
  // O predicado final só procura estas palavras: evitar parsear arquivos que
  // não as contêm mantém a varredura global barata, sem excluir candidatos.
  if (!PROIBIDAS.test(src)) return [];
  const fonte = ts.createSourceFile("tela.tsx", src, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  const achados: string[] = [];
  const propsVisiveis = new Set(["headline", "subcopy", "placeholder", "title", "label", "aria-label", "description", "alt"]);
  const literalVisivel = (expr: ts.Expression | undefined): string | null => {
    if (!expr) return null;
    if (ts.isStringLiteral(expr) || ts.isNoSubstitutionTemplateLiteral(expr)) return expr.text;
    // A tradução é texto de tela; os nomes/URLs de API fora de JSX não são.
    if (ts.isCallExpression(expr) && ts.isIdentifier(expr.expression) && expr.expression.text === "t") {
      const arg = expr.arguments[0];
      if (arg && (ts.isStringLiteral(arg) || ts.isNoSubstitutionTemplateLiteral(arg))) return arg.text;
    }
    return null;
  };
  const visitar = (node: ts.Node): void => {
    if (ts.isJsxText(node)) {
      const texto = node.text.trim();
      if (texto.length > 2) achados.push(texto);
    } else if (ts.isJsxAttribute(node) && propsVisiveis.has(node.name.getText(fonte))) {
      const init = node.initializer;
      const texto = init && ts.isStringLiteral(init)
        ? init.text
        : init && ts.isJsxExpression(init) ? literalVisivel(init.expression) : null;
      if (texto !== null) achados.push(texto);
    } else if (ts.isJsxExpression(node) &&
      (ts.isJsxElement(node.parent) || ts.isJsxFragment(node.parent))) {
      const texto = literalVisivel(node.expression);
      if (texto !== null) achados.push(texto);
    }
    ts.forEachChild(node, visitar);
  };
  visitar(fonte);
  return achados;
}

describe("o vocabulário do funil na interface", () => {
  it("o extrator ignora genéricos, identificadores e URLs da API", () => {
    expect(textosVisiveis(`
      const [aberto, setAberto] = useState<boolean>(false);
      const [pipelines, setPipelines] = useState<PipelineOption[]>([]);
      const url = "/api/v1/pipelines";
      const tela = <Link href="/app/kanban">Abrir funil</Link>;
    `)).toEqual(["Abrir funil"]);
  });

  it("o extrator continua detectando texto JSX, atributos e traduções visíveis", () => {
    expect(textosVisiveis(`
      const tela = <section title="Kanban"><h1>Pipeline</h1>
        <input placeholder={t("Escolha o pipeline")} />
        <p>{t("Kanban de vendas")}</p>
      </section>;
    `)).toEqual(expect.arrayContaining(["Kanban", "Pipeline", "Escolha o pipeline", "Kanban de vendas"]));
  });

  it("nenhuma tela mostra 'pipeline' ou 'kanban' ao usuário", () => {
    const infratores: string[] = [];
    for (const f of ARQUIVOS) {
      const src = readFileSync(f, "utf8");
      for (const t of textosVisiveis(src)) {
        if (PROIBIDAS.test(t)) infratores.push(`${f} → ${t.slice(0, 80)}`);
      }
    }
    expect(
      infratores,
      "palavra do sistema em texto de tela — use 'funil', 'etapa' ou 'quadro'",
    ).toEqual([]);
  });

  it("nenhum item de menu se chama 'Kanban' ou 'Pipelines'", () => {
    const ruins = NAV_DESTINATIONS.filter((d) => PROIBIDAS.test(d.label));
    expect(ruins.map((d) => d.label)).toEqual([]);
  });

  it("nenhuma descrição do registro usa palavra do sistema", () => {
    // As descrições alimentam o menu, a busca ⌘K, o hub E o tour do fim do
    // onboarding — quatro superfícies de uma vez.
    const ruins = NAV_DESTINATIONS.filter((d) => PROIBIDAS.test(d.description));
    expect(ruins.map((d) => `${d.label}: ${d.description}`)).toEqual([]);
  });

  it("os dois destinos de funil têm nomes DIFERENTES", () => {
    // Eles listavam as mesmas linhas de `crm_pipelines`, lado a lado no grupo
    // CRM, e um deles se chamava "Kanban" — que não é o que a tela mostra.
    const lista = NAV_DESTINATIONS.find((d) => d.href === "/app/kanban");
    const etapas = NAV_DESTINATIONS.find((d) => d.href === "/app/settings/tenant/pipelines");
    expect(lista?.label).toBeTruthy();
    expect(etapas?.label).toBeTruthy();
    expect(lista?.label).not.toBe(etapas?.label);
  });

  it("dois itens do mesmo grupo nunca compartilham rótulo", () => {
    // A colisão que motivou a regra: com os dois chamados "Funis", o menu tinha
    // dois links indistinguíveis e `getByRole("link", { name: "Funis" })`
    // passava a falhar por AMBIGUIDADE — um modo de falha que não parece
    // vocabulário, e sim teste quebrado.
    const porGrupo = new Map<string, string[]>();
    for (const d of NAV_DESTINATIONS.filter((x) => x.sidebar)) {
      porGrupo.set(d.group, [...(porGrupo.get(d.group) ?? []), d.label]);
    }
    for (const [grupo, labels] of porGrupo) {
      const dups = labels.filter((l, i) => labels.indexOf(l) !== i);
      expect(dups, `rótulo repetido no grupo ${grupo}`).toEqual([]);
    }
  });
});
