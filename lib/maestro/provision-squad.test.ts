import { beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";

const { mockGenerateObject, mockGenerateText, mockStreamObject, mockStreamText } = vi.hoisted(() => ({
  mockGenerateObject: vi.fn(),
  mockGenerateText: vi.fn(),
  mockStreamObject: vi.fn(),
  mockStreamText: vi.fn(),
}));

vi.mock("ai", async (orig) => {
  const real = (await orig()) as Record<string, unknown>;
  return {
    ...real,
    generateObject: mockGenerateObject,
    generateText: mockGenerateText,
    streamObject: mockStreamObject,
    streamText: mockStreamText,
  };
});

import { PROVEDOR_POR_ASSINATURA } from "@/lib/ai/pontos/provedores";
import {
  buildMaestroCallProviderOptions,
  buildMaestroFastProviderOptions,
  runMaestroGenerateObject,
  runMaestroGenerateText,
  temperaturaCompativelMaestro,
} from "./provision-squad";

describe("provision-squad — compatibilidade SIWC (openai-assinatura)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("omite temperature e força store:false em buildMaestroCallProviderOptions para openai-assinatura", () => {
    expect(temperaturaCompativelMaestro("gpt-4.1", PROVEDOR_POR_ASSINATURA)).toBeUndefined();
    expect(temperaturaCompativelMaestro("gpt-4.1", "openai")).toBe(0.1);
    expect(temperaturaCompativelMaestro("gpt-6.1-sol", "openai")).toBeUndefined();

    expect(buildMaestroCallProviderOptions(PROVEDOR_POR_ASSINATURA, "gpt-6.1-sol")).toEqual({
      openai: { store: false },
    });
    expect(buildMaestroCallProviderOptions("openai", "gpt-6.1-sol")).toEqual({
      openai: { reasoningEffort: "low" },
    });
    // Contrato legado preservado
    expect(buildMaestroFastProviderOptions(PROVEDOR_POR_ASSINATURA, "gpt-6.1-sol")).toEqual({
      openai: { reasoningEffort: "low" },
    });
  });

  it("usa streamObject com store:false e sem temperature em runMaestroGenerateObject para openai-assinatura", async () => {
    const schema = z.object({ ok: z.boolean() });
    mockStreamObject.mockReturnValue({
      object: Promise.resolve({ ok: true }),
      usage: Promise.resolve({ inputTokens: 25, outputTokens: 10 }),
    });

    const res = await runMaestroGenerateObject({
      model: { modelId: "gpt-5" } as never,
      provider: PROVEDOR_POR_ASSINATURA,
      modelId: "gpt-5",
      schema,
      system: "sys",
      prompt: "prompt",
    });

    expect(res.object).toEqual({ ok: true });
    expect(res.usage).toEqual({ inputTokens: 25, outputTokens: 10 });
    expect(mockGenerateObject).not.toHaveBeenCalled();
    expect(mockStreamObject).toHaveBeenCalledTimes(1);
    const args = mockStreamObject.mock.calls[0]?.[0] as Record<string, unknown>;
    expect(args.providerOptions).toEqual({ openai: { store: false } });
    expect(args).not.toHaveProperty("temperature");
  });

  it("preserva erro original de onError quando streamObject/streamText falha no SIWC", async () => {
    const erroOriginal = Object.assign(new Error("HTTP 429 usage limit"), { statusCode: 429 });
    mockStreamText.mockImplementation((opts: { onError?: (e: { error: unknown }) => void }) => {
      opts.onError?.({ error: erroOriginal });
      return {
        text: Promise.reject(new Error("NoOutputGeneratedError")),
        totalUsage: Promise.resolve({ inputTokens: 0, outputTokens: 0 }),
        steps: Promise.resolve([]),
      };
    });

    await expect(
      runMaestroGenerateText({
        model: { modelId: "gpt-5" } as never,
        provider: PROVEDOR_POR_ASSINATURA,
        modelId: "gpt-5",
        system: "sys",
        prompt: "prompt",
      }),
    ).rejects.toBe(erroOriginal);
    expect(mockGenerateText).not.toHaveBeenCalled();
  });

  it("usa streamText com store:false e sem temperature em runMaestroGenerateText para openai-assinatura", async () => {
    mockStreamText.mockReturnValue({
      text: Promise.resolve("Resposta streaming SIWC"),
      totalUsage: Promise.resolve({ inputTokens: 50, outputTokens: 20 }),
      steps: Promise.resolve([{ usage: { inputTokens: 50, outputTokens: 20 } }]),
    });

    const res = await runMaestroGenerateText({
      model: { modelId: "gpt-4.1" } as never,
      provider: PROVEDOR_POR_ASSINATURA,
      modelId: "gpt-4.1",
      system: "sys",
      prompt: "prompt",
    });

    expect(res.text).toBe("Resposta streaming SIWC");
    expect(mockGenerateText).not.toHaveBeenCalled();
    const args = mockStreamText.mock.calls[0]?.[0] as Record<string, unknown>;
    expect(args.providerOptions).toEqual({ openai: { store: false } });
    expect(args).not.toHaveProperty("temperature");
  });
});
