import { act, cleanup, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { MarketingOrgSummary } from "@/app/app/marketing/_lib/types";
import type { MarketingOperationalHealth } from "@/lib/channels/marketing/contracts";

import { MarketingAreaHeader } from "./MarketingAreaHeader";

const m = vi.hoisted(() => ({ ler: vi.fn(), params: "" }));
vi.mock("@/app/app/marketing/actions", () => ({ pollMarketingOperationalHealthAction: m.ler }));
vi.mock("@/hooks/i18n/useT", () => ({ useT: () => (texto: string) => texto }));
vi.mock("next/navigation", () => ({
  usePathname: () => "/app/marketing/postagens",
  useSearchParams: () => new URLSearchParams(m.params),
  useRouter: () => ({ push: vi.fn() }),
}));

const a: MarketingOrgSummary = {
  id: "11111111-1111-4111-8111-111111111111",
  displayName: "Alfa", legalName: null, role: "manager", timezone: "America/Sao_Paulo",
};
const b = { ...a, id: "22222222-2222-4222-8222-222222222222", displayName: "Beta" };
const saude = (queuedCount: number): MarketingOperationalHealth => ({
  status: "healthy", queuedCount, workerLastStartedAt: null, workerLastCompletedAt: null,
  workerStale: false, overdueQueuedCount: 0, stuckSendingCount: 0, awaitingReconciliationCount: 0,
  failedLast24hCount: 0, invalidConnectionsCount: 0, issues: [],
});
const resposta = (orgId: string, n: number) => ({ ok: true, data: { orgId, health: saude(n) } });
const area = (activeOrg: MarketingOrgSummary, initialHealth: MarketingOperationalHealth) =>
  <MarketingAreaHeader {...{ activeOrg, initialHealth }} eligibleOrgs={[a, b]} brands={[]} />;
const tempo = (ms = 15000) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
const status = () => screen.getByRole("status");

beforeEach(() => {
  m.ler.mockReset();
  m.params = "";
  vi.useFakeTimers();
});
afterEach(() => { cleanup(); vi.useRealTimers(); });

describe("Indicador de Marketing por empresa", () => {
  it("descarta a leitura de outra empresa e não sobrepõe consultas lentas", async () => {
    let entregar!: (obj: unknown) => void;
    m.ler.mockReturnValueOnce(new Promise((resolve) => { entregar = resolve; }));
    const tela = render(area(a, saude(3)));
    await tempo(45000);
    expect(m.ler).toHaveBeenCalledExactlyOnceWith({ orgIdDaAba: a.id, consolidated: false });
    tela.rerender(area(b, saude(7)));
    expect(status()).toHaveTextContent("7 na fila");
    await act(async () => { entregar(resposta(a.id, 99)); });
    expect(status()).toHaveTextContent("7 na fila");
    expect(status()).not.toHaveTextContent("99");
    m.ler.mockResolvedValueOnce(resposta(b.id, 8));
    await tempo();
    expect(m.ler).toHaveBeenLastCalledWith({ orgIdDaAba: b.id, consolidated: false });
    expect(status()).toHaveTextContent("8 na fila");
  });

  it("avisa sobre falha e descarta totais de uma organização diferente", async () => {
    m.ler.mockRejectedValueOnce(new Error("sem conexão")).mockResolvedValueOnce(resposta(b.id, 88))
      .mockResolvedValueOnce(resposta(a.id, 4));
    render(area(a, saude(2)));
    for (let i = 0; i < 2; i++) {
      await tempo();
      expect(status()).toHaveTextContent("Não foi possível atualizar a fila.");
      expect(within(status()).queryByText(/na fila/)).toBeNull();
    }
    await tempo();
    expect(status()).toHaveTextContent("4 na fila");
  });

  it("isola o consolidado e encerra as consultas quando a fila esvazia", async () => {
    const inicio = saude(1);
    m.ler.mockResolvedValueOnce(resposta(a.id, 6)).mockResolvedValueOnce(resposta(a.id, 0));
    const tela = render(area(a, inicio));
    await tempo();
    expect(status()).toHaveTextContent("6 na fila");
    m.params = "consolidado=1";
    tela.rerender(area(a, inicio));
    expect(status()).toHaveTextContent("1 na fila");
    await tempo(60000);
    expect(m.ler).toHaveBeenCalledTimes(2);
    expect(m.ler).toHaveBeenLastCalledWith({ orgIdDaAba: a.id, consolidated: true });
    expect(status()).not.toHaveTextContent("na fila");
  });

  it("respeita uma nova leitura do servidor mesmo quando a empresa é a mesma", async () => {
    m.ler.mockResolvedValueOnce(resposta(a.id, 12));
    const tela = render(area(a, saude(1)));
    await tempo();
    expect(status()).toHaveTextContent("12 na fila");
    tela.rerender(area(a, saude(9)));
    expect(status()).toHaveTextContent("9 na fila");
  });
});
