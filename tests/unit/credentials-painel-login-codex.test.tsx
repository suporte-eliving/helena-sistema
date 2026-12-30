/**
 * O PAINEL DE LOGIN DO CODEX MUDA DE LUGAR — e a conta vira DA EMPRESA.
 *
 * A decisão do mantenedor (PR #1672) em três linhas testáveis: o interruptor
 * continua em `/admin/sistema` (instalação), o painel de conexão vai para
 * Credenciais (empresa), e lá ele só aparece com o módulo `login_codex`
 * ligado. O texto que diz "cada empresa conecta a própria conta" também é
 * frases de tela que ninguém reescreve num refactor de layout sem este teste
 * ficar vermelho.
 *
 * Sabotagem que confirma que a guarda vigia: tirar `moduloLigado` da página de
 * Credenciais deixa o caso do módulo vermelho; devolver o painel para
 * `/admin/sistema` deixa o caso da saída vermelho.
 */
import { readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

import { PainelDeLoginCodex } from "@/app/app/ai/credentials/_components/PainelDeLoginCodex";

const organizationId = "22222222-2222-4222-8222-222222222222";
const conectar = vi.hoisted(() => vi.fn(async (_entrada: unknown) => ({ ok: true } as const)));
const selecionar = vi.hoisted(() => vi.fn(async (_subject: string, _organizationId: string) => ({ ok: true })));
const desconectar = vi.hoisted(() => vi.fn(async (_organizationId: string) => ({ ok: true } as const)));

vi.mock("@/app/actions/settings/conectarLoginCodex", () => ({
  conectarLoginCodex: conectar,
  desconectarLoginCodexAgora: desconectar,
  usarContaChatGpt: selecionar,
}));

describe("o painel de conexão da empresa", () => {
  it("mantém o verifier do link aberto após uma nova renderização do servidor", async () => {
    conectar.mockClear();
    const props = { organizationId, conectado: true, validada: true, siwcAutorizado: true };
    const { rerender } = render(<PainelDeLoginCodex {...props} url="https://auth.openai.com/primeiro" codeVerifier={"a".repeat(60)} />);
    rerender(<PainelDeLoginCodex {...props} url="https://auth.openai.com/segundo" codeVerifier={"b".repeat(60)} />);
    expect((screen.getByLabelText("Link de acesso") as HTMLInputElement).value).toContain("primeiro");
    await userEvent.type(screen.getByLabelText("Endereço em que o navegador parou"), "retorno");
    await userEvent.click(screen.getByRole("button", { name: "Adicionar conta" }));
    await vi.waitFor(() => expect(conectar).toHaveBeenCalledWith({ codigo: "retorno", codeVerifier: "a".repeat(60), adicionarConta: true }));
    cleanup();
  });
  it("troca a conta principal por decisão manual sem reconectar ou remover a outra", async () => {
    conectar.mockClear();
    selecionar.mockClear();
    desconectar.mockClear();
    render(<PainelDeLoginCodex
      organizationId={organizationId}
      url="u" codeVerifier={"v".repeat(60)} conectado validada siwcAutorizado
      contas={[
        { subject: "id-a", nome: "Conta A", principal: true },
        { subject: "id-b", nome: "Conta B", principal: false },
      ]}
    />);
    expect(screen.getAllByRole("button", { name: "Usar como principal" })).toHaveLength(1);
    expect(selecionar).not.toHaveBeenCalled();
    await userEvent.click(screen.getByRole("button", { name: "Usar como principal" }));
    await vi.waitFor(() => expect(selecionar).toHaveBeenCalledWith("id-b", organizationId));
    expect(conectar).not.toHaveBeenCalled();
    expect(desconectar).not.toHaveBeenCalled();
    cleanup();
  });

  it("mostra o aviso SIWC, o campo de colagem e o estado da conta", () => {
    render(
      <PainelDeLoginCodex organizationId={organizationId} url="https://auth.openai.com/api/accounts/authorize?x=1" codeVerifier={"v".repeat(60)} conectado={false} validada={false} siwcAutorizado={false} />,
    );
    expect(screen.getByTestId("painel-login-codex")).toBeTruthy();
    expect(screen.getByTestId("aviso-login-codex").textContent).toContain(
      "termos e limites de uso da assinatura",
    );
    expect(screen.getByLabelText("Endereço em que o navegador parou")).toBeTruthy();
    expect(screen.getByTestId("estado-login-codex").textContent).toContain(
      "Nenhuma conta conectada nesta empresa ainda.",
    );
    cleanup();
  });

  it("diz que a conta conectada é DA EMPRESA e oferece desconectar", () => {
    render(
      <PainelDeLoginCodex organizationId={organizationId} url="u" codeVerifier={"v".repeat(60)} conectado={true} validada={true} siwcAutorizado={true} />,
    );
    expect(screen.getByTestId("estado-login-codex").textContent).toContain(
      "Conta conectada nesta empresa",
    );
    expect(screen.getByRole("button", { name: "Desconectar todas as contas desta empresa" })).toBeTruthy();
    cleanup();
  });

  it("identifica um login legado que precisa ser reconectado com SIWC", () => {
    render(
      <PainelDeLoginCodex organizationId={organizationId} url="u" codeVerifier={"v".repeat(60)} conectado={true} validada={true} siwcAutorizado={false} />,
    );
    expect(screen.getByTestId("estado-login-codex").textContent).toContain(
      "ainda não autorizou o uso do plano ChatGPT",
    );
    cleanup();
  });

  it("conecta com o código colado e desconecta pela mesma ação da empresa", async () => {
    conectar.mockClear();
    desconectar.mockClear();
    render(
      <PainelDeLoginCodex organizationId={organizationId} url="u" codeVerifier={"v".repeat(60)} conectado={true} validada={true} siwcAutorizado={true} />,
    );
    await userEvent.type(screen.getByLabelText("Endereço em que o navegador parou"), "abc");
    await userEvent.click(screen.getByRole("button", { name: "Adicionar conta" }));
    await vi.waitFor(() => expect(conectar).toHaveBeenCalled());
    const chamada = conectar.mock.calls[0]![0] as { codeVerifier: string };
    expect(chamada.codeVerifier).toHaveLength(60);

    await userEvent.click(screen.getByRole("button", { name: "Desconectar todas as contas desta empresa" }));
    await vi.waitFor(() => expect(desconectar).toHaveBeenCalledWith(organizationId));
    cleanup();
  });
});

describe("onde o painel e o interruptor moram (#1672, itens 1 e 6)", () => {
  const admin = readFileSync("app/admin/(protected)/sistema/page.tsx", "utf8");
  const creds = readFileSync("app/app/ai/credentials/page.tsx", "utf8");
  const form = readFileSync("app/admin/(protected)/sistema/_form.tsx", "utf8");

  it("o interruptor do módulo continua em /admin/sistema", () => {
    expect(form).toContain('modulo: "login_codex"');
    expect(form).toContain("cada empresa vê em Credenciais o painel");
  });

  it("o painel SAIU de /admin/sistema", () => {
    expect(admin).not.toContain("PainelDeLoginCodex");
    expect(admin).not.toContain("criarSessaoPkce");
  });

  it("o painel ENTROU em Credenciais, atrás do módulo da instalação", () => {
    expect(creds).toContain("PainelDeLoginCodex");
    expect(creds).toContain('moduloLigado(createAdminClient(), "login_codex")');
    // A linha do login não é chave: some da lista de chaves e vai ao painel.
    expect(creds).toContain("PROVEDOR_POR_ASSINATURA");
  });
});
