import type { SupabaseClient } from "@supabase/supabase-js";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  lerLoginCodexRenovandoSeProxima: vi.fn(),
  configurado: vi.fn(async () => true),
  resolveDestino: vi.fn(async () => ({ to: "+5511999998888" })),
  envia: vi.fn(async (..._args: unknown[]) => ({ externalId: "wa-alert-1" })),
  decide: vi.fn(async () => ({ liberado: true as const })),
  registraEnvio: vi.fn(async () => undefined),
}));

vi.mock("@/lib/ai/credenciais/login-codex", () => ({
  lerLoginCodexRenovandoSeProxima: mocks.lerLoginCodexRenovandoSeProxima,
}));
vi.mock("@/lib/escalacao/aviso-ao-suporte.handler", () => ({
  criarTransporteDoAviso: async () => ({
    configurado: mocks.configurado,
    resolveDestino: mocks.resolveDestino,
    envia: mocks.envia,
  }),
}));
vi.mock("@/lib/agent-engine/pacing/ledger-supabase", () => ({
  criarPacingDoCanal: async () => ({
    decide: mocks.decide,
    registraEnvio: mocks.registraEnvio,
  }),
}));
vi.mock("@/lib/channels/capabilities", () => ({
  capabilitiesOf: () => ({ freeformOutsideWindow: true }),
}));
vi.mock("@/lib/logger", () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}));

import { PROVEDOR_POR_ASSINATURA } from "@/lib/ai/pontos/provedores";
import { verificarSaudeProativaCredenciaisDaOrg, type CredencialAtivaRow } from "./saude-proativa";

const ORG_ID = "11111111-1111-4111-8111-111111111111";
const CRED_ID = "22222222-2222-4222-8222-222222222222";
const SESSION_ID = "33333333-3333-4333-8333-333333333333";

function createStatefulAdmin() {
  const inboxItems: Array<Record<string, unknown>> = [];

  const admin = {
    from(table: string) {
      if (table === "ai_provider_credentials") {
        const b: Record<string, unknown> = {};
        b.select = () => b;
        b.eq = () => b;
        b.maybeSingle = async () => ({ data: { validation_error: null }, error: null });
        return b;
      }

      if (table === "agent_inbox_items") {
        return {
          select: () => {
            const filters: Record<string, unknown> = {};
            const b: Record<string, unknown> = {};
            b.eq = (col: string, val: unknown) => {
              filters[col] = val;
              return b;
            };
            b.limit = () => b;
            b.maybeSingle = async () => {
              const found = inboxItems.find((item) =>
                Object.entries(filters).every(([k, v]) => item[k] === v),
              );
              return { data: found ? { id: found.id } : null, error: null };
            };
            return b;
          },
          insert: async (payload: Record<string, unknown>) => {
            inboxItems.push({ id: `inbox-${inboxItems.length + 1}`, ...payload });
            return { error: null };
          },
        };
      }

      if (table === "channel_sessions") {
        const b: Record<string, unknown> = {};
        b.select = () => b;
        b.eq = () => b;
        b.is = () => b;
        b.then = (resolve: (v: unknown) => unknown) =>
          Promise.resolve({
            data: [
              {
                id: SESSION_ID,
                provider: "canal_teste",
                phone_number: "+5511911112222",
                status: "WORKING",
                metadata: {},
              },
            ],
            error: null,
          }).then(resolve);
        return b;
      }

      if (table === "user_organizations") {
        const b: Record<string, unknown> = {};
        b.select = () => b;
        b.eq = () => b;
        b.is = () => b;
        b.in = () => b;
        b.not = () => b;
        b.then = (resolve: (v: unknown) => unknown) =>
          Promise.resolve({
            data: [{ user_id: "admin-1", role: "admin", whatsapp_e164: "+5511999998888" }],
            error: null,
          }).then(resolve);
        return b;
      }

      if (table === "config_aviso_de_caso") {
        const b: Record<string, unknown> = {};
        b.select = () => b;
        b.eq = () => b;
        b.maybeSingle = async () => ({ data: null, error: null });
        return b;
      }

      throw new Error(`Unexpected table: ${table}`);
    },
  } as unknown as SupabaseClient;

  return { admin, inboxItems };
}

const credAssinatura: CredencialAtivaRow = {
  id: CRED_ID,
  organization_id: ORG_ID,
  provider: PROVEDOR_POR_ASSINATURA,
  label: "Assinatura do ChatGPT",
  is_active: true,
  validated_at: "2026-11-01T00:00:00Z",
  validation_error: null,
  updated_at: "2026-11-01T00:00:00Z",
};

describe("verificarSaudeProativaCredenciaisDaOrg — anti-spam com título estável (P1 #14)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.decide.mockResolvedValue({ liberado: true });
  });

  it("emite apenas 1 aviso na Central e 1 WhatsApp durante toda a janela de 48h (sem horas dinâmicas no title)", async () => {
    const { admin, inboxItems } = createStatefulAdmin();
    const expiraEm = Date.UTC(2026, 10, 26, 12, 0, 0);
    mocks.lerLoginCodexRenovandoSeProxima.mockResolvedValue({
      access_token: "at-1",
      refresh_token: "rt-1",
      expires_at: expiraEm,
    });

    // Ticks a 47h, 46h, 12h e 1h antes do vencimento
    const r47 = await verificarSaudeProativaCredenciaisDaOrg(admin, ORG_ID, [credAssinatura], expiraEm - 47 * 3_600_000);
    const r46 = await verificarSaudeProativaCredenciaisDaOrg(admin, ORG_ID, [credAssinatura], expiraEm - 46 * 3_600_000);
    const r12 = await verificarSaudeProativaCredenciaisDaOrg(admin, ORG_ID, [credAssinatura], expiraEm - 12 * 3_600_000);
    const r01 = await verificarSaudeProativaCredenciaisDaOrg(admin, ORG_ID, [credAssinatura], expiraEm - 1 * 3_600_000);

    expect(r47.alertasEmitidos).toBe(1);
    expect(r46.alertasEmitidos).toBe(0);
    expect(r12.alertasEmitidos).toBe(0);
    expect(r01.alertasEmitidos).toBe(0);

    expect(inboxItems).toHaveLength(1);
    expect(String(inboxItems[0]!.title)).not.toMatch(/\d+\s*h\b/i);
    expect(String(inboxItems[0]!.body)).toContain("47h");
    expect(mocks.envia).toHaveBeenCalledTimes(1);
    expect(String(mocks.envia.mock.calls[0]?.[3] ?? "")).toContain("47h");
  });

  it("quando vence de fato, escala uma única vez para alerta crítico de expiração", async () => {
    const { admin, inboxItems } = createStatefulAdmin();
    const expiraEm = Date.UTC(2026, 10, 26, 12, 0, 0);
    mocks.lerLoginCodexRenovandoSeProxima.mockResolvedValue({
      access_token: "at-1",
      refresh_token: "rt-1",
      expires_at: expiraEm,
    });

    await verificarSaudeProativaCredenciaisDaOrg(admin, ORG_ID, [credAssinatura], expiraEm - 12 * 3_600_000);
    const vencido1 = await verificarSaudeProativaCredenciaisDaOrg(admin, ORG_ID, [credAssinatura], expiraEm + 60_000);
    const vencido2 = await verificarSaudeProativaCredenciaisDaOrg(admin, ORG_ID, [credAssinatura], expiraEm + 3_600_000);

    expect(vencido1.alertasEmitidos).toBe(1);
    expect(vencido2.alertasEmitidos).toBe(0);
    expect(inboxItems).toHaveLength(2);
    expect(inboxItems[1]!.severity).toBe("critical");
    expect(String(inboxItems[1]!.title)).toContain("expirada");
    expect(mocks.envia).toHaveBeenCalledTimes(2);
  });
});
