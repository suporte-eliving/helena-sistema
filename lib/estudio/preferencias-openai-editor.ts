export type AutenticacaoOpenAiEditor = "subscription" | "api_key";

export interface SelecaoOpenAiEditor {
  authKind: AutenticacaoOpenAiEditor;
  model: string | null;
  explicit: boolean;
  modelAvailable: boolean;
}

export const CHAVE_PREFERENCIA_OPENAI_EDITOR = "estudio_openai_editor";

function objeto(valor: unknown): Record<string, unknown> {
  return valor && typeof valor === "object" && !Array.isArray(valor)
    ? (valor as Record<string, unknown>)
    : {};
}

/** Only conversation/reasoning families usable by the editor's tools runtime. */
export function modelosOpenAiCompativeisComEditor(modelos: unknown): string[] {
  if (!Array.isArray(modelos)) return [];
  return [...new Set(modelos.flatMap((valor): string[] => {
    if (typeof valor !== "string") return [];
    const id = valor.trim();
    if (!/^(?:gpt-[456](?:[.-]|$)|o[134](?:[.-]|$))/.test(id)) return [];
    if (/(?:audio|realtime|transcrib|tts|embedding|image|search|deep-research|moderation|instruct)/i.test(id)) return [];
    if (/^o1-(?:mini|preview)(?:-|$)/.test(id)) return [];
    return [id];
  }))];
}

export function resolverSelecaoOpenAiEditor(params: {
  settings: unknown;
  assinaturaConfigurada: boolean;
  apiConfigurada: boolean;
  connections: readonly {
    authKind: AutenticacaoOpenAiEditor;
    models: readonly string[];
    preferredModel: string | null;
  }[];
}): { selection: SelecaoOpenAiEditor; invalidPreference: boolean } {
  const settings = objeto(params.settings);
  const explicit = Object.hasOwn(settings, CHAVE_PREFERENCIA_OPENAI_EDITOR);
  const preferencia = objeto(settings[CHAVE_PREFERENCIA_OPENAI_EDITOR]);
  const authValida = preferencia.auth_kind === "subscription" || preferencia.auth_kind === "api_key";
  const modeloValido = typeof preferencia.model === "string" && preferencia.model.trim().length > 0 && preferencia.model.length <= 200;
  const invalidPreference = explicit && (!authValida || !modeloValido);
  // Existing API-only installations retain their mode. An unavailable or
  // historical subscription never silently switches the bill to an API key.
  const authKind: AutenticacaoOpenAiEditor = explicit
    ? authValida ? preferencia.auth_kind as AutenticacaoOpenAiEditor : "subscription"
    : params.assinaturaConfigurada || !params.apiConfigurada ? "subscription" : "api_key";
  const connection = params.connections.find((item) => item.authKind === authKind);
  const model = explicit
    ? modeloValido ? (preferencia.model as string).trim() : null
    : connection?.preferredModel ?? null;
  return {
    selection: {
      authKind, model, explicit,
      modelAvailable: !invalidPreference && Boolean(model && connection?.models.includes(model)),
    },
    invalidPreference,
  };
}
