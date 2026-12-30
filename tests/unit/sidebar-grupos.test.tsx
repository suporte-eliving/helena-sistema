/**
 * Sidebar agrupado por objetivo. O que estes testes protegem:
 *
 *  - a hierarquia existe (o usuário reclamou de 17 itens no mesmo peso visual);
 *  - Funis é alcançável sem passar por Configurações — o achado que originou tudo;
 *  - agrupar não criou cabeçalho órfão (grupo cujos filhos a permissão filtrou);
 *  - colapsado não renderiza título nenhum: 6 rótulos em 64px seria ilegível.
 *
 * A regra de quem-vê-o-quê é do registro e está coberta em
 * `navegacao-registry.test.ts`; aqui é a superfície.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";

import { NavHub } from "@/components/shell/NavHub";
import { Sidebar } from "@/components/shell/Sidebar";
import type { ActiveOrg, AuthUser } from "@/lib/auth/types";

const authRef: { user: Pick<AuthUser, "is_platform_admin">; activeOrg: ActiveOrg | null } = {
  user: { is_platform_admin: false },
  activeOrg: null,
};

vi.mock("@/hooks/auth/AuthProvider", () => ({
  useAuth: () => authRef,
  usePermission: () => false,
}));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ prefetch: vi.fn() }),
  usePathname: () => "/app/inbox",
}));
vi.mock("@/components/connections/ConnectionHealthDot", () => ({
  ConnectionHealthDot: ({ id, className }: { id?: string; className?: string }) => (
    <span data-testid="marcador-saude-conexao" className={className}>
      <span id={id} className="sr-only">Nenhuma conexão</span>
    </span>
  ),
}));
// Os contadores leem pelo React Query; aqui não há provider, e o NÚMERO não é
// o objeto destes casos (mora em contador-de-casos/contador-da-fila.test.tsx).
// O dublê desenha um marcador vazio: o que se mede aqui é ONDE o Sidebar o põe.
vi.mock("@/components/shell/ContadorDeCasos", () => ({
  ContadorDeCasos: ({ compacto }: { compacto: boolean }) => (
    <span data-testid="marcador-casos" data-compacto={String(compacto)} />
  ),
}));
vi.mock("@/components/shell/ContadorDaFila", () => ({
  ContadorDaFila: ({ compacto }: { compacto: boolean }) => (
    <span data-testid="marcador-fila" data-compacto={String(compacto)} />
  ),
}));
vi.mock("@/components/shell/ContadorDeTarefas", () => ({
  ContadorDeTarefas: ({ compacto }: { compacto: boolean }) => (
    <span data-testid="marcador-tarefas" data-compacto={String(compacto)} />
  ),
}));
vi.mock("@/app/actions/shell/toggleSidebar", () => ({
  toggleSidebar: vi.fn(),
}));
// Busca a versão via react-query; sem QueryClientProvider ele lança, e o
// rodapé de versão não é o que estes testes examinam.
vi.mock("@/components/shell/VersionFooter", () => ({
  VersionFooter: () => null,
}));

function comoPapel(
  role: ActiveOrg["role"],
  opcoes?: Pick<ActiveOrg, "modulos_ligados" | "interface_settings">,
) {
  authRef.user = { is_platform_admin: false };
  authRef.activeOrg = { orgId: "org-1", name: "Org", role, ...opcoes };
}

afterEach(cleanup);

describe("Sidebar agrupado", () => {
  it("lembra grupos recolhidos, acompanha a outra aba e ignora dados inválidos", () => {
    comoPapel("admin");
    const key = "sidebar-grupos-fechados";
    const original = localStorage.getItem(key);
    try {
      localStorage.setItem(key, "{");
      const tela = render(<Sidebar collapsed={false} />);
      const botao = () => screen.getByRole("button", { name: "Marketing" });
      expect(botao()).toHaveAttribute("aria-expanded", "true");
      fireEvent.click(botao());
      expect(botao()).toHaveAttribute("aria-expanded", "false");
      const recolhidos = localStorage.getItem(key);
      expect(JSON.parse(recolhidos!)).toHaveLength(1);
      tela.unmount();
      render(<Sidebar collapsed={false} />);
      expect(botao()).toHaveAttribute("aria-expanded", "false");
      act(() => {
        localStorage.setItem(key, "[3]");
        window.dispatchEvent(new StorageEvent("storage", { key }));
      });
      expect(botao()).toHaveAttribute("aria-expanded", "true");
      act(() => {
        localStorage.setItem(key, recolhidos!);
        window.dispatchEvent(new StorageEvent("storage", { key }));
      });
      expect(botao()).toHaveAttribute("aria-expanded", "false");
      act(() => {
        localStorage.removeItem(key);
        window.dispatchEvent(new StorageEvent("storage", { key: null }));
      });
      expect(botao()).toHaveAttribute("aria-expanded", "true");
    } finally {
      if (original === null) localStorage.removeItem(key);
      else localStorage.setItem(key, original);
    }
  });

  it("continua abrindo e recolhendo quando o navegador bloqueia o armazenamento", () => {
    comoPapel("admin");
    const leitura = vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => { throw new Error("indisponível"); });
    const escrita = vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => { throw new Error("indisponível"); });
    try {
      render(<Sidebar collapsed={false} />);
      const botao = screen.getByRole("button", { name: "Marketing" });
      fireEvent.click(botao);
      expect(botao).toHaveAttribute("aria-expanded", "false");
      fireEvent.click(botao);
      expect(botao).toHaveAttribute("aria-expanded", "true");
    } finally {
      leitura.mockRestore();
      escrita.mockRestore();
    }
  });

  it("renderiza os títulos operacionais na ordem de uso, sem Agente de IA nem Canais", () => {
    comoPapel("admin");
    render(<Sidebar collapsed={false} />);
    const nav = screen.getByRole("navigation", { name: "Navegação principal" });
    const titulos = within(nav)
      .getAllByRole("heading")
      .map((el) => el.textContent?.trim())
      .filter(Boolean);
    // Organização, Agente de IA e Canais não têm cabeçalho na barra lateral:
    // ficam reunidos em Configurações no rodapé fixo, liberando a dobra para a operação diária.
    expect(titulos).toEqual(["Atendimento", "CRM", "Marketing", "Financeiro", "Análise"]);
    expect(titulos).not.toContain("Agente de IA");
    expect(titulos).not.toContain("Canais");
  });

  it("exibe Estúdio, ERP, Produtos, Prospecção, Faturamento e Holding quando habilitados", () => {
    comoPapel("admin", { modulos_ligados: ["estudio_conteudo", "erp_operacoes"] });
    render(<Sidebar collapsed={false} />);
    const nav = screen.getByRole("navigation", { name: "Navegação principal" });
    expect(within(nav).getByRole("link", { name: "Estúdio" })).toHaveAttribute(
      "href",
      "/app/estudio",
    );
    expect(within(nav).getByRole("link", { name: "ERP" })).toHaveAttribute(
      "href",
      "/app/operacoes",
    );
    expect(within(nav).getByRole("link", { name: "Produtos" })).toHaveAttribute(
      "href",
      "/app/products",
    );
    expect(within(nav).getByRole("link", { name: "Prospecção" })).toHaveAttribute(
      "href",
      "/app/prospecting",
    );
    expect(within(nav).getByRole("link", { name: "Faturamento" })).toHaveAttribute(
      "href",
      "/app/faturamento",
    );
    expect(within(nav).getByRole("link", { name: "Holding" })).toHaveAttribute(
      "href",
      "/app/holding",
    );

    cleanup();
    // Controle: com os módulos desligados, Estúdio e ERP somem do menu lateral.
    comoPapel("admin", { modulos_ligados: [] });
    render(<Sidebar collapsed={false} />);
    expect(screen.queryByRole("link", { name: "Estúdio" })).toBeNull();
    expect(screen.queryByRole("link", { name: "ERP" })).toBeNull();
  });

  it("leva às Etapas do funil pelo CRM, e não por Configurações", () => {
    comoPapel("admin");
    render(<Sidebar collapsed={false} />);
    // ⚠️ O CAMINHO MUDOU, A PROPRIEDADE NÃO. Etapas do funil saiu do menu para
    // dentro do hub do CRM quando Tarefas virou o quinto destino do grupo e o
    // menu passou a rolar. A porta continua sendo CRM — "Ver tudo em CRM" leva
    // a `/app/crm`, e é lá que a tela aparece —, nunca Configurações, que é o
    // enterro que originou toda esta reorganização.
    //
    // O que este teste prende é a porta EXISTIR no grupo certo do sidebar; que
    // ela desemboca na tela é o e2e `navegacao.spec.ts` que percorre, clicando.
    const hub = screen.getByRole("link", { name: /Ver tudo em CRM/ });
    expect(hub).toHaveAttribute("href", "/app/crm");
    expect(screen.queryByRole("link", { name: "Etapas do funil" })).toBeNull();
  });

  it("o número de Casos mora no item de Casos, o da Fila no de Inbox e o de Tarefas no de Tarefas", () => {
    comoPapel("admin");
    render(<Sidebar collapsed={false} />);
    const casos = screen.getAllByTestId("marcador-casos");
    const fila = screen.getAllByTestId("marcador-fila");
    const tarefas = screen.getAllByTestId("marcador-tarefas");
    expect(casos).toHaveLength(1);
    expect(fila).toHaveLength(1);
    expect(tarefas).toHaveLength(1);
    expect(casos[0]!.closest("a")).toHaveAttribute("href", "/app/ai/cases");
    expect(fila[0]!.closest("a")).toHaveAttribute("href", "/app/inbox");
    // O contador de tarefas NÃO pode cair no item do Inbox nem no de Casos: ele
    // é do item que leva à tela de Tarefas (#3938).
    expect(tarefas[0]!.closest("a")).toHaveAttribute("href", "/app/tasks");
    // Roteadores saiu do menu para Casos caber (a folga era menos de uma linha).
    expect(screen.queryByRole("link", { name: "Roteadores" })).toBeNull();
    cleanup();
    // Recolhido, o contador vira ponto — é o componente que decide, com esta dica.
    render(<Sidebar collapsed />);
    expect(screen.getByTestId("marcador-casos")).toHaveAttribute("data-compacto", "true");
    expect(screen.getByTestId("marcador-tarefas")).toHaveAttribute("data-compacto", "true");
  });

  it("e os dois itens de funil não disputam o mesmo nome", () => {
    comoPapel("admin");
    render(<Sidebar collapsed={false} />);
    expect(screen.getByRole("link", { name: "Funis" })).toHaveAttribute("href", "/app/kanban");
  });

  it("desenterra Audit Log — e Nuvemshop ficou de fora, por escolha", () => {
    comoPapel("admin");
    render(<Sidebar collapsed={false} />);
    // ⚠️ O CAMINHO MUDOU, A PROPRIEDADE NÃO. O que esta linha sempre prendeu é
    // que Audit Log deixou de existir só como card enterrado em Configurações.
    // Quando Atividades (PR #583) virou o quinto destino do grupo Análise e o
    // menu passou a rolar em 900px, a resposta foi o hub do grupo — como o
    // comentário de densidade do `Sidebar.tsx` já mandava. Audit Log foi para
    // dentro dele: a porta agora é "Ver tudo em Análise", nunca Configurações.
    //
    // Que a porta desemboca na tela é o e2e `navegacao.spec.ts` que percorre,
    // clicando; aqui prende-se que ela EXISTE, no grupo certo do sidebar.
    //
    // Canal oficial não está aqui de propósito: virou aba de Conexões no PR
    // #105, e Conexões é a porta.
    const hubAnalise = screen.getByRole("link", { name: /Ver tudo em Análise/ });
    expect(hubAnalise).toHaveAttribute("href", "/app/analise");
    expect(screen.queryByRole("link", { name: /Audit Log/ })).toBeNull();

    // NUVEMSHOP SAIU, e esta linha é a reversão explícita de uma decisão que
    // este mesmo teste travava: a integração tinha sido "desenterrada" para o
    // menu justamente por não ter link nenhum. O dono do produto pediu para
    // ocultá-la — não usa a integração —, então o que era garantia virou o
    // contrário, e fica dito aqui para ninguém "consertar" de volta sem saber.
    //
    // Some do MENU, não do produto: a rota e a página seguem de pé e o ⌘K
    // continua achando (`searchable()` filtra por papel, nunca por `sidebar`).
    expect(screen.queryByRole("link", { name: /Nuvemshop/ })).toBeNull();
  });

  it("Configurações fica no rodapé fora do scroll e exibe o ponto de saúde de conexão para admin", () => {
    comoPapel("admin");
    render(<Sidebar collapsed={false} />);
    const config = screen.getByRole("link", { name: /Configurações/ });
    expect(config).toHaveAttribute("href", "/app/settings");
    // Fora da <nav> que rola.
    const nav = screen.getByRole("navigation", { name: "Navegação principal" });
    expect(nav.contains(config)).toBe(false);
    // Conexões vive em Configurações e é admin: o ponto de saúde sobe ao link do rodapé.
    expect(within(config).getByTestId("marcador-saude-conexao")).toBeTruthy();
    expect(config).toHaveAccessibleName("Configurações");
    expect(config).toHaveAccessibleDescription("Nenhuma conexão");

    cleanup();
    // Controle negativo: agent não vê Conexões, então o ponto não aparece no rodapé.
    comoPapel("agent");
    render(<Sidebar collapsed={false} />);
    const configAgent = screen.getByRole("link", { name: /Configurações/ });
    expect(within(configAgent).queryByTestId("marcador-saude-conexao")).toBeNull();
    expect(configAgent).not.toHaveAttribute("aria-describedby");
  });

  it("não deixa cabeçalho órfão quando a permissão ou a escolha esvazia o grupo", () => {
    comoPapel("agent", {
      interface_settings: { preset: "completa", destinos: ["/app/inbox"] },
    });
    render(<Sidebar collapsed={false} />);
    const titulos = screen.getAllByRole("heading").map((el) => el.textContent?.trim());
    expect(titulos).toEqual(["Atendimento"]);
    expect(titulos).not.toContain("Canais");
    expect(titulos).not.toContain("Agente de IA");
    expect(titulos).not.toContain("CRM");
    expect(titulos).not.toContain("Financeiro");
    expect(titulos).not.toContain("Análise");
  });

  it("oferece o hub dos grupos laterais que têm um, sem exibir Ver tudo em IA na barra", () => {
    comoPapel("admin");
    render(<Sidebar collapsed={false} />);
    expect(screen.getByRole("link", { name: /Ver tudo em CRM/ })).toHaveAttribute(
      "href",
      "/app/crm",
    );
    expect(screen.getByRole("link", { name: /Ver tudo em Marketing/ })).toHaveAttribute(
      "href",
      "/app/marketing",
    );
    expect(screen.getByRole("link", { name: /Ver tudo em Financeiro/ })).toHaveAttribute(
      "href",
      "/app/financeiro",
    );
    expect(screen.getByRole("link", { name: /Ver tudo em Análise/ })).toHaveAttribute(
      "href",
      "/app/analise",
    );
    expect(screen.queryByRole("link", { name: /Ver tudo em IA/ })).toBeNull();
  });

  it("renderiza o hub dedicado de Financeiro com Faturamento, Comandas, Honorários, ERP, Contas e categorias e Holding", () => {
    render(
      <NavHub
        group="financeiro"
        modulosLigados={["financeiro", "honorarios", "erp_operacoes"]}
        isPlatformAdmin={false}
        role="admin"
        title="Financeiro"
        subtitle="Caixa, contas a pagar e receber, DRE, retaguarda operacional e consolidação do negócio."
      />,
    );
    const secoes = screen.getAllByRole("heading", { level: 2 }).map((h) => h.textContent?.trim());
    expect(secoes).toEqual(["Caixa e resultado", "Retaguarda e estrutura"]);
    expect(screen.getByRole("link", { name: /Faturamento/ })).toHaveAttribute(
      "href",
      "/app/faturamento",
    );
    expect(screen.getByRole("link", { name: /Comandas/ })).toHaveAttribute(
      "href",
      "/app/comandas",
    );
    expect(screen.getByRole("link", { name: /Honorários/ })).toHaveAttribute(
      "href",
      "/app/honorarios",
    );
    expect(screen.getByRole("link", { name: /ERP/ })).toHaveAttribute("href", "/app/operacoes");
    expect(screen.getByRole("link", { name: /Contas e categorias/ })).toHaveAttribute(
      "href",
      "/app/settings/tenant/financeiro",
    );
    expect(screen.getByRole("link", { name: /Holding/ })).toHaveAttribute("href", "/app/holding");

    cleanup();
    // Controle com módulos desligados: apenas Faturamento, Contas e categorias e Holding permanecem.
    render(
      <NavHub
        group="financeiro"
        modulosLigados={[]}
        isPlatformAdmin={false}
        role="admin"
        title="Financeiro"
        subtitle=""
      />,
    );
    expect(screen.getByRole("link", { name: /Faturamento/ })).toHaveAttribute(
      "href",
      "/app/faturamento",
    );
    expect(screen.getByRole("link", { name: /Contas e categorias/ })).toHaveAttribute(
      "href",
      "/app/settings/tenant/financeiro",
    );
    expect(screen.getByRole("link", { name: /Holding/ })).toHaveAttribute("href", "/app/holding");
    expect(screen.queryByRole("link", { name: /Comandas/ })).toBeNull();
    expect(screen.queryByRole("link", { name: /Honorários/ })).toBeNull();
    expect(screen.queryByRole("link", { name: /ERP/ })).toBeNull();
  });

  it("reúne Canais e IA na central de Configurações via NavHub extraGroups", () => {
    render(
      <NavHub
        group="organizacao"
        extraGroups={["canais", "ia"]}
        modulosLigados={[]}
        isPlatformAdmin={false}
        role="admin"
        title="Configurações"
        subtitle="Sua conta, os dados da empresa e quem tem acesso ao quê."
      />,
    );
    expect(screen.getByRole("link", { name: /Conexões/ })).toHaveAttribute(
      "href",
      "/app/connections",
    );
    expect(screen.getByRole("link", { name: /Webhooks/ })).toHaveAttribute(
      "href",
      "/app/webhooks",
    );
    expect(screen.getByRole("link", { name: /Agentes/ })).toHaveAttribute(
      "href",
      "/app/ai/agents",
    );
    expect(screen.getByRole("link", { name: /Conhecimento/ })).toHaveAttribute(
      "href",
      "/app/ai/knowledge/sources",
    );
  });

  it("colapsado esconde os títulos mas mantém os links", () => {
    comoPapel("admin");
    render(<Sidebar collapsed />);
    expect(screen.queryAllByRole("heading")).toHaveLength(0);
    expect(screen.getByRole("link", { name: /Inbox/ })).toBeTruthy();
  });

  it("marca a rota atual com aria-current", () => {
    comoPapel("admin");
    render(<Sidebar collapsed={false} />);
    expect(screen.getByRole("link", { name: /Inbox/ })).toHaveAttribute("aria-current", "page");
    // "Kanban" saiu da interface; o item da mesma URL agora se chama "Funis".
    expect(screen.getByRole("link", { name: "Funis" })).not.toHaveAttribute("aria-current");
  });
});
