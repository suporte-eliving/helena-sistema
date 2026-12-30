import { describe, expect, it } from "vitest";
import { adicionarContaDaAssinatura, chaveDaConta, resumoDasContas, selecionarContaDaAssinatura } from "@/lib/ai/credenciais/contas-da-assinatura";
import type { TokensDoCodex } from "@/lib/ai/pontos/pkce-da-assinatura";

const conta = (subject: string, client_id = subject): TokensDoCodex => ({ subject, client_id, access_token: `secret-${subject}`, refresh_token: `refresh-${subject}`, expires_at: null });
describe("contas da assinatura no cofre da empresa", () => {
  it("adiciona sem perder a anterior e permite voltar", () => {
    const a = conta("a"); const b = conta("b");
    const salvo = adicionarContaDaAssinatura(a, b);
    expect(salvo.subject).toBe("b");
    expect(salvo.contasSalvas).toEqual([a]);
    expect(selecionarContaDaAssinatura(salvo, chaveDaConta(a))).toEqual({ ...a, contasSalvas: [b] });
  });
  it("reconectar a mesma inscrição atualiza tokens sem duplicar", () => {
    const a = conta("a");
    const salvo = adicionarContaDaAssinatura(adicionarContaDaAssinatura(a, conta("b")), { ...a, access_token: "novo" });
    expect(salvo.access_token).toBe("novo");
    expect(salvo.contasSalvas).toHaveLength(1);
    expect(salvo.contasSalvas?.[0]?.subject).toBe("b");
  });
  it("preserva inscrições de workspaces diferentes para a mesma identidade", () => {
    const salvo = adicionarContaDaAssinatura(conta("a", "workspace-1"), conta("a", "workspace-2"));
    expect(salvo.contasSalvas).toHaveLength(1);
  });
  it("não seleciona identidade que não pertence ao cofre", () => {
    expect(selecionarContaDaAssinatura(conta("a"), chaveDaConta(conta("outro")))).toBeNull();
  });
  it("a projeção para tela não contém nenhum token", () => {
    const resumo = resumoDasContas(adicionarContaDaAssinatura(conta("a"), conta("b")));
    expect(resumo.map((c) => c.principal)).toEqual([true, false]);
    expect(JSON.stringify(resumo)).not.toMatch(/secret|refresh|access_token/);
  });
});
