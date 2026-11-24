import { describe, expect, it } from "vitest";

import { decidirBinding } from "./resolver";

describe("decidirBinding — coerência de intent_router sem modelo próprio (P1 #11)", () => {
  it("com agentePublicado sem model (classifierProvider sem classifierModel), usa o padrão real da org inteiro", () => {
    const decisao = decidirBinding({
      pontoId: "intent_router",
      binding: null,
      agentePublicado: {
        provider: "openai",
        credentialId: null,
        model: undefined,
      },
      modeloDeAmbiente: undefined,
      padraoDaOrganizacao: {
        provider: "anthropic",
        defaultModel: "claude-sonnet-5",
      },
    });

    expect(decisao).toMatchObject({
      provider: "anthropic",
      modelId: "claude-sonnet-5",
      credentialId: null,
      origem: "padrao_da_organizacao",
    });
  });

  it("com binding com credential_id null sobrepondo override com credentialId, devolve credentialId null", () => {
    const decisao = decidirBinding({
      pontoId: "stage_classifier",
      binding: {
        purpose: "stage_classifier",
        provider: "openai",
        credential_id: null,
        model_id: "gpt-5-nano",
        base_url: null,
        is_enabled: true,
      },
      agentePublicado: {
        provider: "openai",
        credentialId: "cred-agente-A",
        model: "gpt-5.6-luna",
      },
      modeloDeAmbiente: undefined,
      padraoDaOrganizacao: {
        provider: "anthropic",
        defaultModel: "claude-sonnet-5",
      },
    });

    expect(decisao).toMatchObject({
      provider: "openai",
      modelId: "gpt-5-nano",
      credentialId: null,
      origem: "binding",
    });
  });
});
