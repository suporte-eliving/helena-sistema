import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

const script = "scripts/conferir-isolamento-do-kit.sh";
const original = readFileSync(script, "utf8").replaceAll("\r\n", "\n");
const atual = "4b5815721710c9b1e99078322593838fda1ee740";
const legado = "0fd9bda24fac7430dbb240e87c35cc9fd7ce7633";
const somaAtual = "ef06c9436fe4eb4611d03df3207c3293697f69da7e4cc958e4c4c2f17c4b7705";
const somaLegado = "f41b9ced616c785917332d05728dce6851f0f5ed2eac9986b9f23c5019df73e7";
const arquivo = { tag_name: "arquivo", draft: false, prerelease: true };
const publicada = { tag_name: "v2.0.0", draft: false, prerelease: false };

// O fluxo de produção permanece inteiro. Só os arquivos sintéticos abaixo substituem
// os scripts históricos e seus SHA-256. Nenhuma operação de rede, de Git ou de Docker.
function modelo(nome: string) {
  return `# E AS REGRAS DE ISOLAMENTO SÃO CONFERIDAS
  esperadas="$(awk 'BEGIN { print "tabela|${nome}" }' /dev/null)"
  faltando="$(pg_container postgres psql teste)"
`;
}
function soma(texto: string) {
  return createHash("sha256").update(texto).digest("hex");
}

const ambiente = String.raw`
gh() {
  echo "gh $*" >> chamadas
  if [ "$1" = api ]; then
    printf '%s' "$PAGINAS"
    [ "$CENARIO" != api ]
  elif [ "$1" = release ]; then
    printf '%s' "$TAG"
    [ "$CENARIO" != view ]
  else
    return 97
  fi
}
git() {
  shift 2
  echo "git $*" >> chamadas
  case "$1 $2" in
    'cat-file -e') [ "$CENARIO" = cache ] ;;
    'cat-file blob')
       case "$3" in
         ${atual}:hostgator-setup-kit/update.sh) cat atual ;;
         ${legado}:hostgator-setup-kit/update.sh) cat legado ;;
         *) return 98 ;;
       esac ;;
    fetch*) [ "$CENARIO" != fetch ] ;;
    rev-parse*) echo true ;;
    show*) cat publicada ;;
    *) return 99 ;;
  esac
}
docker() {
  echo "docker $*" >> chamadas
  if [ "$CENARIO" = falta ]; then echo 'tabela|regra'; fi
}
bash() { echo sem-resposta >> chamadas; }
curl() { return 99; }
. "$0" teste banco
`;

function executar(
  cenario: string,
  paginas: unknown = [[arquivo]],
  tag = publicada.tag_name,
  repo = "suporte-eliving/helena-sistema",
) {
  const raiz = mkdtempSync(join(tmpdir(), "kit-helena-"));
  try {
    mkdirSync(join(raiz, "scripts"));
    mkdirSync(join(raiz, "hostgator-setup-kit"));
    writeFileSync(join(raiz, "chamadas"), "");
    writeFileSync(join(raiz, "hostgator-setup-kit/update.sh"), modelo("checkout"));
    writeFileSync(join(raiz, "atual"), modelo(cenario === "atual" ? "divergente" : "atual"));
    writeFileSync(join(raiz, "legado"), modelo(cenario === "legado" ? "divergente" : "legado"));
    writeFileSync(join(raiz, "publicada"), modelo("publicada"));
    writeFileSync(
      join(raiz, script),
      original.replace(somaAtual, soma(modelo("atual"))).replace(somaLegado, soma(modelo("legado"))),
    );
    const resultado = spawnSync(process.platform === "win32" ? "sh" : "bash", ["-c", ambiente, script], {
      cwd: raiz,
      encoding: "utf8",
      env: {
        NODE_ENV: "test",
        PATH: process.env.PATH ?? process.env.Path,
        SystemRoot: process.env.SystemRoot,
        LC_ALL: "C",
        GITHUB_ACTIONS: "true",
        GITHUB_REPOSITORY: repo,
        CENARIO: cenario,
        PAGINAS: JSON.stringify(paginas),
        TAG: tag,
        TMPDIR: ".",
      },
    });
    if (resultado.error) throw resultado.error;
    return {
      status: resultado.status,
      saida: resultado.stdout + resultado.stderr,
      chamadas: readFileSync(join(raiz, "chamadas"), "utf8"),
    };
  } finally {
    rmSync(raiz, { recursive: true, force: true });
  }
}

// No Windows, os processos de cada conferência passam pelo Bash do Git.
describe("Isolamento de instalação no espelho independente", { timeout: 30_000 }, () => {
  it("mantém os commits e impressões das referências originais", () => {
    for (const valor of [atual, legado, somaAtual, somaLegado]) expect(original).toContain(valor);
  });
  it("exige as três conferências sem publicar ou buscar tags", () => {
    const r = executar("ok", [[arquivo], [{ ...publicada, draft: true }]]);
    expect(r.status, r.saida).toBe(0);
    expect(r.chamadas).toContain("gh api --paginate --slurp repos/suporte-eliving/helena-sistema/releases?per_page=100");
    expect(r.chamadas).not.toContain("gh release");
    expect(r.chamadas).not.toContain("refs/tags");
    for (const sha of [atual, legado]) {
      expect(r.chamadas).toContain("git fetch -q --no-tags --no-write-fetch-head --depth=1 origin " + sha);
    }
    expect(r.chamadas.match(/^docker /gm)).toHaveLength(3);
    expect(r.saida).toContain("referência importada");
  });
  it("usa os objetos disponíveis sem fetch quando o catálogo está vazio", () => {
    const r = executar("cache", [[]]);
    expect(r.status, r.saida).toBe(0);
    expect(r.chamadas).not.toContain("git fetch");
    expect(r.chamadas.match(/^docker /gm)).toHaveLength(3);
  });
  it("usa a release publicada encontrada na segunda página e mantém a prova antiga", () => {
    const r = executar("ok", [[arquivo], [publicada]]);
    expect(r.status, r.saida).toBe(0);
    expect(r.chamadas).toContain("gh release view -R suporte-eliving/helena-sistema");
    expect(r.chamadas).toContain("git show refs/tags/v2.0.0:hostgator-setup-kit/update.sh");
    expect(r.chamadas).not.toContain(atual);
    expect(r.chamadas).toContain(legado);
    expect(r.chamadas.match(/^docker /gm)).toHaveLength(3);
  });
  it.each(["api", "atual", "legado", "fetch", "falta"])("interrompe em caso de falha de %s", (cenario) => {
    const r = executar(cenario);
    expect(r.status, r.saida).not.toBe(0);
    if (cenario === "api") expect(r.chamadas).not.toContain("git ");
    if (cenario === "atual" || cenario === "legado") expect(r.saida).toContain("conteúdo do kit divergente");
    if (cenario === "falta") expect(r.saida).toContain("REGRAS DE ISOLAMENTO AUSENTES");
  });
  it("recusa resposta incompleta, objeto de erro ou página sem lista", () => {
    for (const retorno of [[], { message: "404" }, [[{}]], [[{ ...arquivo, draft: null }]], [null]]) {
      const r = executar("ok", retorno);
      expect(r.status, r.saida).not.toBe(0);
      expect(r.chamadas).not.toContain("git ");
    }
  });
  it("não substitui uma release existente por um pin em caso de erro", () => {
    for (const r of [executar("view", [[publicada]]), executar("ok", [[publicada]], "invalida")]) {
      expect(r.status, r.saida).not.toBe(0);
      expect(r.chamadas).not.toContain("git ");
    }
  });
  it("não oferece a referência importada para outro projeto", () => {
    const r = executar("ok", [[]], publicada.tag_name, "outra/organizacao");
    expect(r.status, r.saida).not.toBe(0);
    expect(r.chamadas).not.toContain("gh api");
    expect(r.chamadas).not.toContain(atual);
    expect(r.chamadas).not.toContain(legado);
  });
});
