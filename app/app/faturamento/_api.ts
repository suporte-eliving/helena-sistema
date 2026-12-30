import { apiClient, type RequestOpts } from "@/lib/api/client";
import { HEADER_ORG_DA_ABA } from "@/lib/auth/org-da-aba";

// Dados financeiros pertencem à empresa que renderizou a página. Outra aba pode
// trocar a empresa do cookie entre a renderização, a leitura e a gravação.
export function apiDoFaturamento(orgId?: string): typeof apiClient {
  if (!orgId) return apiClient;
  const contexto = (opts?: RequestOpts): RequestOpts => ({
    ...opts,
    headers: { ...opts?.headers, [HEADER_ORG_DA_ABA]: orgId },
  });
  return {
    get<T>(path: string, opts?: RequestOpts) {
      return apiClient.get<T>(path, contexto(opts));
    },
    post<T>(path: string, body: unknown, opts?: RequestOpts) {
      return apiClient.post<T>(path, body, contexto(opts));
    },
    patch<T>(path: string, body: unknown, opts?: RequestOpts) {
      return apiClient.patch<T>(path, body, contexto(opts));
    },
    put<T>(path: string, body: unknown, opts?: RequestOpts) {
      return apiClient.put<T>(path, body, contexto(opts));
    },
    delete<T>(path: string, body?: unknown, opts?: RequestOpts) {
      return apiClient.delete<T>(path, body, contexto(opts));
    },
  };
}
