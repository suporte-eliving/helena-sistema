import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type * as Ambiente from "@/lib/env";

vi.mock("@/lib/env", async (importOriginal) => {
  const real = await importOriginal<typeof Ambiente>();
  return {
    ...real,
    env: { ...real.env, ESTUDIO_PROXY_SECRET: "assinatura-sintetica-de-teste-local-0001" },
  };
});

const adminMockState = vi.hoisted(() => ({
  credSafeRows: [] as Record<string, unknown>[],
  credRows: [] as Record<string, unknown>[],
  orgRow: null as { id: string; settings: Record<string, unknown> } | null,
}));

vi.mock("@/lib/supabase/admin", () => ({
  createAdminClient: () => ({
    from: (tabela: string) => {
      if (tabela === "ai_provider_credentials_safe") {
        const builder = {
          select: () => builder,
          eq: () => builder,
          order: () => builder,
          limit: async () => ({ data: adminMockState.credSafeRows, error: null }),
        };
        return builder;
      }
      if (tabela === "ai_provider_credentials") {
        const builder = {
          select: () => builder,
          eq: () => builder,
          order: () => builder,
          limit: async () => ({ data: adminMockState.credRows, error: null }),
        };
        return builder;
      }
      if (tabela === "organizations") {
        const builder = {
          select: () => builder,
          eq: (_coluna: string, valor: unknown) => {
            if (
              adminMockState.orgRow &&
              typeof valor === "string" &&
              valor !== adminMockState.orgRow.id
            ) {
              return {
                maybeSingle: async () => ({ data: null, error: null }),
              };
            }
            return builder;
          },
          maybeSingle: async () => ({ data: adminMockState.orgRow, error: null }),
          update: (valores: { settings?: Record<string, unknown> }) => ({
            eq: async (_coluna: string, valor: unknown) => {
              if (
                adminMockState.orgRow &&
                adminMockState.orgRow.id === valor &&
                valores.settings
              ) {
                for (const chave of Object.keys(adminMockState.orgRow.settings)) {
                  delete adminMockState.orgRow.settings[chave];
                }
                Object.assign(adminMockState.orgRow.settings, valores.settings);
              }
              return { data: adminMockState.orgRow, error: null };
            },
          }),
        };
        return builder;
      }
      if (tabela === "llm_calls" || tabela === "api_audit_log") {
        return {
          insert: async () => ({ data: null, error: null }),
        };
      }
      throw new Error(`Tabela inesperada no teste: ${tabela}`);
    },
  }),
}));

vi.mock("@/lib/audit", () => ({
  audit: vi.fn(async () => undefined),
}));

vi.mock("@/lib/estudio/modulo", () => ({
  seEstudioDesligado: async () => null,
}));

vi.mock("@/lib/impersonate/support", () => ({
  requireSupportWrite: async () => null,
}));

vi.mock("@/lib/auth/require-role", () => ({
  requireRole: async () => ({
    ok: true,
    user: { id: "99999999-8888-4777-8666-555555555555" },
    org: { orgId: "685b4119-eb44-4f2c-b901-41845cd845cf", role: "admin" },
  }),
}));

import { POST } from "@/app/api/v1/estudio/ai/route";
import { cabecalhosAssinadosPonteMcpEstudio } from "@/lib/estudio/assinatura-proxy";
import {
  consultarMatonElevenLabsViaHermes,
  definirExecutorHermesParaTeste,
  diagnosticarElevenLabsEstudio,
  limparCacheMatonElevenLabsParaTeste,
  listarVozesElevenLabsEstudio,
  ordenarVozesElevenLabs,
  resolverCandidatosArquivoBindingsHermes,
  resolverVinculoHermesDaOrganizacao,
  sintetizarLocucaoElevenLabsEstudio,
  type ElevenLabsVoiceOption,
} from "@/lib/estudio/elevenlabs";

const ORG_VINCULADA = "685b4119-eb44-4f2c-b901-41845cd845cf";
const ORG_OUTRA = "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee";

describe("ElevenLabs via Maton/Hermes no Estúdio", () => {
  const envOriginalBindings = process.env.ESTUDIO_HERMES_RUNTIME_BINDINGS;

  beforeEach(() => {
    adminMockState.credSafeRows = [];
    adminMockState.credRows = [];
    adminMockState.orgRow = {
      id: ORG_VINCULADA,
      settings: {},
    };
    limparCacheMatonElevenLabsParaTeste();
    definirExecutorHermesParaTeste(null);
  });

  afterEach(() => {
    limparCacheMatonElevenLabsParaTeste();
    definirExecutorHermesParaTeste(null);
    if (envOriginalBindings === undefined) {
      delete process.env.ESTUDIO_HERMES_RUNTIME_BINDINGS;
    } else {
      process.env.ESTUDIO_HERMES_RUNTIME_BINDINGS = envOriginalBindings;
    }
  });

  it("ordenarVozesElevenLabs prioriza vozes customizadas PT-BR (Rafael dias, Sirlene Correa) antes de custom EN e premade", () => {
    const entrada: ElevenLabsVoiceOption[] = [
      {
        voiceId: "v-premade-en",
        name: "Adam",
        category: "premade",
        previewUrl: "https://cdn.elevenlabs.io/adam.mp3",
        labels: { language: "en", accent: "american" },
      },
      {
        voiceId: "v-premade-pt",
        name: "Camila Oficial",
        category: "premade",
        previewUrl: "https://cdn.elevenlabs.io/camila.mp3",
        labels: { language: "pt", accent: "brazilian" },
      },
      {
        voiceId: "v-sirlene",
        name: "Sirlene Correa",
        category: "professional",
        previewUrl: "https://cdn.elevenlabs.io/sirlene.mp3",
        labels: { accent: "Brazilian Portuguese" },
      },
      {
        voiceId: "v-custom-en",
        name: "Narrator Studio",
        category: "cloned",
        previewUrl: "https://cdn.elevenlabs.io/narrator.mp3",
        labels: { language: "en", accent: "british" },
      },
      {
        voiceId: "CeUsUI3v8fHdYX8kHpXa",
        name: "Rafael dias",
        category: "professional",
        previewUrl: "https://cdn.elevenlabs.io/rafael.mp3",
        labels: { language: "pt", accent: "pt-brazilian" },
      },
    ];

    const copiaOriginal = entrada.map((v) => v.voiceId);
    const ordenadas = ordenarVozesElevenLabs(entrada);

    expect(entrada.map((v) => v.voiceId)).toEqual(copiaOriginal);
    expect(ordenadas.map((v) => v.name)).toEqual([
      "Rafael dias",
      "Sirlene Correa",
      "Narrator Studio",
      "Camila Oficial",
      "Adam",
    ]);
  });

  it("resolverVinculoHermesDaOrganizacao rejeita orgId não-UUID, org ausente, comando inseguro e filtra variáveis de ambiente", () => {
    const dirTemp = fs.mkdtempSync(path.join(os.tmpdir(), "hermes-bindings-test-"));
    const arquivoBindings = path.join(dirTemp, "runtime-bindings.json");
    fs.writeFileSync(
      arquivoBindings,
      JSON.stringify({
        [ORG_VINCULADA]: {
          transport: "ssh-cli",
          command: "ssh",
          args: ["root@srv1580107", "/opt/hermes-estudio/bridge"],
        },
        "11111111-2222-4333-8444-555555555555": {
          transport: "ssh-cli",
          command: "ssh\nrm -rf /",
          args: [],
        },
        "22222222-2222-4333-8444-555555555555": {
          transport: "http",
          command: "ssh",
          args: [],
        },
      }),
      "utf8",
    );

    try {
      const envSimulado: Record<string, string | undefined> = {
        Path: "C:\\Windows\\System32\\OpenSSH;C:\\Windows\\System32",
        SystemRoot: "C:\\Windows",
        USERPROFILE: "C:\\Users\\Operador",
        APPDATA: "C:\\Users\\Operador\\AppData\\Roaming",
        LOCALAPPDATA: "C:\\Users\\Operador\\AppData\\Local",
        SUPABASE_SERVICE_ROLE_KEY: "segredo-super-sensivel",
        INTERNAL_SECRET: "outro-segredo-interno",
      };

      expect(
        resolverVinculoHermesDaOrganizacao("../outro-tenant", {
          env: envSimulado,
          bindingsFiles: [arquivoBindings],
        }),
      ).toBeNull();
      expect(
        resolverVinculoHermesDaOrganizacao("nao-eh-uuid", {
          env: envSimulado,
          bindingsFiles: [arquivoBindings],
        }),
      ).toBeNull();

      expect(
        resolverVinculoHermesDaOrganizacao(ORG_OUTRA, {
          env: envSimulado,
          bindingsFiles: [arquivoBindings],
        }),
      ).toBeNull();

      expect(
        resolverVinculoHermesDaOrganizacao("11111111-2222-4333-8444-555555555555", {
          env: envSimulado,
          bindingsFiles: [arquivoBindings],
        }),
      ).toBeNull();
      expect(
        resolverVinculoHermesDaOrganizacao("22222222-2222-4333-8444-555555555555", {
          env: envSimulado,
          bindingsFiles: [arquivoBindings],
        }),
      ).toBeNull();

      const vinculo = resolverVinculoHermesDaOrganizacao(ORG_VINCULADA, {
        env: envSimulado,
        bindingsFiles: [arquivoBindings],
      });
      expect(vinculo).not.toBeNull();
      expect(vinculo?.command).toBe("ssh");
      expect(vinculo?.transport).toBe("ssh-cli");
      expect(vinculo?.args).toEqual(["root@srv1580107", "/opt/hermes-estudio/bridge"]);
      expect(vinculo?.env.Path).toContain("OpenSSH");
      expect(vinculo?.env.SystemRoot).toBe("C:\\Windows");
      expect(vinculo?.env.SUPABASE_SERVICE_ROLE_KEY).toBeUndefined();
      expect(vinculo?.env.INTERNAL_SECRET).toBeUndefined();
    } finally {
      fs.rmSync(dirTemp, { recursive: true, force: true });
    }
  });

  it("deduplica chamadas concorrentes ao Maton via Hermes, popula diagnóstico e faz fallback para previewUrl em erro 402", async () => {
    process.env.ESTUDIO_HERMES_RUNTIME_BINDINGS = JSON.stringify({
      [ORG_VINCULADA]: {
        transport: "ssh-cli",
        command: "ssh",
        args: ["root@srv1580107", "/opt/hermes-estudio/bridge"],
      },
    });

    let chamadasStatus = 0;
    let chamadasTts = 0;

    definirExecutorHermesParaTeste(async ({ extraArgs, stdinJson }) => {
      if (extraArgs.includes("--estudio-maton-elevenlabs-status")) {
        chamadasStatus += 1;
        await new Promise((r) => setTimeout(r, 25));
        return {
          exitCode: 0,
          stdout: JSON.stringify({
            schemaVersion: 1,
            organizationId: ORG_VINCULADA,
            checkedAt: "2026-11-06T23:53:21+00:00",
            connected: true,
            source: "hermes_maton",
            tier: "creator",
            subscriptionStatus: "past_due",
            characterCount: 122239,
            characterLimit: 131000,
            billingWarning:
              "Assinatura ElevenLabs no Maton com status 'past_due'. Regularize a cobrança para liberar novas locuções.",
            voicesCount: 28,
            voices: [
              {
                voiceId: "v-en",
                name: "Rachel",
                category: "premade",
                previewUrl: "https://storage.googleapis.com/eleven-public-prod/rachel.mp3",
                labels: { language: "en", accent: "american" },
              },
              {
                voiceId: "CeUsUI3v8fHdYX8kHpXa",
                name: "Rafael dias",
                category: "professional",
                previewUrl: "https://storage.googleapis.com/eleven-public-prod/rafael.mp3",
                labels: { language: "pt", accent: "pt-brazilian" },
              },
            ],
          }),
        };
      }

      if (extraArgs.includes("--estudio-maton-elevenlabs-tts")) {
        chamadasTts += 1;
        const payload = JSON.parse(stdinJson ?? "{}") as { text?: string };
        if (payload.text?.includes("SUCESSO_TTS")) {
          return {
            exitCode: 0,
            stdout: JSON.stringify({
              schemaVersion: 1,
              organizationId: ORG_VINCULADA,
              ok: true,
              audioBase64: Buffer.from("mp3-ficticio").toString("base64"),
              mimeType: "audio/mpeg",
            }),
          };
        }
        return {
          exitCode: 0,
          stdout: JSON.stringify({
            schemaVersion: 1,
            organizationId: ORG_VINCULADA,
            ok: false,
            errorCode: "payment_issue",
            message: "Fatura pendente na assinatura ElevenLabs conectada ao Maton.",
          }),
        };
      }

      return { exitCode: 1, stdout: "" };
    });

    const [diagnostico, listagem, statusDireto] = await Promise.all([
      diagnosticarElevenLabsEstudio(ORG_VINCULADA),
      listarVozesElevenLabsEstudio(ORG_VINCULADA),
      consultarMatonElevenLabsViaHermes(ORG_VINCULADA),
    ]);

    expect(chamadasStatus).toBe(1);
    expect(statusDireto.connected).toBe(true);
    expect(diagnostico.connected).toBe(true);
    expect(diagnostico.source).toBe("hermes_maton");
    expect(diagnostico.accountLabel).toBe("Hermes · Maton (Creator · 28 vozes)");
    expect(diagnostico.defaultVoiceId).toBe("CeUsUI3v8fHdYX8kHpXa");
    expect(diagnostico.defaultVoiceName).toBe("Rafael dias");
    expect(diagnostico.tier).toBe("creator");
    expect(diagnostico.subscriptionStatus).toBe("past_due");
    expect(diagnostico.characterCount).toBe(122239);
    expect(diagnostico.characterLimit).toBe(131000);
    expect(diagnostico.billingWarning).toContain("past_due");

    expect(listagem.ok).toBe(true);
    if (listagem.ok) {
      expect(listagem.voices[0]?.name).toBe("Rafael dias");
    }

    const sinteseOk = await sintetizarLocucaoElevenLabsEstudio({
      orgId: ORG_VINCULADA,
      text: "SUCESSO_TTS texto de teste em português.",
    });
    expect(sinteseOk.ok).toBe(true);
    if (sinteseOk.ok) {
      expect(sinteseOk.voiceId).toBe("CeUsUI3v8fHdYX8kHpXa");
      expect(sinteseOk.mimeType).toBe("audio/mpeg");
    }

    const mcpHeaders = cabecalhosAssinadosPonteMcpEstudio(Date.now());
    const reqPreview = new NextRequest("http://localhost:3000/api/v1/estudio/ai", {
      method: "POST",
      headers: {
        ...mcpHeaders,
        "x-estudio-org-id": ORG_VINCULADA,
        "content-type": "application/json",
      },
      body: JSON.stringify({
        action: "preview_elevenlabs_voice",
        voiceId: "CeUsUI3v8fHdYX8kHpXa",
      }),
    });

    const respPreview = await POST(reqPreview);
    expect(respPreview.status).toBe(200);
    const corpoPreview = (await respPreview.json()) as {
      data?: {
        previewUrl?: string;
        voiceId?: string;
        fallbackSample?: boolean;
        warning?: string;
      };
    };
    expect(corpoPreview.data).toEqual({
      previewUrl: "https://storage.googleapis.com/eleven-public-prod/rafael.mp3",
      voiceId: "CeUsUI3v8fHdYX8kHpXa",
      fallbackSample: true,
      warning: "Fatura pendente na assinatura ElevenLabs conectada ao Maton.",
    });

    const reqSessao = new NextRequest("http://localhost:3000/api/v1/estudio/ai", {
      method: "POST",
      headers: {
        "content-type": "application/json",
      },
      body: JSON.stringify({
        action: "preview_elevenlabs_voice",
      }),
    });
    const respSessao = await POST(reqSessao);
    expect(respSessao.status).toBe(200);
    const corpoSessao = (await respSessao.json()) as {
      data?: {
        previewUrl?: string;
        voiceId?: string;
        fallbackSample?: boolean;
        warning?: string;
      };
    };
    expect(corpoSessao.data).toEqual({
      previewUrl: "https://storage.googleapis.com/eleven-public-prod/rafael.mp3",
      voiceId: "CeUsUI3v8fHdYX8kHpXa",
      fallbackSample: true,
      warning: "Fatura pendente na assinatura ElevenLabs conectada ao Maton.",
    });
    expect(chamadasTts).toBe(3);
  });

  it("alinha os diretórios de runtime-bindings.json com o Hermes (AI_EDITA_DATA_DIR, .ai-edita e .estudio-data)", () => {
    delete process.env.ESTUDIO_HERMES_RUNTIME_BINDINGS;

    const customDataDir = fs.mkdtempSync(
      path.join(os.tmpdir(), "hermes-docker-custom-datadir-"),
    );
    const repoRootDir = fs.mkdtempSync(path.join(os.tmpdir(), "hermes-repo-root-"));

    try {
      const candidatos = resolverCandidatosArquivoBindingsHermes(
        {
          AI_EDITA_DATA_DIR: customDataDir,
          AI_EDITA_REPO_ROOT: repoRootDir,
        },
        path.join(repoRootDir, "apps", "web"),
      );

      expect(candidatos[0]).toBe(
        path.join(path.resolve(customDataDir), "runtime-bindings.json"),
      );
      expect(candidatos.slice(1, 4)).toEqual([
        path.join(path.resolve(repoRootDir), ".ai-edita", "runtime-bindings.json"),
        path.join(path.resolve(repoRootDir), ".estudio-data", "runtime-bindings.json"),
        path.join(path.resolve(repoRootDir), ".data", "runtime-bindings.json"),
      ]);

      fs.writeFileSync(
        path.join(customDataDir, "runtime-bindings.json"),
        JSON.stringify({
          [ORG_VINCULADA]: {
            transport: "ssh-cli",
            command: "ssh",
            args: ["root@docker-host", "/opt/hermes-estudio/bridge-datadir"],
          },
        }),
        "utf8",
      );

      const vinculoViaDataDir = resolverVinculoHermesDaOrganizacao(ORG_VINCULADA, {
        env: { AI_EDITA_DATA_DIR: customDataDir },
      });
      expect(vinculoViaDataDir).not.toBeNull();
      expect(vinculoViaDataDir?.orgId).toBe(ORG_VINCULADA);
      expect(vinculoViaDataDir?.transport).toBe("ssh-cli");
      expect(vinculoViaDataDir?.command).toBe("ssh");
      expect(vinculoViaDataDir?.args).toEqual([
        "root@docker-host",
        "/opt/hermes-estudio/bridge-datadir",
      ]);

      const dirEstudioData = path.join(repoRootDir, ".estudio-data");
      fs.mkdirSync(dirEstudioData, { recursive: true });
      fs.writeFileSync(
        path.join(dirEstudioData, "runtime-bindings.json"),
        JSON.stringify({
          [ORG_VINCULADA]: {
            transport: "ssh-cli",
            command: "ssh",
            args: ["root@vps-estudio-data", "/opt/hermes-estudio/bridge-estudio-data"],
          },
        }),
        "utf8",
      );

      const vinculoViaEstudioData = resolverVinculoHermesDaOrganizacao(ORG_VINCULADA, {
        env: { AI_EDITA_REPO_ROOT: repoRootDir },
      });
      expect(vinculoViaEstudioData).not.toBeNull();
      expect(vinculoViaEstudioData?.args).toEqual([
        "root@vps-estudio-data",
        "/opt/hermes-estudio/bridge-estudio-data",
      ]);

      const dirAiEdita = path.join(repoRootDir, ".ai-edita");
      fs.mkdirSync(dirAiEdita, { recursive: true });
      fs.writeFileSync(
        path.join(dirAiEdita, "runtime-bindings.json"),
        JSON.stringify({
          [ORG_VINCULADA]: {
            transport: "ssh-cli",
            command: "ssh",
            args: ["root@vps-ai-edita", "/opt/hermes-estudio/bridge-ai-edita"],
          },
        }),
        "utf8",
      );

      const vinculoPrecedenciaAiEdita = resolverVinculoHermesDaOrganizacao(ORG_VINCULADA, {
        env: { AI_EDITA_REPO_ROOT: repoRootDir },
      });
      expect(vinculoPrecedenciaAiEdita).not.toBeNull();
      expect(vinculoPrecedenciaAiEdita?.args).toEqual([
        "root@vps-ai-edita",
        "/opt/hermes-estudio/bridge-ai-edita",
      ]);

      const vinculoPrecedenciaDataDir = resolverVinculoHermesDaOrganizacao(ORG_VINCULADA, {
        env: {
          AI_EDITA_DATA_DIR: customDataDir,
          AI_EDITA_REPO_ROOT: repoRootDir,
        },
      });
      expect(vinculoPrecedenciaDataDir?.args).toEqual([
        "root@docker-host",
        "/opt/hermes-estudio/bridge-datadir",
      ]);
    } finally {
      fs.rmSync(customDataDir, { recursive: true, force: true });
      fs.rmSync(repoRootDir, { recursive: true, force: true });
    }
  });

  it("save_elevenlabs_settings preserva eleven_flash_v2_5 ao trocar apenas a voz e preserva a voz salva ao trocar apenas o modelo", async () => {
    process.env.ESTUDIO_HERMES_RUNTIME_BINDINGS = "{}";

    const orgSettings: Record<string, unknown> = {
      voz: {
        voice_id: "voz_antiga",
        voice_name: "Voz Antiga",
        model_id: "eleven_flash_v2_5",
        stability: 0.45,
        similarity_boost: 0.8,
      },
    };

    adminMockState.orgRow = {
      id: ORG_VINCULADA,
      settings: orgSettings,
    };

    const reqTrocaVoz = new NextRequest("http://localhost:3000/api/v1/estudio/ai", {
      method: "POST",
      headers: {
        "content-type": "application/json",
      },
      body: JSON.stringify({
        action: "save_elevenlabs_settings",
        voiceId: "voz_nova",
        voiceName: "Voz Nova",
      }),
    });

    const respTrocaVoz = await POST(reqTrocaVoz);
    expect(respTrocaVoz.status).toBe(200);
    const corpoTrocaVoz = (await respTrocaVoz.json()) as {
      data?: {
        status?: {
          defaultVoiceId?: string | null;
          defaultVoiceName?: string | null;
          defaultModelId?: string;
          stability?: number;
          similarityBoost?: number;
        };
      };
    };

    expect(orgSettings.voz).toEqual({
      voice_id: "voz_nova",
      voice_name: "Voz Nova",
      model_id: "eleven_flash_v2_5",
      stability: 0.45,
      similarity_boost: 0.8,
    });
    expect(corpoTrocaVoz.data?.status).toMatchObject({
      defaultVoiceId: "voz_nova",
      defaultVoiceName: "Voz Nova",
      defaultModelId: "eleven_flash_v2_5",
      stability: 0.45,
      similarityBoost: 0.8,
    });

    const reqTrocaModelo = new NextRequest("http://localhost:3000/api/v1/estudio/ai", {
      method: "POST",
      headers: {
        "content-type": "application/json",
      },
      body: JSON.stringify({
        action: "save_elevenlabs_settings",
        modelId: "eleven_turbo_v2_5",
      }),
    });

    const respTrocaModelo = await POST(reqTrocaModelo);
    expect(respTrocaModelo.status).toBe(200);
    const corpoTrocaModelo = (await respTrocaModelo.json()) as {
      data?: {
        status?: {
          defaultVoiceId?: string | null;
          defaultVoiceName?: string | null;
          defaultModelId?: string;
          stability?: number;
          similarityBoost?: number;
        };
      };
    };

    expect(orgSettings.voz).toEqual({
      voice_id: "voz_nova",
      voice_name: "Voz Nova",
      model_id: "eleven_turbo_v2_5",
      stability: 0.45,
      similarity_boost: 0.8,
    });
    expect(corpoTrocaModelo.data?.status).toMatchObject({
      defaultVoiceId: "voz_nova",
      defaultVoiceName: "Voz Nova",
      defaultModelId: "eleven_turbo_v2_5",
      stability: 0.45,
      similarityBoost: 0.8,
    });
  });
});
