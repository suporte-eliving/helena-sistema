import { describe, expect, it } from "vitest";

import { recuperarPropostasTravadas } from "./route";

interface LinhaFalsa {
  id: string;
  organization_id: string;
  status: string;
  message_id?: string | null;
  ultima_falha_envio?: string | null;
  atualizada?: boolean;
}

/**
 * Banco falso mínimo, mas que HONRA os filtros de verdade: o SELECT só
 * devolve linhas com `status = 'enviando'` (a sonda), e o UPDATE só toca
 * linha cujo status AINDA seja `enviando` no momento da escrita (a trava
 * atômica) — nunca as que a sonda listou. É essa diferença que prova o claim:
 * ignorar o `.eq("status","enviando")` do UPDATE faria o teste de corrida
 * (abaixo) reverter uma proposta que já tinha confirmado.
 *
 * `apósSelecionar` roda DEPOIS que a sonda já capturou seu retrato (mas antes
 * do UPDATE) — é o gancho que simula o ack chegando NO MEIO da rodada do cron.
 */
function bancoFalso(
  linhas: LinhaFalsa[],
  apósSelecionar?: () => void,
  mensagens: Record<string, string> = {},
  codigo?: string,
  externo?: string,
) {
  const avisos: Array<{ organization_id: string }> = [];
  const admin = {
    from: (tabela: string) => {
      if (tabela === "messages") {
        return {
          select: () => ({
            in: async (_c: string, ids: string[]) => ({
              data: ids.filter((id) => id in mensagens).map((id) => ({
                id, status: mensagens[id], error_code: codigo, external_id: externo,
                organization_id: linhas.find((l) => l.message_id === id)?.organization_id,
              })),
              error: null,
            }),
          }),
        };
      }
      if (tabela === "crm_proposals") {
        return {
          select: () => ({
            eq: (_c: string, _v: string) => ({
              lt: () => ({
                limit: async () => {
                  const retrato = linhas
                    .filter((l) => l.status === "enviando")
                    .map((l) => ({ id: l.id, organization_id: l.organization_id, message_id: l.message_id ?? null, ultima_falha_envio: l.ultima_falha_envio ?? null }));
                  apósSelecionar?.();
                  return { data: retrato, error: null };
                },
              }),
            }),
          }),
          update: () => {
            const filtros = new Map<string, unknown>();
            let ids: string[] = [];
            const cadeia = {
              in(_campo: string, valores: string[]) { ids = valores; return cadeia; },
              eq(campo: string, valor: unknown) { filtros.set(campo, valor); return cadeia; },
              is(campo: string, valor: unknown) { filtros.set(campo, valor); return cadeia; },
              lt(campo: string, valor: unknown) { filtros.set(campo, valor); return cadeia; },
              select: async () => {
                if (filtros.get("status") !== "enviando") throw new Error("UPDATE sem a trava .eq('status','enviando')");
                const alvo = linhas.filter((l) => ids.includes(l.id) && l.status === "enviando"
                  && (!filtros.has("organization_id") || filtros.get("organization_id") === l.organization_id)
                  && (!filtros.has("ultima_falha_envio") || (l.ultima_falha_envio ?? null) === filtros.get("ultima_falha_envio"))
                  && (!filtros.has("updated_at") || !l.atualizada));
                for (const l of alvo) l.status = "rascunho";
                return { data: alvo.map((l) => ({ id: l.id })), error: null };
              },
            };
            return cadeia;
          },
        };
      }
      if (tabela === "agent_inbox_items") {
        return { insert: async (linha: { organization_id: string }) => { avisos.push(linha); return { error: null }; } };
      }
      throw new Error(`tabela inesperada: ${tabela}`);
    },
  };
  return { admin: admin as never, avisos, linhas };
}

describe("recuperarPropostasTravadas", () => {
  it("volta a rascunho proposta presa em enviando ha mais de 5 minutos, sem reenviar nada", async () => {
    const { admin } = bancoFalso([{ id: "prop-1", organization_id: "org-1", status: "enviando" }]);
    const result = await recuperarPropostasTravadas(admin, new Date(), "req-1");
    expect(result).toEqual({ scanned: 1, revertidas: 1, organizations: 1 });
  });

  it("nao mexe em nada quando nao ha proposta presa", async () => {
    const { admin } = bancoFalso([]);
    const result = await recuperarPropostasTravadas(admin, new Date(), "req-1");
    expect(result).toEqual({ scanned: 0, revertidas: 0, organizations: 0 });
  });

  it("agrupa por organizacao: duas propostas da mesma org geram UM aviso, nao dois", async () => {
    const { admin, avisos } = bancoFalso([
      { id: "prop-1", organization_id: "org-1", status: "enviando" },
      { id: "prop-2", organization_id: "org-1", status: "enviando" },
    ]);
    const result = await recuperarPropostasTravadas(admin, new Date(), "req-1");
    expect(result).toEqual({ scanned: 2, revertidas: 2, organizations: 1 });
    expect(avisos.length).toBe(1);
  });

  it("corrida: a mensagem confirmou entre o SELECT e o UPDATE — a trava .eq('status','enviando') protege, não reverte", async () => {
    const linhas: LinhaFalsa[] = [{ id: "prop-1", organization_id: "org-1", status: "enviando" }];
    const { admin, avisos } = bancoFalso(linhas, () => {
      linhas[0]!.status = "enviada"; // o ack chega ENTRE o SELECT e o UPDATE.
    });

    const result = await recuperarPropostasTravadas(admin, new Date(), "req-1");
    expect(result).toEqual({ scanned: 1, revertidas: 0, organizations: 0 });
    expect(avisos.length).toBe(0);
    expect(linhas[0]!.status).toBe("enviada"); // continua enviada — não foi revertida.
  });

  it("mensagem ainda 'queued' (sem credencial, o agent-engine reagenda): nao reverte, nao e' presa de verdade (I1)", async () => {
    const linhas: LinhaFalsa[] = [{ id: "prop-1", organization_id: "org-1", status: "enviando", message_id: "msg-1" }];
    const { admin, avisos } = bancoFalso(linhas, undefined, { "msg-1": "queued" });

    const result = await recuperarPropostasTravadas(admin, new Date(), "req-1");
    expect(result).toEqual({ scanned: 1, revertidas: 0, organizations: 0 });
    expect(avisos.length).toBe(0);
    expect(linhas[0]!.status).toBe("enviando"); // continua tentando — não é presa de verdade.
  });

  it("mensagem 'failed' de verdade: reverte normalmente", async () => {
    const linhas: LinhaFalsa[] = [{ id: "prop-1", organization_id: "org-1", status: "enviando", message_id: "msg-1" }];
    const { admin, avisos } = bancoFalso(linhas, undefined, { "msg-1": "failed" }, "channel_disabled");

    const result = await recuperarPropostasTravadas(admin, new Date(), "req-1");
    expect(result).toEqual({ scanned: 1, revertidas: 1, organizations: 1 });
    expect(avisos.length).toBe(1);
    expect(linhas[0]!.status).toBe("rascunho");
  });

  it.each([
    ["transport_send_failed", undefined], [undefined, undefined], ["channel_disabled", "aceite-1"],
  ])("não reabre com failed sem garantia de recusa anterior ao envio (%s)", async (codigo, externo) => {
    const { admin, linhas } = bancoFalso(
      [{ id: "p", organization_id: "org", status: "enviando", message_id: "m" }],
      undefined, { m: "failed" }, codigo, externo,
    );
    expect((await recuperarPropostasTravadas(admin, new Date(), "req")).revertidas).toBe(0);
    expect(linhas[0]!.status).toBe("enviando");
  });

  it.each(["sent", "delivered", "read", "desconhecido", "ausente"])(
    "não libera novo disparo para um recibo %s", async (status) => {
      const { admin, avisos, linhas } = bancoFalso(
        [{ id: "p", organization_id: "org", status: "enviando", message_id: "m" }],
        undefined, status === "ausente" ? {} : { m: status },
      );
      expect((await recuperarPropostasTravadas(admin, new Date(), "req")).revertidas).toBe(0);
      expect(linhas[0]!.status).toBe("enviando");
      expect(avisos).toHaveLength(0);
    },
  );

  it.each(["antes", "durante", "novo envio"])("preserva a tentativa iniciada %s a leitura", async (quando) => {
    const linha: LinhaFalsa = { id: "p", organization_id: "org", status: "enviando" };
    if (quando === "antes") linha.ultima_falha_envio = "Envio sem confirmação";
    const { admin } = bancoFalso([linha], () => {
      if (quando === "durante") linha.ultima_falha_envio = "Envio sem confirmação";
      if (quando === "novo envio") linha.atualizada = true;
    });
    expect((await recuperarPropostasTravadas(admin, new Date(), "req")).revertidas).toBe(0);
    expect(linha.status).toBe("enviando");
  });

  it("sem message_id (processo morreu antes de enviar): reverte normalmente", async () => {
    const linhas: LinhaFalsa[] = [{ id: "prop-1", organization_id: "org-1", status: "enviando", message_id: null }];
    const { admin } = bancoFalso(linhas);

    const result = await recuperarPropostasTravadas(admin, new Date(), "req-1");
    expect(result).toEqual({ scanned: 1, revertidas: 1, organizations: 1 });
  });
});
