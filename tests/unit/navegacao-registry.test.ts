import { existsSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import { MODULOS_OPCIONAIS, type ModuloOpcional } from "@/lib/instalacao/modulos";
import type { CapacidadeDaOrganizacao } from "@/lib/organizacao/capacidades";
import {
  GRUPOS_EM_CONFIGURACOES,
  NAV_DESTINATIONS,
  NAV_GROUPS,
  canSee,
  hubSections,
  searchable,
  sidebarGroups,
} from "@/lib/navigation/registry";

/**
 * O registro é a fonte única da navegação. Estes testes cobrem as projeções
 * puras — quem renderiza (sidebar, hub, ⌘K) não decide nada, só desenha o que
 * sai daqui. A completude do registro contra as rotas de verdade é assunto de
 * `navegacao-completude.test.ts`.
 */

const ADMIN = { platform: false, role: "admin" as const };
const MANAGER = { platform: false, role: "manager" as const };
const AGENT = { platform: false, role: "agent" as const };
const VIEWER = { platform: false, role: "viewer" as const };

function dest(href: string) {
  const d = NAV_DESTINATIONS.find((x) => x.href === href);
  if (!d) throw new Error(`destino ausente do registro: ${href}`);
  return d;
}

describe("integridade do registro", () => {
  it("não tem href duplicado", () => {
    const vistos = new Map<string, number>();
    for (const d of NAV_DESTINATIONS) vistos.set(d.href, (vistos.get(d.href) ?? 0) + 1);
    const duplicados = [...vistos.entries()].filter(([, n]) => n > 1).map(([href]) => href);
    expect(duplicados).toEqual([]);
  });

  it("todo destino aponta para um grupo declarado", () => {
    const ids = new Set(NAV_GROUPS.map((g) => g.id));
    const orfaos = NAV_DESTINATIONS.filter((d) => !ids.has(d.group)).map((d) => d.href);
    expect(orfaos).toEqual([]);
  });

  it("todo destino tem descrição — é o que o hub e o ⌘K mostram", () => {
    const semTexto = NAV_DESTINATIONS.filter((d) => d.description.trim() === "").map((d) => d.href);
    expect(semTexto).toEqual([]);
  });

  it("todo destino de um grupo com hub declara sua seção", () => {
    const comHub = new Set(NAV_GROUPS.filter((g) => g.hub).map((g) => g.id));
    const semSecao = NAV_DESTINATIONS.filter((d) => comHub.has(d.group) && !d.section).map(
      (d) => d.href,
    );
    expect(semSecao).toEqual([]);
  });
});

describe("canSee", () => {
  it("nega quem está abaixo do minRole", () => {
    expect(canSee(dest("/app/audit"), MANAGER.platform, MANAGER.role)).toBe(true);
    expect(canSee(dest("/app/audit"), AGENT.platform, AGENT.role)).toBe(false);
  });

  it("destino sem minRole é visível até para viewer", () => {
    expect(canSee(dest("/app/inbox"), VIEWER.platform, VIEWER.role)).toBe(true);
  });

  it("platform admin vê tudo, inclusive sem org ativa", () => {
    for (const d of NAV_DESTINATIONS) expect(canSee(d, true, null)).toBe(true);
  });

  it("sem papel e sem ser platform admin não vê nada", () => {
    expect(canSee(dest("/app/inbox"), false, null)).toBe(false);
  });
});

describe("sidebarGroups", () => {
  it("devolve os grupos na ordem declarada em NAV_GROUPS", () => {
    const ordem = sidebarGroups(true, null).map((g) => g.group.id);
    const esperada = NAV_GROUPS.map((g) => g.id).filter((id) => ordem.includes(id));
    expect(ordem).toEqual(esperada);
  });

  it("só inclui destino marcado como sidebar", () => {
    const hrefs = sidebarGroups(true, null).flatMap((g) => g.items.map((i) => i.href));
    // Conhecimento e Agentes existem no registro, mas moram no hub/Configurações — não no sidebar.
    expect(hrefs).not.toContain("/app/ai/knowledge/sources");
    expect(hrefs).not.toContain("/app/ai/agents");
    expect(hrefs).toContain("/app/inbox");
    expect(hrefs).toContain("/app/ai/cases");
  });

  it("Etapas do funil é CRM, não Configurações — o achado que originou esta mudança", () => {
    // ⚠️ ESTA ASSERÇÃO MUDOU DE SUPERFÍCIE, e a propriedade guardada é a mesma.
    // Ela cobrava presença no SIDEBAR, que era só o jeito de a tela deixar de
    // ser "um card perdido em Configurações". Com o hub do CRM (`/app/crm`),
    // ela mora atrás de "Ver tudo em CRM" — continua sendo CRM, continua fora
    // de Configurações, e o caminho tem um clique a mais porque desenhar as
    // colunas do funil é trabalho de montagem, não de todo dia.
    //
    // O que NÃO pode voltar é o destino trocar de grupo: é isso que a primeira
    // asserção prende, e ela não depende de onde o item é desenhado.
    expect(dest("/app/settings/tenant/pipelines").group).toBe("crm");
    const hub = hubSections("crm", true, null).flatMap((s) => s.items.map((i) => i.href));
    expect(hub).toContain("/app/settings/tenant/pipelines");
  });

  it("o CRM tem hub, e o sidebar dele fica só com o uso diário", () => {
    // A lista é EXATA de propósito. `toContain` deixaria um sétimo item entrar
    // calado no sidebar. Com IA e Canais reunidos em Configurações, a barra
    // lateral acomoda Funis, Contatos, Tarefas, Prospecção, Produtos e Estúdio;
    // Campanhas, Chamadas, Respostas rápidas e Propostas seguem no hub `/app/crm`
    // (Comandas migrou para o grupo Financeiro).
    const crm = sidebarGroups(true, null).find((g) => g.group.id === "crm");
    expect(crm?.items.map((i) => i.href)).toEqual([
      "/app/kanban",
      "/app/contacts",
      "/app/tasks",
      "/app/prospecting",
      "/app/products",
      "/app/estudio",
    ]);
    const hubCrm = hubSections("crm", true, null).flatMap((s) => s.items.map((i) => i.href));
    expect(hubCrm).toContain("/app/templates");
    expect(hubCrm).not.toContain("/app/comandas");
    expect(NAV_GROUPS.find((g) => g.id === "crm")?.hub?.href).toBe("/app/crm");
  });

  it("omite o grupo inteiro quando o papel não vê nenhum item dele", () => {
    // CANAIS é todo manager+/admin: um agent não deve ver o título órfão.
    const ids = sidebarGroups(AGENT.platform, AGENT.role).map((g) => g.group.id);
    expect(ids).not.toContain("canais");
    expect(ids).toContain("atendimento");
  });

  it("Atendimento, Financeiro e Análise trazem as portas diárias; IA e Canais não têm sidebar e moram em Configurações", () => {
    const grupos = sidebarGroups(true, null, undefined, MODULOS_OPCIONAIS);
    const atendimento = grupos.find((g) => g.group.id === "atendimento");
    const financeiro = grupos.find((g) => g.group.id === "financeiro");
    const analise = grupos.find((g) => g.group.id === "analise");
    const ia = grupos.find((g) => g.group.id === "ia");
    const canais = grupos.find((g) => g.group.id === "canais");

    expect(atendimento?.items.map((i) => i.href)).toEqual([
      "/app/inbox",
      "/app/ai/cases",
      "/app/radar",
      "/app/agenda",
    ]);
    expect(financeiro?.items.map((i) => i.href)).toEqual([
      "/app/faturamento",
      "/app/operacoes",
      "/app/holding",
    ]);
    expect(
      sidebarGroups(true, null, undefined, [])
        .find((g) => g.group.id === "financeiro")
        ?.items.map((i) => i.href),
    ).toEqual(["/app/faturamento", "/app/holding"]);
    expect(NAV_GROUPS.find((g) => g.id === "financeiro")?.hub).toEqual({
      href: "/app/financeiro",
      label: "Ver tudo em Financeiro",
    });
    expect(analise?.items.map((i) => i.href)).toEqual([
      "/app/metrics",
      "/app/ads/meta",
      "/app/activities",
    ]);
    expect(NAV_GROUPS.find((g) => g.id === "analise")?.hub).toEqual({
      href: "/app/analise",
      label: "Ver tudo em Análise",
    });

    expect(GRUPOS_EM_CONFIGURACOES).toEqual(["organizacao", "ia", "canais"]);
    expect(
      NAV_DESTINATIONS.filter((d) => (d.group === "ia" || d.group === "canais") && d.sidebar),
    ).toEqual([]);
    expect(ia?.items ?? []).toEqual([]);
    expect(canais).toBeUndefined();
  });
});

describe("hubSections", () => {
  it("o hub do CRM é inventário: as telas do grupo, nas três seções", () => {
    // As seções são a régua do sidebar escrita por extenso — o que se abre todo
    // dia contra o que se define uma vez. Lista EXATA: `toContain` deixaria uma
    // tela nova entrar sem que ninguém decidisse de que lado dela ela cai.
    const secoes = hubSections("crm", true, null);
    expect(secoes.map((s) => s.section)).toEqual(["O dia a dia da venda", "Preparar a venda", "Fechar a venda"]);
    expect(secoes.flatMap((s) => s.items.map((i) => i.href))).toEqual([
      "/app/kanban",
      "/app/campaigns",
      "/app/contacts",
      "/app/companies",
      "/app/people",
      "/app/tasks",
      "/app/prospecting",
      // #1752: os planos caem embaixo de Tarefas/Prospecção, NA MESMA seção — um
      // plano é rotina do dia, não preparação nem fechamento.
      "/app/tasks/planos",
      "/app/calls",
      // #3933: a fila de ligações ativas, ao lado do histórico de chamadas. Só com o módulo ligado.
      "/app/cold-call",
      "/app/products",
      "/app/templates",
      "/app/imports",
      "/app/estudio",
      "/app/settings/tenant/pipelines",
      "/app/proposals",
    ]);
  });

  it("o hub de Financeiro reúne caixa, comandas, honorários, ERP, contas e holding nas duas seções", () => {
    const secoes = hubSections("financeiro", true, null, undefined, MODULOS_OPCIONAIS);
    expect(secoes.map((s) => s.section)).toEqual(["Caixa e resultado", "Retaguarda e estrutura"]);
    expect(secoes.find((s) => s.section === "Caixa e resultado")?.items.map((i) => i.href)).toEqual(
      ["/app/faturamento", "/app/comandas", "/app/honorarios", "/app/holding"],
    );
    expect(
      secoes.find((s) => s.section === "Retaguarda e estrutura")?.items.map((i) => i.href),
    ).toEqual(["/app/operacoes", "/app/settings/tenant/financeiro"]);
    expect(dest("/app/settings/tenant/financeiro").label).toBe("Contas e categorias");

    const semModulos = hubSections("financeiro", true, null, undefined, []);
    expect(semModulos.map((s) => s.section)).toEqual([
      "Caixa e resultado",
      "Retaguarda e estrutura",
    ]);
    expect(
      semModulos.find((s) => s.section === "Caixa e resultado")?.items.map((i) => i.href),
    ).toEqual(["/app/faturamento", "/app/holding"]);
    expect(
      semModulos.find((s) => s.section === "Retaguarda e estrutura")?.items.map((i) => i.href),
    ).toEqual(["/app/settings/tenant/financeiro"]);
  });

  it("o hub de Análise fica com os números do período e o histórico que se consulta", () => {
    const secoes = hubSections("analise", true, null, undefined, MODULOS_OPCIONAIS);
    expect(secoes.map((s) => s.section)).toEqual([
      "Os números do período",
      "O histórico que se consulta",
    ]);
    expect(
      secoes.find((s) => s.section === "Os números do período")?.items.map((i) => i.href),
    ).toEqual(["/app/metrics", "/app/ads/meta", "/app/activities"]);
    expect(
      secoes.find((s) => s.section === "O histórico que se consulta")?.items.map((i) => i.href),
    ).toEqual(["/app/ai/evolution", "/app/audit"]);
  });

  it("o Estúdio de Conteúdo só aparece no hub quando o módulo estudio_conteudo está ligado", () => {
    const hrefs = (modulos: readonly ModuloOpcional[]) =>
      hubSections("crm", true, null, undefined, modulos).flatMap((s) => s.items.map((i) => i.href));
    expect(hrefs([])).not.toContain("/app/estudio");
    expect(hrefs(["estudio_conteudo"])).toContain("/app/estudio");
  });

  it("empresas, pessoas e importação só existem com o módulo crm_b2b ligado (doc 68)", () => {
    const B2B = ["/app/companies", "/app/people", "/app/imports"];
    const hrefs = (modulos: readonly ModuloOpcional[]) =>
      hubSections("crm", true, null, undefined, modulos).flatMap((s) => s.items.map((i) => i.href));
    expect(hrefs([]).filter((h) => B2B.includes(h))).toEqual([]);
    expect(hrefs(["crm_b2b"]).filter((h) => B2B.includes(h))).toEqual(B2B);
  });

  it("agrupa a IA nas três etapas da jornada, na ordem", () => {
    const secoes = hubSections("ia", true, null).map((s) => s.section);
    expect(secoes).toEqual(["Montar o agente", "Ensinar o agente", "Acompanhar o agente"]);
  });

  it("o hub mostra também o que já está no sidebar — é inventário, não sobra", () => {
    const hrefs = hubSections("ia", true, null).flatMap((s) => s.items.map((i) => i.href));
    expect(hrefs).toContain("/app/ai/agents");
    expect(hrefs).toContain("/app/ai/knowledge/sources");
  });

  it("não vaza destino acima do papel", () => {
    const hrefs = hubSections("organizacao", VIEWER.platform, VIEWER.role).flatMap((s) =>
      s.items.map((i) => i.href),
    );
    expect(hrefs).not.toContain("/app/settings/api-tokens");
    expect(hrefs).toContain("/app/settings/profile");
  });

  it("some com a seção que ficou vazia pela permissão", () => {
    /**
     * Esta asserção era `expect(secoes).not.toContain("Dados e acesso")`, e o
     * que a fazia passar era um ACIDENTE do catálogo: por um tempo, os dois
     * destinos daquela seção eram `admin`. Quando "Dados externos" entrou nela
     * SEM `minRole` — o banco externo é lido por qualquer autenticado, decisão
     * do dono no #1130 —, a seção passou a existir para o `viewer` e o teste
     * ficou vermelho. Ele não pegou defeito nenhum: reprovou o CATÁLOGO por uma
     * mudança que a projeção tratou certo.
     *
     * A propriedade não é sobre uma seção nomeada; é sobre TODA seção, em todo
     * grupo, para todo papel. Escrita assim, ela não envelhece quando alguém
     * acrescenta, move ou reclassifica um destino.
     */
    for (const grupo of NAV_GROUPS) {
      for (const quem of [VIEWER, AGENT, MANAGER, ADMIN]) {
        for (const s of hubSections(grupo.id, quem.platform, quem.role)) {
          expect(
            s.items.length,
            `${grupo.id} / "${s.section}" veio vazia para ${quem.role}`,
          ).toBeGreaterThan(0);
        }
      }
    }

    /**
     * E a testemunha de que a projeção está mesmo sendo exercitada: precisa
     * existir ALGUMA seção que o admin vê e o viewer não. Sem isto, o laço
     * acima seguiria verde num catálogo onde nada é gateado — verde por
     * ausência de caso, que se lê igual a verde por acerto. A seção sai do
     * catálogo, nunca escrita à mão.
     */
    const secoesDe = (quem: typeof VIEWER | typeof ADMIN) =>
      new Set(
        NAV_GROUPS.flatMap((g) =>
          hubSections(g.id, quem.platform, quem.role).map((s) => `${g.id}/${s.section}`),
        ),
      );
    const doViewer = secoesDe(VIEWER);
    const somemParaOViewer = [...secoesDe(ADMIN)].filter((s) => !doViewer.has(s));
    expect(
      somemParaOViewer.length,
      "nenhuma seção some para o viewer — a projeção por papel deixou de ser exercitada",
    ).toBeGreaterThan(0);
  });
});

describe("searchable", () => {
  it("expõe todo destino visível, do sidebar ou não", () => {
    const hrefs = searchable(ADMIN.platform, ADMIN.role).map((d) => d.href);
    expect(hrefs).toContain("/app/ai/knowledge/sources");
    expect(hrefs).toContain("/app/inbox");
  });

  it("respeita o papel", () => {
    const hrefs = searchable(AGENT.platform, AGENT.role).map((d) => d.href);
    expect(hrefs).not.toContain("/app/audit");
  });
});

/**
 * #1290 — o item de menu de um módulo OPCIONAL só aparece para quem tem o módulo
 * em uso, e isso vale para TODAS as projeções do menu.
 *
 * O caso que abriu a issue é Chamadas (`/app/calls`, telefonia por SIP do #677):
 * a tela aparecia no hub e no ⌘K de toda instalação e levava a um histórico
 * vazio para quem nunca ligou a telefonia.
 *
 * A régua é a MESMA de Propostas — `capacidadesLigadas()`. Este bloco não conhece
 * `voip_trunk_settings`: ele prova a projeção, que é o que o usuário vê.
 */
describe("capacidade da organização (#1290): Chamadas só com a telefonia em uso", () => {
  /** As três projeções que desenham menu, com a lista de capacidades da organização. */
  function menu(capacidades: readonly CapacidadeDaOrganizacao[]) {
    return {
      sidebar: sidebarGroups(true, null, undefined, [], capacidades).flatMap((g) =>
        g.items.map((i) => i.href),
      ),
      hub: hubSections("crm", true, null, undefined, [], capacidades).flatMap((s) =>
        s.items.map((i) => i.href),
      ),
      busca: searchable(true, null, undefined, [], capacidades).map((d) => d.href),
    };
  }

  it("telefonia desligada para a organização: o item não existe em menu nenhum", () => {
    const sem = menu([]);
    expect(sem.hub, "o hub é menu: item de módulo desligado não pode estar nele").not.toContain(
      "/app/calls",
    );
    expect(sem.busca, "⌘K também é menu").not.toContain("/app/calls");
    expect(sem.sidebar).not.toContain("/app/calls");
  });

  it("⭐ telefonia em uso: o item aparece (controle — o filtro não esconde módulo ligado)", () => {
    const com = menu(["telefonia"]);
    expect(com.hub).toContain("/app/calls");
    expect(com.busca).toContain("/app/calls");
  });

  it("o filtro é cirúrgico: o resto do menu do CRM não se move", () => {
    // Se o filtro por capacidade derrubasse o grupo ou vizinhos, o teste acima
    // passaria e o menu teria encolhido inteiro. A DIFERENÇA exata é a régua:
    // ligar a telefonia acrescenta UMA porta, e não reorganiza as outras.
    const sem = menu([]);
    const com = menu(["telefonia"]);
    expect(com.hub.filter((h) => !sem.hub.includes(h))).toEqual(["/app/calls"]);
    expect(com.busca.filter((h) => !sem.busca.includes(h))).toEqual(["/app/calls"]);
    expect(sem.hub.filter((h) => !com.hub.includes(h))).toEqual([]);
    // Vizinhos sem condição declarada continuam no lugar — a régua deles é
    // outra (`modulo`, papel, destinos da empresa) e este filtro não a toca.
    expect(sem.hub).toContain("/app/kanban");
    expect(sem.hub).toContain("/app/products");
  });

  it("nem o administrador da instalação ganha a porta de módulo desligado", () => {
    // Medição, não escolha nova: `permitidos()` aplica `capacidade` DEPOIS de
    // `canSee()`, que é o único ponto com bypass de plataforma. Bypass é para
    // PAPEL; módulo desligado esconde para todos.
    const doAdminDaPlataforma = searchable(true, null, undefined, [], []).map((d) => d.href);
    expect(doAdminDaPlataforma).not.toContain("/app/calls");
  });

  it("esconder do menu não apaga a porta: a URL direta continua existindo", () => {
    // "Não é autorização" é contrato do registro: o item sai do menu, a tela
    // fica. Quem tem o link chega, e `/app/calls` decide lá o que fazer.
    expect(NAV_DESTINATIONS.map((d) => d.href)).toContain("/app/calls");
    expect(existsSync(join(process.cwd(), "app/app/calls/page.tsx"))).toBe(true);
  });
});
