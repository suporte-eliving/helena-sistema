import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const consulta = vi.hoisted(() => ({ getUser: vi.fn(), listFactors: vi.fn() }));
vi.mock("next/navigation", () => ({
  redirect: (destino: string) => { throw new Error("REDIRECT " + destino); },
}));
vi.mock("next/headers", () => ({ headers: () => new Headers(), cookies: vi.fn() }));
vi.mock("@/lib/supabase/server", () => ({
  createClient: async () => ({ auth: { getUser: consulta.getUser, mfa: { listFactors: consulta.listFactors } } }),
}));
vi.mock("@/lib/i18n/idiomaAnonimo", () => ({ idiomaDoVisitante: async () => "pt-BR" }));
vi.mock("@/lib/i18n/dicionario", () => ({ traduzir: (texto: string) => texto }));
vi.mock("@/lib/i18n/titulo-da-tela-publica", () => ({ tituloDaTelaPublica: vi.fn() }));
vi.mock("@/lib/http/ip-do-cliente", () => ({ ipDoCliente: () => null }));
vi.mock("@/lib/audit", () => ({ audit: vi.fn() }));
vi.mock("@/lib/logger", () => ({ logger: {} }));
vi.mock("@/lib/supabase/cookie-secure", () => ({ cookieSecure: vi.fn() }));
vi.mock("@/lib/auth/dispositivo-confiavel", () => ({}));
vi.mock("@/lib/auth/rate-limit", () => ({}));
vi.mock("@/components/auth/MfaForm", () => ({
  MfaForm: ({ next }: { next?: string }) => <div data-destino={next} />,
}));

const destino = "/app/proposals?status=draft&pagina=3";
const entrada = "/login?" + new URLSearchParams({ next: destino });
async function carregar(next?: string) {
  const { default: pagina } = await import("@/app/(public)/login/mfa/page");
  return pagina({ searchParams: Promise.resolve({ next }) });
}
async function enviar(next?: string) {
  const { verifyMfa } = await import("@/app/actions/auth/verifyMfa");
  return verifyMfa("123456", next);
}

beforeEach(() => {
  consulta.getUser.mockReset().mockResolvedValue({ data: { user: { id: "teste" } } });
  consulta.listFactors.mockReset().mockResolvedValue({ data: { totp: [] }, error: null });
});

describe.each([
  { etapa: "carregamento", executar: carregar },
  { etapa: "envio", executar: enviar },
])("retorno do MFA no $etapa", ({ executar }) => {
  it("retoma a página solicitada após a expiração da sessão", async () => {
    consulta.getUser.mockResolvedValueOnce({ data: { user: null } });
    await expect(executar(destino)).rejects.toThrow(new Error("REDIRECT " + entrada));
    expect(consulta.listFactors).not.toHaveBeenCalled();
  });

  it("encaminha ao destino se já não houver fator configurado", async () => {
    await expect(executar(destino)).rejects.toThrow(new Error("REDIRECT " + destino));
  });

  it("não confunde consulta indisponível com ausência de fator", async () => {
    consulta.listFactors.mockResolvedValueOnce({ data: null, error: { message: "indisponível" } });
    await expect(executar(destino)).rejects.toThrow(new Error("REDIRECT " + entrada));
  });

  it.each([undefined, "https://exemplo.invalid", "/login/mfa?next=/app"])(
    "aplica o destino padrão sem um retorno válido (%s)",
    async (next) => {
      await expect(executar(next)).rejects.toThrow(new Error("REDIRECT /app"));
    },
  );
});

it("mantém a tela de desafio quando o segundo fator está ativo", async () => {
  consulta.listFactors.mockResolvedValue({ data: { totp: [{ status: "verified" }] }, error: null });
  expect(renderToStaticMarkup(await carregar(destino))).toContain('data-destino="/app/proposals?status=draft&amp;pagina=3"');
});
