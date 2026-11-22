import { beforeEach, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';

const { lerLoginCodexMock, renovarAssinaturaNoTurnoMock, sincronizarAvisoMock } = vi.hoisted(() => ({
  lerLoginCodexMock: vi.fn(),
  renovarAssinaturaNoTurnoMock: vi.fn(),
  sincronizarAvisoMock: vi.fn(async () => 'aberto'),
}));

vi.mock('@/lib/supabase/admin', () => ({ createAdminClient: vi.fn(() => ({})) }));
vi.mock('@/lib/ai/credenciais/aviso-da-assinatura', () => ({
  sincronizarAvisoDaAssinatura: sincronizarAvisoMock,
}));
vi.mock('@/lib/ai/credenciais/login-codex', () => ({
  lerLoginCodexRenovandoSeProxima: lerLoginCodexMock,
  renovarAssinaturaNoTurno: renovarAssinaturaNoTurnoMock,
}));
vi.mock('@/lib/crypto/aes_gcm', () => ({
  byteaToBuffer: () => Buffer.from(''),
  decryptKey: () => 'sk-empresa-byok',
}));

import { esquecerCatalogoEconomico } from './binding-do-ponto';
import {
  escolherModeloDaReserva,
  normalizarModeloParaAgregador,
  runModelCall,
  tool,
} from './run-model-call';

const ORG = '55555555-5555-4555-8555-555555555555';

function makeOkResult(text = 'ok') {
  return {
    content: [{ type: 'text' as const, text }],
    finishReason: { unified: 'stop' as const, raw: undefined },
    usage: {
      inputTokens: { total: 10, noCache: 10, cacheRead: 0, cacheWrite: 0 },
      outputTokens: { total: 5, text: 5, reasoning: 0 },
    },
    warnings: [],
  };
}

function makePool(opts: {
  provider: string;
  defaultModel: string;
  enabledModels?: string[];
  binding?: {
    purpose: string;
    provider: string;
    credential_id: string | null;
    model_id: string;
    base_url: string | null;
    is_enabled: boolean;
  } | null;
  byokProviders?: string[];
  catalogo?: Array<Record<string, unknown>>;
}) {
  const inserts: Array<{ sql: string; params: unknown[] }> = [];
  const query = vi.fn(async (sql: string, params: unknown[] = []) => {
    if (sql.includes("settings->'llm'")) {
      return {
        rows: [
          {
            llm: {
              provider: opts.provider,
              default_model: opts.defaultModel,
              params: {},
              enabled_models: opts.enabledModels ?? [],
            },
          },
        ],
      };
    }
    if (sql.includes('from ai_purpose_bindings')) {
      return { rows: opts.binding ? [opts.binding] : [] };
    }
    if (sql.includes('from ai_provider_credentials')) {
      const requestedProvider = String(params[1] ?? '');
      if (opts.byokProviders?.includes(requestedProvider)) {
        return { rows: [{ id: `cred-${requestedProvider}`, api_key_encrypted: 'x', api_key_iv: 'y', api_key_tag: 'z' }] };
      }
      return { rows: [] };
    }
    if (sql.includes('from ai_models')) {
      return { rows: opts.catalogo ?? [] };
    }
    if (sql.includes('insert into llm_calls')) {
      inserts.push({ sql, params });
      return { rows: [{ id: 'call-1' }] };
    }
    return { rows: [] };
  });
  return { pool: { query } as never, inserts };
}

describe('normalizarModeloParaAgregador e escolherModeloDaReserva', () => {
  it('normaliza ids bare para openrouter/requesty e nunca devolve id sem prefixo de fabricante', () => {
    expect(normalizarModeloParaAgregador('openrouter', 'gpt-4o-mini')).toBe('openai/gpt-4o-mini');
    expect(normalizarModeloParaAgregador('openrouter', 'o3-mini')).toBe('openai/o3-mini');
    expect(normalizarModeloParaAgregador('openrouter', 'o4-mini')).toBe('openai/o4-mini');
    expect(normalizarModeloParaAgregador('openrouter', 'claude-sonnet-4-6')).toBe('anthropic/claude-sonnet-4-6');
    expect(normalizarModeloParaAgregador('openrouter', 'gemini-2.5-flash')).toBe('google/gemini-2.5-flash');
    expect(normalizarModeloParaAgregador('requesty', 'gpt-4o')).toBe('openai/gpt-4o');
    expect(normalizarModeloParaAgregador('openrouter', 'openai/gpt-4o')).toBe('openai/gpt-4o');
    expect(normalizarModeloParaAgregador('openrouter', 'modelo-proprietario-sem-barra')).toBeNull();
  });

  it('cai para openai/gpt-4o-mini no OpenRouter quando o modelo primário não tem fabricante conhecido', () => {
    const escolhido = escolherModeloDaReserva(
      { provider: 'openrouter', defaultModel: 'modelo-desconhecido', enabledModels: [] },
      'modelo-desconhecido',
    );
    expect(escolhido).toBe('openai/gpt-4o-mini');
  });

  it('respeita reserva.enabledModels ao escolher nextModel na cascata', () => {
    const escolhido = escolherModeloDaReserva(
      {
        provider: 'openrouter',
        defaultModel: 'gpt-4o',
        enabledModels: ['anthropic/claude-haiku-4.5'],
      },
      'gpt-4o',
    );
    expect(escolhido).toBe('anthropic/claude-haiku-4.5');

    const nenhumCompativel = escolherModeloDaReserva(
      {
        provider: 'anthropic',
        defaultModel: 'gpt-4o',
        enabledModels: ['gpt-4o'],
      },
      'gpt-4o',
    );
    expect(nenhumCompativel).toBeNull();
  });
});

describe('runModelCall — cascata multi-provedor, segurança de baseUrl e proteção de tool loop', () => {
  beforeEach(() => {
    esquecerCatalogoEconomico();
    lerLoginCodexMock.mockReset();
    renovarAssinaturaNoTurnoMock.mockReset();
    sincronizarAvisoMock.mockClear();
  });

  it('itera por múltiplos provedores de reserva na ordem openai → openrouter → anthropic → google quando o 1º fallback falha', async () => {
    const chamadas: Array<{ provider: string; modelId: string; apiKey: string; baseUrl?: string }> = [];
    const { pool } = makePool({ provider: 'openai', defaultModel: 'gpt-4o' });
    const makeFactory =
      (provider: string, comportamento: 'ok' | Error) =>
      (apiKey: string, modelId: string, baseUrl?: string) => {
        chamadas.push({ provider, modelId, apiKey, baseUrl });
        return {
          specificationVersion: 'v3',
          provider,
          modelId,
          doGenerate: async () => {
            if (comportamento instanceof Error) throw comportamento;
            return makeOkResult(`respondeu-${provider}`);
          },
        } as never;
      };

    const res = await runModelCall(
      pool,
      {
        openaiApiKey: 'sk-openai',
        openrouterApiKey: 'sk-openrouter',
        anthropicApiKey: 'sk-anthropic',
        cacheTtl: '1h',
      },
      { tenantId: ORG, purpose: 'agent_turn', messages: [{ role: 'user', content: 'oi' }] },
      {
        registry: {
          openai: makeFactory('openai', Object.assign(new Error('429 rate limit'), { statusCode: 429 })),
          openrouter: makeFactory('openrouter', Object.assign(new Error('503 overloaded'), { statusCode: 503 })),
          anthropic: makeFactory('anthropic', 'ok'),
        },
      },
    );

    expect(res.provider).toBe('anthropic');
    expect(res.result.text).toBe('respondeu-anthropic');
    expect(chamadas.map((c) => ({ provider: c.provider, modelId: c.modelId }))).toEqual([
      { provider: 'openai', modelId: 'gpt-4o' },
      { provider: 'openrouter', modelId: 'openai/gpt-4o' },
      { provider: 'anthropic', modelId: 'claude-sonnet-4-6' },
    ]);
  });

  it('NUNCA envia decisao.baseUrl do tenant junto com chave da instalação na reserva', async () => {
    const chamadas: Array<{ provider: string; apiKey: string; modelId: string; baseUrl: string | undefined }> = [];
    const { pool } = makePool({
      provider: 'openai',
      defaultModel: 'gpt-4o',
      byokProviders: ['openai'],
      binding: {
        purpose: 'agent_turn',
        provider: 'openai',
        credential_id: null,
        model_id: 'gpt-4o',
        base_url: 'https://gateway-do-tenant.exemplo/v1',
        is_enabled: true,
      },
    });
    const spyFactory =
      (provider: string, fail?: Error) =>
      (apiKey: string, modelId: string, baseUrl?: string) => {
        chamadas.push({ provider, apiKey, modelId, baseUrl });
        return {
          specificationVersion: 'v3',
          provider,
          modelId,
          doGenerate: async () => {
            if (fail) throw fail;
            return makeOkResult('ok-reserva');
          },
        } as never;
      };

    const res = await runModelCall(
      pool,
      {
        openrouterApiKey: 'sk-openrouter-instalacao',
        cacheTtl: '1h',
      },
      { tenantId: ORG, purpose: 'agent_turn', messages: [{ role: 'user', content: 'oi' }] },
      {
        registry: {
          openai: spyFactory('openai', Object.assign(new Error('502 bad gateway'), { statusCode: 502 })),
          openrouter: spyFactory('openrouter'),
        },
        agora: new Date('2026-11-01T00:00:00Z'),
      },
    );

    expect(res.provider).toBe('openrouter');
    expect(chamadas[0]).toMatchObject({
      provider: 'openai',
      apiKey: 'sk-empresa-byok',
      baseUrl: 'https://gateway-do-tenant.exemplo/v1',
    });
    expect(chamadas[1]).toEqual({
      provider: 'openrouter',
      apiKey: 'sk-openrouter-instalacao',
      modelId: 'openai/gpt-4o',
      baseUrl: undefined,
    });
  });

  it('NÃO faz failover nem reexecuta tools se maxSteps > 1 e já houve tool executada no passo anterior', async () => {
    const { pool } = makePool({ provider: 'openai', defaultModel: 'gpt-4o' });
    let enviosWhatsApp = 0;
    let openaiSteps = 0;
    const openrouterCalled = vi.fn();

    const tools = {
      send_message: tool({
        description: 'Envia mensagem',
        inputSchema: z.object({ body: z.string() }),
        execute: async () => {
          enviosWhatsApp += 1;
          return { ok: true };
        },
      }),
    };

    const registry = {
      openai: () =>
        ({
          specificationVersion: 'v3',
          provider: 'openai',
          modelId: 'gpt-4o',
          doGenerate: async () => {
            openaiSteps += 1;
            if (openaiSteps === 1) {
              return {
                content: [
                  {
                    type: 'tool-call' as const,
                    toolCallId: 'tc-1',
                    toolName: 'send_message',
                    input: JSON.stringify({ body: 'Olá!' }),
                  },
                ],
                finishReason: { unified: 'tool-calls' as const, raw: undefined },
                usage: {
                  inputTokens: { total: 10, noCache: 10, cacheRead: 0, cacheWrite: 0 },
                  outputTokens: { total: 5, text: 5, reasoning: 0 },
                },
                warnings: [],
              };
            }
            throw Object.assign(new Error('429 rate limit no passo 2'), { statusCode: 429 });
          },
        }) as never,
      openrouter: () => {
        openrouterCalled();
        return {
          specificationVersion: 'v3',
          provider: 'openrouter',
          modelId: 'openai/gpt-4o',
          doGenerate: async () => makeOkResult('nao-deveria-rodar'),
        } as never;
      },
    };

    await expect(
      runModelCall(
        pool,
        { openaiApiKey: 'sk-openai', openrouterApiKey: 'sk-openrouter', cacheTtl: '1h' },
        {
          tenantId: ORG,
          purpose: 'agent_turn',
          messages: [{ role: 'user', content: 'oi' }],
          tools,
          maxSteps: 4,
        },
        { registry },
      ),
    ).rejects.toThrow('429 rate limit no passo 2');

    expect(enviosWhatsApp).toBe(1);
    expect(openrouterCalled).not.toHaveBeenCalled();
  });

  it('elegibilidade da cascata: inclui 403 e erros de rede/timeout (http_status=null) em provedor normal', async () => {
    const errosElegiveis = [
      Object.assign(new Error('403 Forbidden'), { statusCode: 403 }),
      Object.assign(new Error('connect ECONNREFUSED 127.0.0.1:443'), { code: 'ECONNREFUSED' }),
      Object.assign(new Error('request timed out'), { name: 'TimeoutError' }),
    ];

    for (const erro of errosElegiveis) {
      const { pool } = makePool({ provider: 'openai', defaultModel: 'gpt-4o' });
      const res = await runModelCall(
        pool,
        { openaiApiKey: 'sk-openai', anthropicApiKey: 'sk-anthropic', cacheTtl: '1h' },
        { tenantId: ORG, purpose: 'agent_turn', messages: [{ role: 'user', content: 'oi' }] },
        {
          registry: {
            openai: () =>
              ({
                specificationVersion: 'v3',
                provider: 'openai',
                modelId: 'gpt-4o',
                doGenerate: async () => {
                  throw erro;
                },
              }) as never,
            anthropic: () =>
              ({
                specificationVersion: 'v3',
                provider: 'anthropic',
                modelId: 'claude-sonnet-4-6',
                doGenerate: async () => makeOkResult('salvo-pelo-fallback'),
              }) as never,
          },
        },
      );
      expect(res.provider).toBe('anthropic');
      expect(res.result.text).toBe('salvo-pelo-fallback');
    }
  });

  it('openai-assinatura NÃO cascateia em 404 ou 422 (erro_de_pedido) mesmo sem chave OpenAI de reserva', async () => {
    for (const statusCode of [404, 422]) {
      lerLoginCodexMock.mockResolvedValue({
        access_token: 'tok-assinatura',
        refresh_token: 'ref-assinatura',
        expires_at: Date.now() + 60_000,
      });
      const { pool } = makePool({ provider: 'openai-assinatura', defaultModel: 'gpt-5.6-luna' });
      const anthropicCalled = vi.fn();
      const err = Object.assign(new Error(`client error ${statusCode}`), { statusCode });

      await expect(
        runModelCall(
          pool,
          { anthropicApiKey: 'sk-anthropic', cacheTtl: '1h' },
          { tenantId: ORG, purpose: 'agent_turn', messages: [{ role: 'user', content: 'oi' }] },
          {
            registry: {
              'openai-assinatura': () =>
                ({
                  specificationVersion: 'v3',
                  provider: 'openai-assinatura',
                  modelId: 'gpt-5.6-luna',
                  doStream: async () => {
                    throw err;
                  },
                }) as never,
              anthropic: () => {
                anthropicCalled();
                return {
                  specificationVersion: 'v3',
                  provider: 'anthropic',
                  modelId: 'claude-sonnet-4-6',
                  doGenerate: async () => makeOkResult('nao-chamar'),
                } as never;
              },
            },
          },
        ),
      ).rejects.toThrow(`client error ${statusCode}`);

      expect(anthropicCalled).not.toHaveBeenCalled();
    }
  });

  it('NÃO roda decisao.reserva.modelId do primário contra outro provedor quando failover falha com 404', async () => {
    const chamadas: Array<{ provider: string; modelId: string }> = [];
    const { pool } = makePool({
      provider: 'anthropic',
      defaultModel: 'claude-sonnet-5',
      catalogo: [
        {
          provider: 'anthropic',
          model_id: 'claude-sonnet-5',
          input_price_per_million_cents: 200,
          output_price_per_million_cents: 1000,
          supports_tools: true,
          supports_embedding: false,
        },
        {
          provider: 'anthropic',
          model_id: 'claude-haiku-4-5',
          input_price_per_million_cents: 100,
          output_price_per_million_cents: 500,
          supports_tools: true,
          supports_embedding: false,
        },
      ],
    });

    await expect(
      runModelCall(
        pool,
        { anthropicApiKey: 'sk-anthropic', openaiApiKey: 'sk-openai', cacheTtl: '1h' },
        {
          tenantId: ORG,
          purpose: 'stage_classifier',
          model: 'claude-sonnet-5',
          llmOverride: { provider: 'anthropic', credentialId: null },
          messages: [{ role: 'user', content: 'oi' }],
        },
        {
          registry: {
            anthropic: (_k, modelId) => {
              chamadas.push({ provider: 'anthropic', modelId });
              return {
                specificationVersion: 'v3',
                provider: 'anthropic',
                modelId,
                doGenerate: async () => {
                  throw Object.assign(new Error('429 rate limit'), { statusCode: 429 });
                },
              } as never;
            },
            openai: (_k, modelId) => {
              chamadas.push({ provider: 'openai', modelId });
              return {
                specificationVersion: 'v3',
                provider: 'openai',
                modelId,
                doGenerate: async () => {
                  throw Object.assign(new Error(`model not found: ${modelId}`), { statusCode: 404 });
                },
              } as never;
            },
          },
        },
      ),
    ).rejects.toThrow('model not found');

    // OpenAI só foi tentado com gpt-4o-mini — NUNCA com claude-sonnet-5 (decisao.reserva do primário)!
    expect(chamadas).toEqual([
      { provider: 'anthropic', modelId: 'claude-haiku-4-5' },
      { provider: 'openai', modelId: 'gpt-4o-mini' },
    ]);
  });
});
