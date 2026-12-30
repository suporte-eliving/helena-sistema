import { describe, it, expect, vi } from "vitest";
import { fetchDaAssinatura } from "@/lib/ai/credenciais/fetch-da-assinatura";
const endpoint = "https://api.openai.com/v1/responses";
describe("transporte da assinatura", () => {
  it("força contrato SIWC e mantém resposta, ferramentas e uso para generateText", async () => {
    const result = {
      id: "resp_1",
      output: [{ type: "function_call", name: "consulta", arguments: "{}" }],
      usage: { input_tokens: 12, output_tokens: 3 },
    };
    const bytes = new TextEncoder().encode(
      `event: response.completed\ndata: ${JSON.stringify({ type: "response.completed", response: result })}\n\n`,
    );
    const mock = vi.fn<typeof fetch>(
      async () =>
        new Response(
          new ReadableStream({
            start(c) {
              c.enqueue(bytes.slice(0, 47));
              c.enqueue(bytes.slice(47));
              c.close();
            },
          }),
        ),
    );
    const res = await fetchDaAssinatura(mock)(endpoint, {
      method: "POST",
      body: JSON.stringify({ model: "test", store: true, input: [] }),
    });
    expect(JSON.parse(String(mock.mock.calls[0]?.[1]?.body))).toMatchObject({
      store: false,
      stream: true,
      model: "test",
    });
    expect(await res.json()).toEqual(result);
  });
  it("preserva streaming e não chama outro provedor", async () => {
    const original = new Response("data: example\n\n");
    const mock = vi.fn<typeof fetch>(async () => original);
    expect(
      await fetchDaAssinatura(mock)(endpoint, { body: JSON.stringify({ stream: true }) }),
    ).toBe(original);
    expect(mock).toHaveBeenCalledTimes(1);
  });
  it("não oculta detalhe do erro HTTP", async () => {
    const mock = vi.fn<typeof fetch>(async () =>
      Response.json({ detail: "Store must be set to false" }, { status: 400 }),
    );
    const res = await fetchDaAssinatura(mock)(endpoint, { body: "{}" });
    expect(res.status).toBe(400);
    expect(await res.json()).toMatchObject({ error: { message: "Store must be set to false" } });
  });
  it("recusa stream interrompido sem resposta final", async () => {
    const mock = vi.fn<typeof fetch>(
      async () => new Response('data: {"type":"response.created"}\n\n'),
    );
    await expect(fetchDaAssinatura(mock)(endpoint, { body: "{}" })).rejects.toThrow(
      "antes de concluir",
    );
  });
});
