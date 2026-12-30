"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { toast } from "sonner";

import { showApiError } from "@/components/feedback/ApiErrorToast";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { useT } from "@/hooks/i18n/useT";
import { apiClient } from "@/lib/api/client";
import { PERSONAGENS_DEC023_PADRAO, type PersonagemMarcaRegistro } from "@/lib/branding/dossie";

type AgenteResumo = { id: string; name: string };

type RespostaPersonagens = {
  items: PersonagemMarcaRegistro[];
  agents: AgenteResumo[];
};

function textoGenericoPersonagens(traduzido: string): string {
  return traduzido
    .replace(/\s*\(DEC-023\)/gi, "")
    .replace(/\s+DEC-023/gi, "")
    .replace(/SIRLENE/g, "ESPECIALISTA");
}

export function AbaPersonagensDaMarca({ orgId }: { orgId: string }) {
  const t = useT();
  const qc = useQueryClient();

  const consulta = useQuery({
    queryKey: ["marca", "personagens", orgId],
    queryFn: async () =>
      (await apiClient.get<{ data: RespostaPersonagens }>("/api/v1/marca/personagens")).data,
  });

  const [emEdicao, setEmEdicao] = useState<string | null>(null);
  const [code, setCode] = useState("");
  const [name, setName] = useState("");
  const [roleTitle, setRoleTitle] = useState("");
  const [pillar, setPillar] = useState("");
  const [toneVoice, setToneVoice] = useState("");
  const [catchphrasesRaw, setCatchphrasesRaw] = useState("");
  const [forbiddenRaw, setForbiddenRaw] = useState("");
  const [discourseRules, setDiscourseRules] = useState("");
  const [agentId, setAgentId] = useState("");

  function preencher(p?: PersonagemMarcaRegistro) {
    setEmEdicao(p?.id ?? null);
    setCode(p?.code ?? "");
    setName(p?.name ?? "");
    setRoleTitle(p?.role_title ?? "");
    setPillar(p?.pillar ?? "");
    setToneVoice(p?.tone_voice ?? "");
    setCatchphrasesRaw(p?.catchphrases.join(" | ") ?? "");
    setForbiddenRaw(p?.forbidden_terms.join(", ") ?? "");
    setDiscourseRules(p?.discourse_rules ?? "");
    setAgentId("");
  }

  const recarregar = () => {
    void qc.invalidateQueries({ queryKey: ["marca", "personagens", orgId] });
  };

  const semear = useMutation({
    mutationFn: (codes: string[]) =>
      apiClient.post<{ data: { items: PersonagemMarcaRegistro[] } }>("/api/v1/marca/personagens", {
        seed_dec023: true,
        codes,
      }),
    onSuccess: ({ data }) => {
      recarregar();
      if (data.items.length === 0) {
        toast.success(t("Todos os personagens do modelo já existem."));
        return;
      }
      toast.success([t("Personagens adicionados"), data.items.length].join(" · "));
    },
    onError: showApiError,
  });

  const salvar = useMutation({
    mutationFn: () => {
      const conteudo = {
        name: name.trim(),
        role_title: roleTitle.trim(),
        pillar: pillar.trim(),
        tone_voice: toneVoice.trim(),
        catchphrases: catchphrasesRaw
          .split("|")
          .map((s) => s.trim())
          .filter(Boolean),
        forbidden_terms: forbiddenRaw
          .split(",")
          .map((s) => s.trim())
          .filter(Boolean),
        discourse_rules: discourseRules.trim() || null,
      };
      if (emEdicao) {
        // A pausa e o vínculo têm controles próprios, independentes desta edição.
        return apiClient.patch("/api/v1/marca/personagens/" + emEdicao, conteudo);
      }
      return apiClient.post("/api/v1/marca/personagens", {
        ...conteudo,
        code: code.trim().toUpperCase(),
        agent_id: agentId || null,
      });
    },
    onSuccess: () => {
      recarregar();
      preencher();
      toast.success(t("Personagem salvo."));
    },
    onError: showApiError,
  });

  const atualizarVinculo = useMutation({
    mutationFn: ({ id, alteracao }: { id: string; alteracao: { agent_id: string | null } | { is_active: boolean } }) =>
      apiClient.patch("/api/v1/marca/personagens/" + id, alteracao),
    onSuccess: () => {
      recarregar();
      toast.success(t("Vínculo do personagem atualizado."));
    },
    onError: showApiError,
  });

  const remover = useMutation({
    mutationFn: (id: string) => apiClient.delete(`/api/v1/marca/personagens/${id}`),
    onSuccess: (_, id) => {
      if (id === emEdicao) preencher();
      recarregar();
      toast.success(t("Personagem removido."));
    },
    onError: showApiError,
  });

  const lista = consulta.data?.items ?? [];
  const agentes = consulta.data?.agents ?? [];
  const cadastrados = new Set(lista.map((p) => p.code.toUpperCase()));
  const novos = PERSONAGENS_DEC023_PADRAO.filter((p) => !cadastrados.has(p.code));
  const ocupada = !consulta.data || consulta.isFetching || consulta.isError ||
    semear.isPending || salvar.isPending || atualizarVinculo.isPending || remover.isPending;

  const repetido = !emEdicao && cadastrados.has(code.trim().toUpperCase());
  const formularioOcupado = Boolean(emEdicao || code || name || roleTitle || pillar || toneVoice ||
    catchphrasesRaw || forbiddenRaw || discourseRules || agentId);

  return (
    <div className="flex max-w-4xl flex-col gap-6" data-testid="aba-personagens-marca">
      <section className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-border bg-surface-elevated p-4">
        <div>
          <h2 className="text-base font-semibold">
            {textoGenericoPersonagens(t("Personagens e Pilares de Atendimento (DEC-023)"))}
          </h2>
          <p className="text-xs text-text-muted">
            {t("Vincule cada personagem a um Agente de IA publicado para que ele assuma automaticamente sua voz, bordões e limites.")}
          </p>
        </div>
        <AlertDialog>
          <AlertDialogTrigger asChild>
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={ocupada}
              data-testid="btn-seed-dec023"
            >
              {t("Ver personagens de exemplo")}
            </Button>
          </AlertDialogTrigger>
          <AlertDialogContent>
            <AlertDialogHeader>
              <AlertDialogTitle>{t("Personagens de exemplo da eLiving")}</AlertDialogTitle>
              <AlertDialogDescription>
                {t("Os novos personagens serão criados sem agente vinculado. Os personagens existentes, seus vínculos e suas pausas serão preservados.")}
              </AlertDialogDescription>
            </AlertDialogHeader>
            <ul className="divide-y divide-border text-sm">
              {PERSONAGENS_DEC023_PADRAO.map((p) => (
                <li key={p.code} className="flex items-center justify-between gap-3 py-2">
                  <span>{p.name}</span>
                  <span className="text-xs text-text-muted">
                    {cadastrados.has(p.code) ? t("Manter cadastro atual") : t("Adicionar")}
                  </span>
                </li>
              ))}
            </ul>
            <AlertDialogFooter>
              <AlertDialogCancel>{t("Cancelar")}</AlertDialogCancel>
              <AlertDialogAction
                disabled={ocupada || novos.length === 0}
                onClick={() => semear.mutate(novos.map((p) => p.code))}
              >
                {t("Adicionar novos")} ({novos.length})
              </AlertDialogAction>
            </AlertDialogFooter>
          </AlertDialogContent>
        </AlertDialog>
      </section>

      {consulta.isError ? (
        <div role="alert" className="flex items-center gap-3 text-sm">
          {t("Não foi possível conferir os personagens desta empresa.")}
          <Button type="button" variant="outline" size="sm" onClick={() => void consulta.refetch()}>
            {t("Tentar novamente")}
          </Button>
        </div>
      ) : consulta.isPending ? (
        <p role="status" className="text-sm text-text-muted">{t("Carregando...")}</p>
      ) : lista.length === 0 ? (
        <p className="rounded-lg border border-dashed border-border p-6 text-center text-sm text-text-muted">
          {t("Cadastre seu primeiro personagem ou veja os exemplos disponíveis.")}
        </p>
      ) : (
        <div className="grid gap-4 md:grid-cols-2">
          {lista.map((p) => (
            <article
              key={p.id}
              className="flex flex-col justify-between gap-3 rounded-lg border border-border bg-surface-elevated p-4"
            >
              <div className="flex flex-col gap-1.5">
                <div className="flex items-center justify-between gap-2">
                  <span className="rounded-sm bg-surface px-2 py-0.5 font-mono text-xs text-text-muted">
                    {p.code}
                  </span>
                  <span
                    className={`rounded-full px-2.5 py-0.5 text-xs font-medium ${
                      p.is_active
                        ? "bg-success-bg text-success-fg"
                        : "bg-surface text-text-muted"
                    }`}
                  >
                    {p.is_active ? t("Ativo") : t("Pausado")}
                  </span>
                </div>
                <h3 className="text-base font-semibold">{p.name}</h3>
                <p className="text-xs font-medium text-accent">{p.role_title}</p>
                <p className="text-xs text-text-muted">
                  <strong>{t("Pilar")}:</strong> {p.pillar}
                </p>
                <p className="text-xs text-text-muted">{p.tone_voice}</p>
              </div>

              <div className="flex flex-col gap-2 border-t border-border pt-3">
                <label className="flex flex-col gap-1 text-xs text-text-muted">
                  {t("Agente de IA vinculado")}
                  <select
                    disabled={ocupada}
                    value={p.agent_id ?? ""}
                    onChange={(e) =>
                      atualizarVinculo.mutate({
                        id: p.id,
                        alteracao: { agent_id: e.target.value || null },
                      })
                    }
                    className="rounded-md border border-border bg-surface p-2 text-xs text-text focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring"
                  >
                    <option value="">{t("Sem vínculo direto")}</option>
                    {p.agent_id && !agentes.some((ag) => ag.id === p.agent_id) && (
                      <option value={p.agent_id} disabled>{t("Agente indisponível")}</option>
                    )}
                    {agentes.map((ag) => (
                      <option key={ag.id} value={ag.id}>
                        {ag.name}
                      </option>
                    ))}
                  </select>
                </label>

                <div className="flex items-center justify-between gap-2">
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    disabled={ocupada || formularioOcupado}
                    onClick={() => {
                      preencher(p);
                      document.getElementById("nome-personagem")?.focus();
                    }}
                  >
                    {t("Editar")}
                  </Button>
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    disabled={ocupada}
                    onClick={() =>
                      atualizarVinculo.mutate({
                        id: p.id,
                        alteracao: { is_active: !p.is_active },
                      })
                    }
                  >
                    {p.is_active ? t("Pausar personagem") : t("Ativar personagem")}
                  </Button>
                  <AlertDialog>
                    <AlertDialogTrigger asChild>
                      <Button type="button" variant="ghost" size="sm" disabled={ocupada || p.id === emEdicao}>
                        {t("Remover")}
                      </Button>
                    </AlertDialogTrigger>
                    <AlertDialogContent>
                      <AlertDialogHeader>
                        <AlertDialogTitle>{t("Remover personagem?")}</AlertDialogTitle>
                        <AlertDialogDescription>
                          {p.name} · {p.code} — {t("O vínculo com o agente também será removido.")}
                        </AlertDialogDescription>
                      </AlertDialogHeader>
                      <AlertDialogFooter>
                        <AlertDialogCancel>{t("Cancelar")}</AlertDialogCancel>
                        <AlertDialogAction
                          disabled={ocupada || p.id === emEdicao}
                          onClick={() => remover.mutate(p.id)}
                        >
                          {t("Remover")}
                        </AlertDialogAction>
                      </AlertDialogFooter>
                    </AlertDialogContent>
                  </AlertDialog>
                </div>
              </div>
            </article>
          ))}
        </div>
      )}

      <form
        onSubmit={(e) => {
          e.preventDefault();
          if (!ocupada && !repetido) salvar.mutate();
        }}
        className="grid gap-3 rounded-lg border border-border bg-surface-elevated p-4 md:grid-cols-2"
      >
        <h3 className="text-sm font-semibold md:col-span-2">{emEdicao ? t("Editar personagem") : t("Novo personagem")}</h3>
        <label className="flex flex-col gap-1 text-xs text-text-muted">
          {t("Código único")}
          <input
            type="text"
            readOnly={Boolean(emEdicao)}
            value={code}
            onChange={(e) => setCode(e.target.value)}
            placeholder={textoGenericoPersonagens(t("Ex.: SIRLENE"))}
            required
            className="rounded-md border border-border bg-surface p-2 text-sm text-text focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring"
          />
        </label>
        <label className="flex flex-col gap-1 text-xs text-text-muted">
          {t("Nome do personagem")}
          <input
            type="text"
            id="nome-personagem"
            value={name}
            onChange={(e) => setName(e.target.value)}
            required
            className="rounded-md border border-border bg-surface p-2 text-sm text-text focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring"
          />
        </label>
        <label className="flex flex-col gap-1 text-xs text-text-muted">
          {t("Papel / especialidade")}
          <input
            type="text"
            value={roleTitle}
            onChange={(e) => setRoleTitle(e.target.value)}
            required
            className="rounded-md border border-border bg-surface p-2 text-sm text-text focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring"
          />
        </label>
        <label className="flex flex-col gap-1 text-xs text-text-muted">
          {t("Pilar de atuação")}
          <input
            type="text"
            value={pillar}
            onChange={(e) => setPillar(e.target.value)}
            required
            className="rounded-md border border-border bg-surface p-2 text-sm text-text focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring"
          />
        </label>
        <label className="flex flex-col gap-1 text-xs text-text-muted md:col-span-2">
          {t("Tom de voz detalhado")}
          <textarea
            rows={2}
            value={toneVoice}
            onChange={(e) => setToneVoice(e.target.value)}
            required
            className="rounded-md border border-border bg-surface p-2 text-sm text-text focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring"
          />
        </label>
        <label className="flex flex-col gap-1 text-xs text-text-muted">
          {t("Expressões naturais (separadas por |)")}
          <input
            type="text"
            value={catchphrasesRaw}
            onChange={(e) => setCatchphrasesRaw(e.target.value)}
            className="rounded-md border border-border bg-surface p-2 text-sm text-text focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring"
          />
        </label>
        <label className="flex flex-col gap-1 text-xs text-text-muted">
          {t("Termos proibidos (separados por vírgula)")}
          <input
            type="text"
            value={forbiddenRaw}
            onChange={(e) => setForbiddenRaw(e.target.value)}
            className="rounded-md border border-border bg-surface p-2 text-sm text-text focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring"
          />
        </label>
        <label className="flex flex-col gap-1 text-xs text-text-muted">
          {t("Regras de condução")}
          <input
            type="text"
            value={discourseRules}
            onChange={(e) => setDiscourseRules(e.target.value)}
            className="rounded-md border border-border bg-surface p-2 text-sm text-text focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring"
          />
        </label>
        {!emEdicao && (
          <label className="flex flex-col gap-1 text-xs text-text-muted">
            {t("Agente de IA vinculado")}
            <select
              value={agentId}
              onChange={(e) => setAgentId(e.target.value)}
              className="rounded-md border border-border bg-surface p-2 text-sm text-text focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring"
            >
              <option value="">{t("Sem vínculo direto")}</option>
              {agentes.map((ag) => (
                <option key={ag.id} value={ag.id}>
                  {ag.name}
                </option>
              ))}
            </select>
          </label>
        )}
        {repetido && (
          <p className="text-sm text-error md:col-span-2" role="alert">
            {t("Este código já existe. Para alterar o cadastro, cancele e use Editar.")}
          </p>
        )}
        <div className="flex gap-2 md:col-span-2">
          <Button type="submit" disabled={ocupada || repetido}>
            {t("Salvar personagem")}
          </Button>
          {formularioOcupado && (
            <Button type="button" variant="outline" disabled={salvar.isPending} onClick={() => preencher()}>
              {t("Cancelar")}
            </Button>
          )}
        </div>
      </form>
    </div>
  );
}

