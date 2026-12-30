// @vitest-environment node
import { NextRequest } from "next/server";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  auth: vi.fn(),
  admin: vi.fn(),
  ping: vi.fn(),
  push: vi.fn(),
}));
vi.mock("@/lib/auth/require-role", () => ({ requireRole: mocks.auth }));
vi.mock("@/lib/impersonate/support", () => ({ requireSupportWrite: async () => null }));
vi.mock("@/lib/audit", () => ({ audit: vi.fn() }));
vi.mock("@/lib/env", () => ({ env: { NEXT_PUBLIC_APP_URL: "https://crm.example.invalid/" } }));
vi.mock("@/lib/logger", () => ({ logger: { error: vi.fn(), warn: vi.fn() } }));
vi.mock("@/lib/newlauncher/crypto", () => ({ encryptNewLauncherSecret: vi.fn() }));
vi.mock("@/lib/newlauncher/sync-outbound", () => ({
  validateNewLauncherOutboundUrl: vi.fn(),
  testNewLauncherConnection: mocks.ping,
  pushAllPipelineLeadsToNewLauncher: mocks.push,
}));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: mocks.admin }));

import { pilot } from "@/lib/newlauncher/commercial/contract";
import {
  parseStoredNewLauncherConfig,
  toPublicNewLauncherConfig,
} from "@/lib/newlauncher/config";
import { GET, PUT } from "./route";
import { POST as sync } from "./sync/route";
import { POST as ping } from "./test/route";

const organization = "10000000-0000-4000-8000-000000000001";
const other = "10000000-0000-4000-8000-000000000002";
const token = "ab".repeat(24);
const settings = {
  newlauncher_sync: {
    enabled: true,
    base_url: "https://tv.example.invalid",
    webhook_path_token: token,
    shared_secret_enc: "cifra-sintetica",
    shared_secret_last4: "x789",
    last_sync_error: "falha interna " + token,
  },
};
const conf = JSON.stringify({
  organization,
  pipeline: "20000000-0000-4000-8000-000000000001",
  contact: "30000000-0000-4000-8000-000000000001",
  slug: "new-launcher",
  reseller: "revenda-sintetica",
  token: "nl2_" + "a".repeat(64),
  secret: "s".repeat(32),
  inbound: true,
  outbound: true,
  origin: "http://127.0.0.1:8123",
});

function acesso(role: string, support = false, orgId = organization) {
  mocks.auth.mockResolvedValue({
    ok: true,
    org: { orgId, role, name: "New Launcher" },
    user: {
      id: "operador",
      is_platform_admin: support || role === "viewer",
      support: support ? { access_mode: "full" } : null,
    },
  });
}

function request(method: string) {
  return new NextRequest("http://127.0.0.1/api/v1/integrations/newlauncher", {
    method,
    body: "{}",
  });
}

beforeEach(() => {
  vi.resetAllMocks();
  vi.stubEnv("NODE_ENV", "test");
  vi.stubEnv("SUPABASE_DB_URL", "postgresql://127.0.0.1:5111/piloto");
  vi.stubEnv("NEWLAUNCHER_SALES_PILOT", undefined);
  const query = {
    select() {
      return this;
    },
    eq() {
      return this;
    },
    maybeSingle: async () => ({ data: { settings }, error: null }),
    order: async () => ({ data: [], error: null }),
  };
  mocks.admin.mockReturnValue({ from: () => query });
  acesso("admin");
});

afterEach(() => {
  vi.unstubAllEnvs();
});

it("oculta credenciais por padrão no serializador compartilhado com a página", () => {
  const data = toPublicNewLauncherConfig(parseStoredNewLauncherConfig(settings));
  expect(data.webhook_path_token).toBeNull();
  expect(JSON.stringify(data)).not.toContain(token);
});

it.each([
  ["viewer", false],
  ["agent", false],
  ["manager", false],
  ["admin", true],
] as const)("oculta o retorno da TV para %s com suporte=%s", async (role, support) => {
  acesso(role, support);
  const res = await GET();
  expect(res.status).toBe(200);
  expect(res.headers.get("cache-control")).toBe("private, no-store");
  const { data } = await res.json();
  expect(data.webhook_url).toBeNull();
  expect(data.config).toMatchObject({
    webhook_path_token: null,
    shared_secret_last4: null,
    base_url: null,
    last_sync_error: null,
    has_shared_secret: true,
  });
  expect(JSON.stringify(data)).not.toContain(token);
  expect(data.config).not.toHaveProperty("shared_secret_enc");
});

it("reserva a URL ao administrador da empresa sem devolver a cifra", async () => {
  const res = await GET();
  expect(res.headers.get("cache-control")).toBe("private, no-store");
  const { data } = await res.json();
  expect(data.webhook_url).toBe("https://crm.example.invalid/api/v1/webhooks/newlauncher/" + token);
  expect(data.config.webhook_path_token).toBe(token);
  expect(data.config).not.toHaveProperty("shared_secret_enc");
});

it.each(["suporte", "piloto"])("impede gravação, lote e ping v1 em %s", async (modo) => {
  if (modo === "suporte") acesso("admin", true);
  else {
    vi.stubEnv("NEWLAUNCHER_SALES_PILOT", conf);
    expect(pilot(conf)?.slug).toBe("new-launcher");
  }
  expect((await PUT(request("PUT"))).status).toBe(403);
  expect((await sync(request("POST"))).status).toBe(403);
  expect((await ping()).status).toBe(403);
  expect(mocks.admin).not.toHaveBeenCalled();
  expect(mocks.push).not.toHaveBeenCalled();
  expect(mocks.ping).not.toHaveBeenCalled();
});

it("separa o piloto local da outra empresa e nunca o habilita em produção", async () => {
  vi.stubEnv("NEWLAUNCHER_SALES_PILOT", conf);
  const { data } = await (await GET()).json();
  expect(data.webhook_url).toBeNull();
  expect(data.config).toMatchObject({
    enabled: false,
    sync_outbound: false,
    sync_inbound: false,
    has_shared_secret: false,
    base_url: null,
  });
  acesso("admin", false, other);
  expect((await (await GET()).json()).data.config.enabled).toBe(true);
  vi.stubEnv("NODE_ENV", "production");
  expect(pilot(conf)).toBeNull();
  acesso("admin");
  expect((await (await GET()).json()).data.config.enabled).toBe(true);
});
