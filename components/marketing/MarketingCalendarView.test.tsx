// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { ComponentProps } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { destinoInstagramDeTeste } from "@/lib/channels/marketing/fixtures/destino-instagram";
import { MarketingCalendarView } from "./MarketingCalendarView";

const m = vi.hoisted(() => ({
  refresh: vi.fn(), salvar: vi.fn(), mover: vi.fn(), importar: vi.fn(), evento: vi.fn(),
}));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: m.refresh }) }));
vi.mock("@/hooks/i18n/useT", () => ({ useT: () => (s: string) => s }));
vi.mock("@/hooks/i18n/useLocaleDeData", () => ({ useTagDeIdioma: () => "pt-BR" }));
vi.mock("@/app/app/marketing/actions", () => ({
  importCalendarIcsAction: m.importar, saveCalendarEventAction: m.evento,
}));
vi.mock("@/app/app/marketing/workflow-actions", () => ({
  transitionMarketingPostWorkflowAction: m.mover, saveMarketingPostDraftAction: m.salvar,
}));

type Props = ComponentProps<typeof MarketingCalendarView>;
const empresa = "11111111-1111-4111-8111-111111111111";
const outra = "22222222-2222-4222-8222-222222222222";
const marca = "33333333-3333-4333-8333-333333333333";
const idConexao = "44444444-4444-4444-8444-444444444444";
const hora = "2027-07-02T01:30:00Z";
const evento = {
  id: "evento", organizationId: empresa, brandId: null, campaignId: null, eventType: "seasonal",
  title: "Encontro anual", description: "", startsOn: "2026-07-01", endsOn: "2026-07-01",
  recurrenceRule: "YEARLY", color: null, externalUid: "encontro",
} as const;
const post = {
  id: "a", title: "Imagem A", organizationId: empresa, organizationName: "Empresa A",
  entryKind: "post", status: "scheduled", targets: [], mediaItems: [], tags: [],
  scheduledAt: hora, createdAt: hora, updatedAt: hora, revision: 3, approvedRevision: 3,
};
function dados(posts = [post], initialMode: Props["initialMode"] = "lista") {
  return {
    ctx: {
      activeOrg: { id: empresa, displayName: "Empresa A", timezone: "America/Sao_Paulo" },
      consolidatedMode: true, selectedBrandId: null, brands: [],
    },
    posts, events: [], campaigns: [], members: [], authorizedDestinations: [],
    initialMode, initialMonth: "2027-07",
  } as unknown as Props;
}

afterEach(() => { cleanup(); vi.clearAllMocks(); });

describe("Calendário do Marketing", () => {
  it("projeta datas anuais e intervalos já iniciados, sem truncar o mês após 45 dias", () => {
    const props = dados([], "mes");
    props.events = [
      evento,
      { ...evento, id: "longo", title: "Campanha longa", recurrenceRule: null, startsOn: "2027-01-01", endsOn: "2027-08-31" },
      { ...evento, id: "futuro", title: "A partir do próximo ano", startsOn: "2028-07-01", endsOn: "2028-07-01" },
    ];
    render(<MarketingCalendarView {...props} />);
    const mes = within(screen.getByLabelText("Grade mensal do calendário editorial"));
    expect(mes.getAllByTitle("Campanha longa")).toHaveLength(42);
    expect(mes.getAllByTitle("Encontro anual")).toHaveLength(1);
    expect(mes.queryByTitle("A partir do próximo ano")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Próximo período" }));
    expect(mes.queryByTitle("Encontro anual")).toBeNull();
    expect(mes.getAllByTitle("Campanha longa")).toHaveLength(31);
  });

  it("mantém a ocorrência anual que atravessa dezembro na semana de janeiro", () => {
    render(<MarketingCalendarView {...dados([], "semana")} initialMonth="2027-01"
      events={[{ ...evento, startsOn: "2024-12-31", endsOn: "2025-01-02" }]} />);
    const semana = within(screen.getByLabelText("Grade semanal do calendário editorial"));
    expect(semana.getAllByText(/Encontro anual/)).toHaveLength(3);
  });

  it("mostra 29 de fevereiro no dia 28 em ano comum e preserva na lista datas fora do mês", () => {
    render(<MarketingCalendarView {...dados([], "lista")} initialMonth="2027-02" events={[
      { ...evento, startsOn: "2024-02-29", endsOn: "2024-02-29" },
      { ...evento, id: "anterior", title: "Data anterior", startsOn: "2025-03-01", endsOn: "2025-03-01", recurrenceRule: null },
    ]} />);
    const lista = within(screen.getByLabelText("Agenda editorial em lista"));
    expect(lista.getByText("28/02/2027")).toBeTruthy();
    expect(lista.getByText("01/03/2025")).toBeTruthy();
    expect(lista.getAllByText(/Encontro anual/)).toHaveLength(1);
  });

  it("permite filtrar campanhas consolidadas, mas só vincula campanhas da empresa ativa", () => {
    const props = dados();
    props.campaigns = [
      { id: "a", organizationId: empresa, name: "Campanha A" },
      { id: "b", organizationId: outra, name: "Campanha B" },
    ];
    const tela = render(<MarketingCalendarView {...props} />);
    expect(within(screen.getByLabelText("Campanha")).getByText("Campanha B")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Nova data sazonal" }));
    const seletor = screen.getByLabelText("Campanha vinculada");
    expect(within(seletor).queryByText("Campanha B")).toBeNull();
    fireEvent.change(seletor, { target: { value: "a" } });
    fireEvent.change(screen.getByLabelText("Título"), { target: { value: "Marco de teste" } });
    tela.rerender(<MarketingCalendarView {...props} campaigns={[]} />);
    const botao = screen.getByRole("button", { name: "Salvar no calendário" });
    expect(botao.hasAttribute("disabled")).toBe(true);
    fireEvent.submit(botao.closest("form")!);
    expect(m.evento).not.toHaveBeenCalled();
    fireEvent.change(seletor, { target: { value: "" } });
    expect(botao.hasAttribute("disabled")).toBe(false);
  });

  it("filtra a mesma conta remota pela empresa, conexão, marca e destino certos", () => {
    const props = dados();
    const alvo = destinoInstagramDeTeste(idConexao, "mesmo-perfil");
    const destino = {
      grantId: "permissao-1", organizationId: empresa, connectionId: idConexao, connectionLabel: "Conta principal",
      remoteDestinationId: alvo.destination_id, network: alvo.platform, providerId: alvo.provider,
      grantEnabled: true, connectionEnabled: true, brandId: marca, networkLabel: "Instagram",
      displayName: "Meu perfil", providerTitle: "Conexão autorizada",
    };
    const p = { ...props.posts[0]!, targets: [alvo], brandId: marca };
    props.posts = [
      p,
      { ...p, id: "b", title: "Empresa B apenas", organizationId: outra, organizationName: "Empresa B" },
      { ...p, id: "c", title: "Conta secundária", targets: [{ ...alvo, connection_id: outra }] },
      { ...p, id: "d", title: "Perfil diferente", targets: [{ ...alvo, destination_id: "outro" }] },
      { ...p, id: "e", title: "Outra marca", brandId: outra },
    ];
    props.authorizedDestinations = [
      destino,
      { ...destino, grantId: "permissao-2", connectionId: outra, connectionLabel: "Conta secundária" },
      { ...destino, grantId: "permissao-3", organizationId: outra, displayName: "Alheia" },
      { ...destino, grantId: "permissao-4", grantEnabled: false, displayName: "Sem concessão" },
      { ...destino, grantId: "permissao-5", connectionEnabled: false, displayName: "Conexão inativa" },
    ] as unknown as Props["authorizedDestinations"];
    const tela = render(<MarketingCalendarView {...props} />);
    const lista = within(screen.getByLabelText("Agenda editorial em lista"));
    const filtro = screen.getByLabelText("Conta autorizada");
    const principal = within(filtro).getByRole("option", { name: /Conta principal/ }) as HTMLOptionElement;
    const secundaria = within(filtro).getByRole("option", { name: /Conta secundária/ }) as HTMLOptionElement;
    expect(principal.value).not.toBe(secundaria.value);
    expect(within(filtro).queryByText(/Alheia|Sem concessão|Conexão inativa/)).toBeNull();
    fireEvent.change(filtro, { target: { value: principal.value } });
    expect(lista.getByText("Imagem A")).toBeTruthy();
    expect(lista.queryByText(/Empresa B apenas|Conta secundária|Perfil diferente|Outra marca/)).toBeNull();
    fireEvent.change(filtro, { target: { value: secundaria.value } });
    expect(lista.getByText("Conta secundária")).toBeTruthy();
    expect(lista.queryByText("Imagem A")).toBeNull();
    tela.rerender(<MarketingCalendarView {...props} authorizedDestinations={[]} />);
    expect(within(filtro).getByRole("option", { name: "Indisponível" }).hasAttribute("disabled")).toBe(true);
    expect(lista.queryByText(/Imagem A|Conta secundária/)).toBeNull();
    fireEvent.change(filtro, { target: { value: "all" } });
    expect(lista.getByText("Empresa B apenas")).toBeTruthy();
    expect(m.mover).not.toHaveBeenCalled();
  });

  it("mantém a semana navegável pelo teclado com nome comprido, marca e botões de ação", () => {
    const props = dados([post], "semana");
    const longo = "EmpresaDeNomeLongo".repeat(6);
    props.posts = [{ ...props.posts[0]!, organizationName: longo, brandName: "Marca visível" }];
    render(<MarketingCalendarView {...props} />);
    const semana = screen.getByLabelText("Grade semanal do calendário editorial");
    semana.focus();
    expect(document.activeElement).toBe(semana);
    expect(semana.className).toContain("overflow-x-auto");
    const cartao = within(semana).getByRole("article");
    expect(cartao.textContent).toContain(longo);
    expect(cartao.textContent).toContain("Marca visível");
    expect(within(cartao).getByRole("link", { name: "Abrir" })).toBeTruthy();
    expect(within(cartao).getByRole("button", { name: "Reagendar" })).toBeTruthy();
    expect(within(semana).getAllByRole("button", { name: "Criar item neste dia" })).toHaveLength(7);
  });

  it("identifica a empresa da aba ao importar um arquivo e ao salvar um marco da marca", async () => {
    const props = dados();
    const ctx = { ...props.ctx, selectedBrandId: marca, brands: [{ id: marca, organization_id: empresa }] } as Props["ctx"];
    m.evento.mockResolvedValueOnce({ ok: true, data: { eventId: "evento" } });
    m.importar.mockResolvedValueOnce({ ok: true, data: { importedCount: 1 } });
    render(<MarketingCalendarView {...props} ctx={ctx} />);
    fireEvent.click(screen.getByRole("button", { name: "Nova data sazonal" }));
    fireEvent.change(screen.getByLabelText("Título"), { target: { value: "Marco de teste" } });
    fireEvent.click(screen.getByRole("button", { name: "Salvar no calendário" }));
    await waitFor(() => expect(m.refresh).toHaveBeenCalledTimes(1));
    expect(m.evento).toHaveBeenCalledWith(expect.objectContaining({
      orgIdDaAba: empresa, brandId: marca, title: "Marco de teste",
    }));
    fireEvent.click(screen.getByRole("button", { name: "Importar .ics" }));
    const icsContent = "BEGIN:VCALENDAR\nBEGIN:VEVENT\nSUMMARY:Marco\nDTSTART:20270701\nEND:VEVENT\nEND:VCALENDAR";
    fireEvent.change(screen.getByLabelText("Conteúdo iCalendar (.ics)"), { target: { value: icsContent } });
    fireEvent.click(screen.getByRole("button", { name: "Importar eventos" }));
    await waitFor(() => expect(m.refresh).toHaveBeenCalledTimes(2));
    expect(m.importar).toHaveBeenCalledWith({ orgIdDaAba: empresa, brandId: marca, icsContent });
    expect(m.salvar).not.toHaveBeenCalled();
  });

  it("distingue indisponibilidade de ausência de lançamentos e oferece nova leitura", () => {
    const props = dados([]);
    const tela = render(<MarketingCalendarView {...props} unavailable />);
    expect(screen.getByRole("alert").textContent).toContain("Não foi possível carregar");
    expect(screen.queryByText(/Nenhum item/)).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Tentar novamente" }));
    expect(m.refresh).toHaveBeenCalledTimes(1);
    tela.rerender(<MarketingCalendarView {...props} />);
    expect(screen.queryByRole("alert")).toBeNull();
    expect(screen.getByText(/Nenhum item/)).toBeTruthy();
  });

  it("identifica a empresa no consolidado e restringe edição e reagendamento à ativa", () => {
    render(<MarketingCalendarView {...dados([
      post, { ...post, id: "b", title: "Imagem B", organizationId: outra, organizationName: "Empresa B" },
    ])} />);
    const lista = within(screen.getByLabelText("Agenda editorial em lista"));
    expect(lista.getByText("Empresa A")).toBeTruthy();
    expect(lista.getByText("Empresa B · Somente leitura")).toBeTruthy();
    expect(lista.getAllByRole("button", { name: "Reagendar" })).toHaveLength(1);
    const editar = lista.getByRole("link", { name: "Editar no compositor" });
    expect(editar.getAttribute("href")).toContain("editar=a");
    expect(lista.getAllByText(/Agendado:.*01\/07\/2027.*22:30/)).toHaveLength(2);
  });

  it("exporta somente a empresa ativa e não troca uma marca alheia por todas as marcas", () => {
    const props = dados();
    const tela = render(<MarketingCalendarView {...props} />);
    function exportacao() {
      return screen.getByRole("link", { name: /Exportar .ics.*Empresa ativa: Empresa A/ }).getAttribute("href");
    }
    expect(exportacao()).toBe("/api/v1/marketing/calendar/ics?organization_id=" + empresa);
    const ctx = { ...props.ctx, selectedBrandId: marca, brands: [{ id: marca, organization_id: empresa }] } as Props["ctx"];
    tela.rerender(<MarketingCalendarView {...props} ctx={ctx} />);
    expect(exportacao()).toBe("/api/v1/marketing/calendar/ics?organization_id=" + empresa + "&brand_id=" + marca);
    tela.rerender(<MarketingCalendarView {...props} ctx={{ ...ctx, brands: ctx.brands.map((b) =>
      ({ ...b, organization_id: outra })) }} />);
    expect(screen.queryByRole("link", { name: /Exportar .ics/ })).toBeNull();
    expect(screen.getByRole("button", { name: /Exportar .ics/ }).hasAttribute("disabled")).toBe(true);
    expect(screen.queryByRole("link", { name: "Nova postagem" })).toBeNull();
    for (const name of ["Importar .ics", "Nova data sazonal", "Adicionar neste dia"]) {
      const botao = screen.getByRole("button", { name });
      expect(botao.hasAttribute("disabled")).toBe(true);
      fireEvent.click(botao);
    }
    expect(screen.queryByLabelText("Título")).toBeNull();
    expect(screen.queryByLabelText("Conteúdo iCalendar (.ics)")).toBeNull();
    expect(m.importar).not.toHaveBeenCalled();
    expect(m.evento).not.toHaveBeenCalled();
  });

  it.each([
    ["unknown", "Reconciliando"], ["processing", "Publicando"], ["partial", "Falha parcial"],
  ])("não oferece reagendamento nem rótulo de rascunho em %s", (status, rotulo) => {
    render(<MarketingCalendarView {...dados([{ ...post, status }])} />);
    const lista = within(screen.getByLabelText("Agenda editorial em lista"));
    expect(lista.getByText(rotulo)).toBeTruthy();
    expect(lista.queryByText("Rascunho")).toBeNull();
    expect(lista.queryByText(/Agendado:/)).toBeNull();
    expect(lista.queryByRole("button", { name: "Reagendar" })).toBeNull();
    expect(m.mover).not.toHaveBeenCalled();
  });

  it.each(["approved", "draft", "cancelled"])("data planejada não equivale a agendamento em %s", (status) => {
    render(<MarketingCalendarView {...dados([{ ...post, status }])} />);
    const lista = within(screen.getByLabelText("Agenda editorial em lista"));
    expect(lista.getByText(status === "approved" ? "Aprovado" : status === "draft" ? "Rascunho" : "Cancelado")).toBeTruthy();
    expect(lista.queryByText(/Agendado:/)).toBeNull();
    expect(lista.getByText(/Data .*22:30/)).toBeTruthy();
  });

  it("confere também o horário original ao reagendar uma postagem pelo calendário", async () => {
    const props = dados();
    props.posts = [{ ...props.posts[0]!, targets: [destinoInstagramDeTeste(idConexao, "perfil")] }];
    m.mover.mockResolvedValueOnce({ ok: true, data: { status: "scheduled" } });
    render(<MarketingCalendarView {...props} />);
    fireEvent.click(screen.getByRole("button", { name: "Reagendar" }));
    fireEvent.change(screen.getByLabelText("Nova data e horário local"), { target: { value: "2099-04-19T12:30" } });
    fireEvent.click(screen.getByRole("button", { name: "Confirmar novo horário" }));
    await waitFor(() => expect(m.mover).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      postId: "a", expectedRevision: 3, operation: "reschedule", expectedScheduledFor: hora, expectedUpdatedAt: hora,
      localDateTime: "2099-04-19T12:30",
    })));
    expect(m.salvar).not.toHaveBeenCalled();
  });

  it("mudar a data de uma postagem cancelada sem aprovação obrigatória só planeja o rascunho", async () => {
    const props = dados();
    props.posts = [{ ...props.posts[0]!, status: "cancelled", approvalRequired: false,
      targets: [destinoInstagramDeTeste(idConexao, "perfil")] }];
    m.salvar.mockResolvedValueOnce({ ok: true, data: { status: "draft", revision: 4, postId: "a" } });
    render(<MarketingCalendarView {...props} />);
    fireEvent.click(screen.getByRole("button", { name: "Reagendar" }));
    fireEvent.click(screen.getByRole("button", { name: "Confirmar novo horário" }));
    await waitFor(() => expect(m.salvar).toHaveBeenCalledTimes(1));
    expect(m.mover).not.toHaveBeenCalled();
    expect(m.salvar).toHaveBeenCalledWith(expect.objectContaining({
      postId: "a", organizationId: empresa, expectedRevision: 3,
    }));
  });
});
