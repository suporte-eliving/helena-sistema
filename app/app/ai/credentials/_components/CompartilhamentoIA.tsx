"use client";
import { useState, useTransition } from "react";
import { salvarCompartilhamentoIA } from "@/app/actions/settings/compartilhamentoIA";
import { irAoDesafioDeMfa } from "@/lib/auth/ir-ao-desafio-de-mfa";
import { useT } from "@/hooks/i18n/useT";
import type { PoliticaCompartilhamento } from "@/lib/ai/credenciais/compartilhamento";

export function CompartilhamentoIA({
  initial,
  revisao,
  pendente,
  credentials,
  organizations,
}: {
  initial: PoliticaCompartilhamento;
  revisao: string | null;
  pendente: boolean;
  credentials: { id: string; label: string; orgId: string }[];
  organizations: { id: string; name: string }[];
}) {
  const t = useT();
  const [policy, setPolicy] = useState(initial),
    [pending, start] = useTransition(),
    [message, setMessage] = useState("");
  const [versao, setVersao] = useState(revisao);
  const origem = credentials.find((c) => c.id === policy.credentialId)?.orgId;
  const destinos = organizations.filter((o) => o.id !== origem);
  const selecaoValida = policy.mode === "off" || (
    Boolean(origem) && policy.organizationIds.length > 0 &&
    policy.organizationIds.every((id) => destinos.some((o) => o.id === id))
  );
  return (
    <section className="space-y-4 rounded-xl border border-border bg-card p-5">
      <h2 className="font-semibold">{t("Conexão de IA compartilhada entre empresas")}</h2>
      <p className="text-sm text-muted-foreground">
        {t(
          "A conexão própria tem prioridade. A reserva usa o cofre da empresa de origem sem copiar a chave.",
        )}
      </p>
      {pendente && (
        <p role="alert" className="rounded-lg bg-warning-bg p-3 text-sm text-warning-fg">
          {t("Compartilhamento pendente de revisão. O acesso geral está suspenso. Escolha uma conexão e marque cada empresa autorizada ou salve como desativado.")}
        </p>
      )}
      <label className="block text-sm">
        {t("Conexão a compartilhar")}
        <select
          aria-label={t("Conexão a compartilhar")}
          className="mt-1 block w-full rounded-md border bg-background p-2"
          value={policy.credentialId ?? ""}
          disabled={pending}
          onChange={(e) => setPolicy({
            mode: e.target.value ? "selected" : "off",
            credentialId: e.target.value || null,
            organizationIds: [],
          })}
        >
          <option value="">{t("Selecione assinatura ChatGPT ou API paga")}</option>
          {credentials.map((c) => (
            <option key={c.id} value={c.id}>
              {c.label}
            </option>
          ))}
        </select>
      </label>
      <label className="block text-sm">
        {t("Disponível para")}
        <select
          aria-label={t("Disponível para")}
          className="mt-1 block w-full rounded-md border bg-background p-2"
          value={policy.mode}
          disabled={pending}
          onChange={(e) => setPolicy({
            mode: e.target.value === "selected" ? "selected" : "off",
            credentialId: null,
            organizationIds: [],
          })}
        >
          <option value="off">{t("Desativado")}</option>
          <option value="selected">{t("Somente empresas selecionadas")}</option>
        </select>
      </label>
      {policy.mode === "selected" && (
        <fieldset disabled={pending || !origem} className="flex flex-wrap gap-4">
          <legend className="mb-2 text-sm">{t("Empresas autorizadas")}</legend>
          {destinos.map((o) => (
            <label key={o.id} className="flex items-center gap-2 text-sm">
              <input
                type="checkbox"
                checked={policy.organizationIds.includes(o.id)}
                onChange={(e) =>
                  setPolicy({
                    ...policy,
                    organizationIds: e.target.checked
                      ? [...policy.organizationIds, o.id]
                      : policy.organizationIds.filter((id) => id !== o.id),
                  })
                }
              />
              {o.name}
            </label>
          ))}
        </fieldset>
      )}
      {!selecaoValida && (
        <p role="status">{t("Selecione uma conexão ativa e pelo menos uma empresa. Para refazer a lista, desative a seleção e escolha a conexão de novo.")}</p>
      )}
      <p className="text-xs text-muted-foreground">
        {t(
          "A assinatura mantém a mesma cota. A troca da conta principal também afeta as empresas autorizadas. Na API paga, o consumo é cobrado na conta de origem. Verifique as permissões do plano antes de compartilhar.",
        )}
      </p>
      <button
        type="button"
        disabled={pending || !selecaoValida}
        className="rounded-md bg-primary px-4 py-2 text-sm text-primary-foreground disabled:opacity-50"
        onClick={() =>
          start(async () => {
            setMessage("");
            try {
              const r = await salvarCompartilhamentoIA({ policy, revisao: versao });
              if (r.ok) {
                setVersao(r.revisao);
                setMessage(t("Compartilhamento salvo."));
              } else if (r.error === "mfa_required") {
                irAoDesafioDeMfa();
              } else if (r.error === "forbidden_scope") {
                setMessage(t("Somente o administrador da instalação com acesso de escrita pode configurar."));
              } else {
                setMessage(t("Não foi possível salvar. Atualize a página e confira a conexão e as empresas ativas."));
              }
            } catch {
              setMessage(t("Não foi possível confirmar a gravação. Recarregue a página antes de tentar novamente."));
            }
          })
        }
      >
        {pending ? t("Salvando…") : t("Salvar compartilhamento")}
      </button>
      {message && (
        <p role="status" className="text-sm">
          {message}
        </p>
      )}
    </section>
  );
}
