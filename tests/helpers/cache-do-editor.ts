import { QueryClient } from "@tanstack/react-query";

import { followupFlowsListQueryKey } from "@/hooks/followup/useFollowupFlows";

// Cada montagem tem seus próprios catálogos de modelos, ferramentas e roteiros.
// O editor não precisa consultar a instalação de quem executa o teste.
export function cacheDoEditor() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  qc.setQueryData(["ai", "providers", "anthropic", "models"], [{
    provider: "anthropic",
    model_id: "claude-sonnet-5",
    display_name: "Claude Sonnet 5",
    context_window: null,
    is_default_for_provider: true,
  }]);
  qc.setQueryData(["mcp", "tools"], { tools: [], desligadas: [] });
  qc.setQueryDefaults(followupFlowsListQueryKey, { staleTime: Infinity });
  qc.setQueryData(followupFlowsListQueryKey, []);
  return qc;
}
