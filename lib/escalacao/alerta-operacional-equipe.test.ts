import type { SupabaseClient } from "@supabase/supabase-js";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  configurado: vi.fn(async () => true),
  resolveDestino: vi.fn(async () => ({ to: "+5511999998888" })),
  envia: vi.fn(async () => ({ externalId: "wa-alert-1" })),
  decide: vi.fn(async () => ({ liberado: true as const })),
  registraEnvio: vi.fn(async () => undefined),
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

import { dispararAlertaOperacionalParaEquipe } from "./alerta-operacional-equipe";

const ORG_ID = "11111111-1111-4111-8111-111111111111";
const SESSION_ID = "22222222-2222-4222-8222-222222222222";
const ADMIN_PHONE = "+5511999998888";

function createFakeAdmin(opts: {
  existingInboxItem?: { id: string } | null;
  insertError?: { code?: string; message: string } | null;
}) {
  const insertedInbox: Array<Record<string, unknown>> = [];

  const admin = {
    from(table: string) {
      if (table === "agent_inbox_items") {
        return {
          select: () => {
            const b: Record<string, unknown> = {};
            b.eq = () => b;
            b.limit = () => b;
            b.maybeSingle = async () => ({
              data: opts.existingInboxItem ?? null,
              error: null,
            });
            return b;
          },
          insert: async (payload: Record<string, unknown>) => {
            insertedInbox.push(payload);
            return { error: opts.insertError ?? null };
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
            data: [{ user_id: "admin-1", role: "admin", whatsapp_e164: ADMIN_PHONE }],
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

  return { admin, insertedInbox };
}

describe("lib/escalacao/alerta-operacional-equipe — deduplicação anti-spam no WhatsApp", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.decide.mockResolvedValue({ liberado: true });
  });

  it("cria aviso na Central e envia WhatsApp quando o alerta é NOVO", async () => {
    const { admin, insertedInbox } = createFakeAdmin({ existingInboxItem: null });

    const res = await dispararAlertaOperacionalParaEquipe(admin, {
      organizationId: ORG_ID,
      title: "Chave de IA com falha",
      body: "Credencial recusada.",
      whatsappText: "⚠️ Chave de IA com falha.",
    });

    expect(res).toEqual({ inboxCreated: true, whatsappSentCount: 1 });
    expect(insertedInbox).toHaveLength(1);
    expect(mocks.envia).toHaveBeenCalledTimes(1);
    expect(mocks.registraEnvio).toHaveBeenCalledTimes(1);
  });

  it("NÃO reenvia WhatsApp nos ticks seguintes quando o alerta já está aberto na Central", async () => {
    const { admin, insertedInbox } = createFakeAdmin({
      existingInboxItem: { id: "inbox-existing-1" },
    });

    const res = await dispararAlertaOperacionalParaEquipe(admin, {
      organizationId: ORG_ID,
      title: "Chave de IA com falha",
      body: "Credencial recusada.",
      whatsappText: "⚠️ Chave de IA com falha.",
    });

    expect(res).toEqual({ inboxCreated: false, whatsappSentCount: 0 });
    expect(insertedInbox).toHaveLength(0);
    expect(mocks.envia).not.toHaveBeenCalled();
    expect(mocks.registraEnvio).not.toHaveBeenCalled();
  });

  it("NÃO envia WhatsApp quando insert concorrente retorna 23505 (duplicidade)", async () => {
    const { admin } = createFakeAdmin({
      existingInboxItem: null,
      insertError: { code: "23505", message: "duplicate key" },
    });

    const res = await dispararAlertaOperacionalParaEquipe(admin, {
      organizationId: ORG_ID,
      title: "Chave de IA com falha",
      body: "Credencial recusada.",
      whatsappText: "⚠️ Chave de IA com falha.",
    });

    expect(res).toEqual({ inboxCreated: false, whatsappSentCount: 0 });
    expect(mocks.envia).not.toHaveBeenCalled();
  });

  it("envia WhatsApp mesmo com aviso já aberto quando forceWhatsapp: true é explicitamente passado", async () => {
    const { admin } = createFakeAdmin({
      existingInboxItem: { id: "inbox-existing-1" },
    });

    const res = await dispararAlertaOperacionalParaEquipe(admin, {
      organizationId: ORG_ID,
      title: "Chave de IA com falha",
      body: "Credencial recusada.",
      whatsappText: "⚠️ Reaviso forçado.",
      forceWhatsapp: true,
    });

    expect(res).toEqual({ inboxCreated: false, whatsappSentCount: 1 });
    expect(mocks.envia).toHaveBeenCalledTimes(1);
  });
});
