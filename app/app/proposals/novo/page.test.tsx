import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { ApiError } from "@/lib/api/types";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { contexto } from "@/tests/helpers/identidade-aba";

import NewProposalPage from "./page";

const org = "11111111-1111-4111-8111-111111111111";
const outra = "22222222-2222-4222-8222-222222222222";
const criadoEm = "2026-11-30T10:00:00.000001+00:00";
const id = (n: number) => "aaaaaaaa-aaaa-4aaa-8aaa-" + String(n).padStart(12, "0");
const negocio = (n: number, empresa = org) => ({
  id: id(n),
  organization_id: empresa,
  created_at: criadoEm,
  title: "Negócio " + n,
  contact_id: id(n + 1000) as string | null,
  contacts: {
    id: id(n + 1000), name: "Pessoa " + n, display_name: null, phone_number: null,
    organization_id: empresa,
  },
});
const h = vi.hoisted(() => ({
  usuario: vi.fn(), empresa: vi.fn(), banco: vi.fn(), post: vi.fn(), push: vi.fn(),
}));
vi.mock("@/hooks/auth/AuthProvider", () => import("@/tests/helpers/identidade-aba"));

vi.mock("@/lib/auth/server", () => ({ requireAuth: h.usuario, resolveActiveOrg: h.empresa }));
vi.mock("@/lib/supabase/server", () => ({ createClient: h.banco }));
vi.mock("@/lib/api/client", () => ({ apiClient: { post: h.post } }));
vi.mock("@/hooks/i18n/useT", () => ({ useT: () => (texto: string) => texto }));
vi.mock("@/components/feedback/ApiErrorToast", () => ({ showApiError: vi.fn() }));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: h.push }),
  redirect: (url: string) => { throw new Error("redirecionou " + url); },
}));

const abrir = (lead_id?: string) => NewProposalPage({ searchParams: Promise.resolve({ lead_id }) });

function simularBanco(registros: ReturnType<typeof negocio>[]) {
  const leituras: Array<{ fim?: string; direto?: string }> = [];
  const erros = new Set<number>();
  function from(tabela: string) {
    expect(tabela).toBe("crm_leads");
    const filtros = new Map<string, string>();
    const ordem: string[] = [];
    let contatoObrigatorio = false;
    let limite = 0;
    let fim: string | undefined;
    let exata = false;
    function ler() {
      const direto = filtros.get("id");
      leituras.push({ fim, direto });
      if (erros.has(leituras.length)) return { data: null, error: { message: "falha simulada" }, count: null };
      const validos = registros.filter((r) =>
        r.organization_id === filtros.get("organization_id") &&
        r.contacts.organization_id === filtros.get("contacts.organization_id") &&
        (!contatoObrigatorio || r.contact_id !== null) && (!direto || r.id === direto) &&
        (!fim || r.id < fim),
      );
      expect(contatoObrigatorio).toBe(true);
      if (!direto) expect(ordem).toEqual(["created_at", "id"]);
      return { data: validos.slice(0, limite || 1), error: null, count: exata ? validos.length : null };
    }
    const q = {
      select(campos: string, opcoes?: { count?: string }) {
        expect(campos).toContain("contacts!inner");
        exata = opcoes?.count === "exact";
        return q;
      },
      eq(k: string, v: string) { filtros.set(k, v); return q; },
      not(k: string, op: string, v: unknown) {
        contatoObrigatorio = k === "contact_id" && op === "is" && v === null;
        return q;
      },
      order(k: string, op: { ascending: boolean }) { if (!op.ascending) ordem.push(k); return q; },
      limit(n: number) { limite = n; return q; },
      or(expr: string) {
        const m = expr.match(/id\.lt\.([a-f0-9-]+)\)$/);
        fim = m?.[1];
        expect(expr).toBe(`created_at.lt.${criadoEm},and(created_at.eq.${criadoEm},id.lt.${fim})`);
        return q;
      },
      async maybeSingle() {
        const { data, error } = ler();
        return { data: data?.[0] ?? null, error };
      },
      then(resolve: (value: unknown) => unknown) { return Promise.resolve(ler()).then(resolve); },
    };
    return q;
  }
  h.banco.mockResolvedValue({ from });
  return { leituras, erros };
}

beforeEach(() => {
  vi.clearAllMocks();
  h.usuario.mockResolvedValue({ id: id(900), support: null });
  h.empresa.mockResolvedValue({ orgId: org, role: "agent" });
  h.post.mockResolvedValue({ data: { id: id(700) } });
});

async function prepararProposta() {
  simularBanco([negocio(1)]);
  render(await abrir(id(1)));
  fireEvent.change(screen.getByLabelText(/Título da proposta/), { target: { value: "Proposta sintética" } });
  fireEvent.change(screen.getByLabelText(/Condições de pagamento/), { target: { value: "Dois pagamentos" } });
  return screen.getByRole<HTMLButtonElement>("button", { name: "Criar e abrir editor" });
}

describe("Nova proposta no PC", () => {
  it("cria apenas um rascunho se houver duas submissões no mesmo ciclo", async () => {
    const botao = await prepararProposta();
    await act(async () => {
      fireEvent.submit(botao.form!);
      fireEvent.submit(botao.form!);
    });
    expect(h.post).toHaveBeenCalledTimes(1);
    expect(h.push).toHaveBeenCalledTimes(1);
    expect(h.push).toHaveBeenCalledWith("/app/proposals/" + id(700));
  });

  it.each(["503", "sem id", "id inválido", "rede"])(
    "conserva o formulário e aguarda conferência em %s",
    async (caso) => {
      const user = userEvent.setup();
      const botao = await prepararProposta();
      if (caso === "503") h.post.mockRejectedValueOnce(new ApiError(503, "service_unavailable", undefined, "local"));
      else if (caso === "rede") h.post.mockRejectedValueOnce(new Error("interrupção simulada"));
      else h.post.mockResolvedValueOnce({ data: caso === "sem id" ? {} : { id: "inválido" } });
      botao.focus();
      await user.keyboard("{Enter}");
      expect(h.post).toHaveBeenCalledTimes(1);
      expect(h.push).not.toHaveBeenCalled();
      expect(screen.getByRole("alert").textContent).toContain("Confira as propostas");
      expect(screen.getByDisplayValue("Proposta sintética")).toBeTruthy();
      expect(screen.getByDisplayValue("Dois pagamentos")).toBeTruthy();
      expect(botao.disabled).toBe(true);
      fireEvent.submit(botao.form!);
      expect(document.activeElement).toBe(screen.getByRole("alert"));
      await user.tab();
      expect(document.activeElement).toBe(screen.getByRole("link", { name: "Propostas" }));
      await user.tab();
      expect(document.activeElement).toBe(screen.getByRole("button", { name: "Conferi a lista" }));
      await user.keyboard("{Enter}");
      expect(botao.disabled).toBe(false);
      expect(document.activeElement).toBe(botao);
      expect(h.post).toHaveBeenCalledTimes(1);
      botao.focus();
      await user.keyboard("{Enter}");
      expect(h.post).toHaveBeenCalledTimes(2);
      expect(h.push).toHaveBeenCalledWith("/app/proposals/" + id(700));
    },
  );

  it("respeita o foco escolhido enquanto o servidor ainda não respondeu", async () => {
    const botao = await prepararProposta();
    let falhar: ((erro: Error) => void) | undefined;
    h.post.mockImplementationOnce(() => new Promise((_aceitar, recusar) => { falhar = recusar; }));
    botao.focus();
    fireEvent.click(botao);
    const outro = screen.getByRole("link", { name: "Voltar às propostas" });
    outro.focus();
    await act(async () => { falhar?.(new Error("interrupção simulada")); });
    expect(screen.getByRole("alert").textContent).toContain("Confira as propostas");
    expect(document.activeElement).toBe(outro);
  });

  it.each(["idempotency_in_progress", "idempotency_conflict"])("mantém bloqueio de %s após conferir e só inicia outra ação expressa", async (code) => {
    const botao = await prepararProposta();
    h.post.mockRejectedValueOnce(new ApiError(409, code, undefined, "local"));
    await act(async () => { fireEvent.click(botao); });
    const primeira = h.post.mock.calls[0]?.[2]?.idempotencyKey;
    expect(primeira).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i);
    expect(botao.disabled).toBe(true);
    fireEvent.submit(botao.form!);
    expect(h.post).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByText("Conferi a lista"));
    const conflito = code === "idempotency_conflict";
    expect(botao.disabled).toBe(conflito);
    if (conflito) fireEvent.click(screen.getByText("Iniciar nova operação"));
    await act(async () => { fireEvent.click(botao); });
    expect(h.post).toHaveBeenCalledTimes(2);
    const segunda = h.post.mock.calls[1]?.[2]?.idempotencyKey;
    expect(segunda).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i);
    if (conflito) expect(segunda).not.toBe(primeira);
    else expect(segunda).toBe(primeira);
    expect(h.push).toHaveBeenCalledTimes(1);
  });

  it("ao trocar de empresa, a reserva não libera nem bloqueia a outra organização", async () => {
    const botao = await prepararProposta();
    h.post.mockRejectedValueOnce(new ApiError(503, "indisponivel", undefined, "local"));
    await act(async () => { fireEvent.click(botao); });
    expect(botao.disabled).toBe(true);
    contexto.empresa++;
    fireEvent.change(screen.getByLabelText(/Título da proposta/), { target: { value: "Proposta B" } });
    expect(botao.disabled).toBe(false);
    contexto.empresa--;
    fireEvent.change(screen.getByLabelText(/Título da proposta/), { target: { value: "Proposta A" } });
    expect(botao.disabled).toBe(true);
    expect(h.post).toHaveBeenCalledTimes(1);
  });

  it.each([403, 422, 429])("a recusa %i na retomada não apaga uma dúvida anterior", async (status) => {
    const botao = await prepararProposta();
    h.post.mockRejectedValueOnce(new ApiError(503, "indisponivel", undefined, "local"));
    h.post.mockRejectedValueOnce(new ApiError(status, "recusada", undefined, "local"));
    for (const n of [1, 2]) {
      await act(async () => { fireEvent.click(botao); });
      expect(botao.disabled).toBe(true);
      fireEvent.submit(botao.form!);
      expect(h.post).toHaveBeenCalledTimes(n);
      expect(h.push).not.toHaveBeenCalled();
      fireEvent.click(screen.getByText("Conferi a lista"));
    }
    await act(async () => { fireEvent.click(botao); });
    expect(h.post).toHaveBeenCalledTimes(3);
    expect(h.push).toHaveBeenCalledTimes(1);
    const chaves = h.post.mock.calls.map((args) => args[2].idempotencyKey);
    expect(chaves[0]).toBeTruthy();
    expect(new Set(chaves).size).toBe(1);
  });

  it("libera correção após uma recusa definitiva", async () => {
    const botao = await prepararProposta();
    h.post.mockRejectedValueOnce(new ApiError(422, "validation_failed", undefined, "local"));
    await act(async () => { fireEvent.click(botao); });
    expect(h.push).not.toHaveBeenCalled();
    expect(screen.queryByText("Conferi a lista")).toBeNull();
    expect(botao.disabled).toBe(false);
    expect(screen.getByDisplayValue("Proposta sintética")).toBeTruthy();
  });
  it("fixa o negócio do funil fora dos 300 recentes sem alterar o cursor dos empates", async () => {
    const { leituras } = simularBanco(Array.from({ length: 302 }, (_, n) => negocio(302 - n)));
    const { props } = await abrir(id(1));
    expect(props.inicial.leads).toHaveLength(301);
    expect(props.inicial.leads[0]).toMatchObject({ id: id(1), contact: { name: "Pessoa 1" } });
    expect(leituras).toEqual([{}, { direto: id(1) }]);
    expect(props.inicial.proximo).toEqual({ criadoEm, id: id(3) });
    const lote = await props.carregarLoteAction(props.inicial.proximo);
    expect(lote.leads.map((lead: { id: string }) => lead.id)).toEqual([id(2), id(1)]);
    expect(lote.proximo).toBeNull();
  });

  it("dispensa nova consulta quando o negócio já está na primeira página", async () => {
    const { leituras } = simularBanco([negocio(4)]);
    const { props } = await abrir(id(4));
    expect(props.inicial.leads).toHaveLength(1);
    expect(props.inicial.proximo).toBeNull();
    expect(leituras).toHaveLength(1);
  });

  it.each([1, 2, 3])("impede negócio de outra empresa ou sem contato válido no vínculo %i", async (n) => {
    simularBanco([
      negocio(1, outra),
      { ...negocio(2), contact_id: null },
      { ...negocio(3), contacts: negocio(3, outra).contacts },
      negocio(4),
    ]);
    const pagina = await abrir(id(n));
    expect(pagina.props.inicial.leads).toHaveLength(1);
    render(pagina);
    expect(screen.getByRole("alert").textContent).toContain("Negócio não encontrado");
    expect(screen.getByRole("combobox").textContent).toContain("Selecione");
  });

  it("não consulta diretamente um identificador inválido", async () => {
    const { leituras } = simularBanco([negocio(1)]);
    await abrir("inválido");
    expect(leituras).toHaveLength(1);
  });

  it("distingue lista vazia de falha na leitura", async () => {
    simularBanco([]);
    render(await abrir());
    expect(screen.getByRole("alert").textContent).toContain("Nenhum negócio elegível");
    expect(screen.queryByText("Tentar novamente")).toBeNull();
  });

  it.each([1, 2])("falha na leitura %i permite repetir sem perder as condições", async (n) => {
    const { erros } = simularBanco([negocio(2)]);
    erros.add(n);
    render(await abrir(id(1)));
    expect(screen.getByRole("alert").textContent).toContain("Não consegui carregar");
    const campo = screen.getByLabelText(/Condições de pagamento/);
    fireEvent.change(campo, { target: { value: "Em duas etapas" } });
    fireEvent.click(screen.getByText("Tentar novamente"));
    await screen.findByText("Negócio não encontrado.");
    expect(screen.getByDisplayValue("Em duas etapas")).toBe(campo);
    expect(h.post).not.toHaveBeenCalled();
  });

  it("bloqueia acesso de leitor e suporte sem escrita antes da primeira consulta", async () => {
    h.empresa.mockResolvedValueOnce({ orgId: org, role: "viewer" });
    await expect(abrir()).rejects.toThrow("redirecionou /app/proposals");
    h.usuario.mockResolvedValueOnce({ id: id(900), support: { status: "active", access_mode: "read" } });
    await expect(abrir()).rejects.toThrow("redirecionou /app/proposals");
    expect(h.banco).not.toHaveBeenCalled();
  });

  it("revalida sessão, empresa, permissão e cursor antes de cada continuação", async () => {
    simularBanco([negocio(1)]);
    const { props } = await abrir();
    const cursor = { criadoEm, id: id(5) };
    h.empresa.mockResolvedValueOnce({ orgId: outra, role: "manager" });
    expect(await props.carregarLoteAction(cursor)).toBeNull();
    h.usuario.mockResolvedValueOnce({ id: id(901), support: null });
    expect(await props.carregarLoteAction(null)).toBeNull();
    h.empresa.mockResolvedValueOnce({ orgId: org, role: "viewer" });
    expect(await props.carregarLoteAction(cursor)).toBeNull();
    expect(await props.carregarLoteAction({ ...cursor, criadoEm: "invalido" })).toBeNull();
    expect(h.banco).toHaveBeenCalledTimes(1);
  });

  it("recarrega o lote mais antigo preservando o negócio, o contato e o rascunho", async () => {
    const { erros } = simularBanco(Array.from({ length: 302 }, (_, n) => negocio(302 - n)));
    erros.add(3);
    render(await abrir(id(1)));
    expect(screen.getByRole("combobox").textContent).toContain("Pessoa 1");
    fireEvent.change(screen.getByLabelText(/Título da proposta/), { target: { value: "Lote teste" } });
    fireEvent.change(screen.getByLabelText(/Condições de pagamento/), { target: { value: "À vista" } });
    fireEvent.click(screen.getByText("Carregar mais"));
    fireEvent.click(await screen.findByText("Tentar novamente"));
    await waitFor(() => expect(screen.queryByText("Tentar novamente")).toBeNull());
    expect(screen.queryByText("Carregar mais")).toBeNull();
    expect(screen.getByRole("combobox").textContent).toContain("Pessoa 1");
    fireEvent.click(screen.getByText("Criar e abrir editor"));
    await waitFor(() => expect(h.push).toHaveBeenCalledWith("/app/proposals/" + id(700)));
    expect(h.post).toHaveBeenCalledWith("/api/v1/proposals", expect.objectContaining({
      lead_id: id(1), titulo: "Lote teste", condicoes: "À vista",
    }), expect.objectContaining({ retryOn503: false, idempotencyKey: expect.stringMatching(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i) }));
  }, 30000);
});
