import { createOpenAI } from "@ai-sdk/openai";
import { wrapLanguageModel } from "ai";

export function criarModeloDaAssinatura(
  apiKey: string,
  modelId: string,
  baseURL: string,
  fetchImpl: typeof fetch = fetch,
) {
  return wrapLanguageModel({
    model: createOpenAI({ apiKey, baseURL, fetch: fetchDaAssinatura(fetchImpl) })(modelId),
    middleware: {
      specificationVersion: "v4",
      transformParams: async ({ params }) => ({
        ...params,
        providerOptions: {
          ...params.providerOptions,
          openai: { ...params.providerOptions?.openai, store: false },
        },
      }),
    },
  });
}

/** SIWC exige store:false e SSE, inclusive quando o consumidor usa generateText/Object.
 * Converte somente a resposta final para os consumidores não-streaming do SDK.
 * Não muda credenciais, modelo, endpoint ou política de egress do chamador.
 */
export function fetchDaAssinatura(fetchImpl: typeof fetch = fetch): typeof fetch {
  return async (input, init) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    if (!new URL(url).pathname.endsWith("/responses") || typeof init?.body !== "string") {
      return fetchImpl(input, init);
    }
    const body = JSON.parse(init.body);
    const streaming = body.stream === true;
    const response = await fetchImpl(input, {
      ...init,
      body: JSON.stringify({ ...body, store: false, stream: true }),
    });
    if (!response.ok) {
      const raw = await response.text();
      let message = "A assinatura recusou a solicitação.";
      try {
        const err = JSON.parse(raw);
        message = err.error?.message || err.detail || message;
      } catch {
        /* sem corpo JSON */
      }
      return Response.json(
        { error: { message, type: "subscription_error" } },
        { status: response.status },
      );
    }
    if (streaming) return response;
    if (!response.body) throw new Error("A assinatura retornou resposta sem conteúdo.");
    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let buffer = "";
    try {
      while (true) {
        const { done, value } = await reader.read();
        buffer = (buffer + decoder.decode(value, { stream: !done })).replace(/\r\n/g, "\n");
        let boundary: number;
        while ((boundary = buffer.indexOf("\n\n")) >= 0) {
          const block = buffer.slice(0, boundary);
          buffer = buffer.slice(boundary + 2);
          const data = block
            .split("\n")
            .filter((line) => line.startsWith("data:"))
            .map((line) => line.slice(5).trimStart())
            .join("\n");
          if (!data || data === "[DONE]") continue;
          const event = JSON.parse(data);
          if (event.type === "response.completed" || event.type === "response.incomplete") {
            return Response.json(event.response);
          }
          if (event.type === "response.failed" || event.type === "error") {
            throw new Error(
              event.response?.error?.message ||
                event.error?.message ||
                event.message ||
                "Falha na resposta da assinatura.",
            );
          }
        }
        if (done)
          throw new Error("A assinatura encerrou a transmissão antes de concluir a resposta.");
      }
    } finally {
      await reader.cancel().catch(() => undefined);
      reader.releaseLock();
    }
  };
}
