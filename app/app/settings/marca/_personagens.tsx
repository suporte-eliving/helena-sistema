"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { toast } from "sonner";

import { showApiError } from "@/components/feedback/ApiErrorToast";
import { Button } from "@/components/ui/button";
import { useT } from "@/hooks/i18n/useT";
import { apiClient } from "@/lib/api/client";
import type { PersonagemMarcaRegistro } from "@/lib/branding/dossie";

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

export function AbaPersonagensDaMarca() {
  const t = useT();
  const qc = useQueryClient();

  const consulta = useQuery({
    queryKey: ["marca", "personagens"],
    queryFn: async () =>
      (await apiClient.get<{ data: RespostaPersonagens }>("/api/v1/marca/personagens")).data,
  });

  const [code, setCode] = useState("");
  const [name, setName] = useState("");
  const [roleTitle, setRoleTitle] = useState("");
  const [pillar, setPillar] = useState("");
  const [toneVoice, setToneVoice] = useState("");
  const [catchphrasesRaw, setCatchphrasesRaw] = useState("");
  const [forbiddenRaw, setForbiddenRaw] = useState("");
  const [discourseRules, setDiscourseRules] = useState("");
  const [agentId, setAgentId] = useState("");

  const recarregar = () => {
    void qc.invalidateQueries({ queryKey: ["marca", "personagens"] });
  };

  const semear = useMutation({
    mutationFn: () => apiClient.post("/api/v1/marca/personagens", { seed_dec023: true }),
    onSuccess: () => {
      recarregar();
      toast.success(
        textoGenericoPersonagens(t("Os 4 personagens oficiais DEC-023 foram carregados.")),
      );
    },
    onError: showApiError,
  });

  const criar = useMutation({
    mutationFn: () =>
      apiClient.post("/api/v1/marca/personagens", {
        code: code.trim().toUpperCase(),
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
        agent_id: agentId || null,
        is_active: true,
      }),
    onSuccess: () => {
      recarregar();
      setCode("");
      setName("");
      setRoleTitle("");
      setPillar("");
      setToneVoice("");
      setCatchphrasesRaw("");
      setForbiddenRaw("");
      setDiscourseRules("");
      setAgentId("");
      toast.success(t("Personagem salvo."));
    },
    onError: showApiError,
  });

  const atualizarVinculo = useMutation({
    mutationFn: ({ id, novoAgente, ativo }: { id: string; novoAgente: string | null; ativo: boolean }) =>
      apiClient.patch(`/api/v1/marca/personagens/${id}`, {
        agent_id: novoAgente,
        is_active: ativo,
      }),
    onSuccess: () => {
      recarregar();
      toast.success(t("Vínculo do personagem atualizado."));
    },
    onError: showApiError,
  });

  const remover = useMutation({
    mutationFn: (id: string) => apiClient.delete(`/api/v1/marca/personagens/${id}`),
    onSuccess: () => {
      recarregar();
      toast.success(t("Personagem removido."));
    },
    onError: showApiError,
  });

  const lista = consulta.data?.items ?? [];
  const agentes = consulta.data?.agents ?? [];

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
        <Button
          type="button"
          variant="outline"
          size="sm"
          disabled={semear.isPending}
          onClick={() => semear.mutate()}
          data-testid="btn-seed-dec023"
        >
          {textoGenericoPersonagens(t("Carregar 4 personagens DEC-023"))}
        </Button>
      </section>

      {lista.length === 0 ? (
        <p className="rounded-lg border border-dashed border-border p-6 text-center text-sm text-text-muted">
          {textoGenericoPersonagens(
            t("Nenhum personagem cadastrado ainda. Clique em Carregar 4 personagens DEC-023 ou cadastre abaixo."),
          )}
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
                    value={p.agent_id ?? ""}
                    onChange={(e) =>
                      atualizarVinculo.mutate({
                        id: p.id,
                        novoAgente: e.target.value || null,
                        ativo: p.is_active,
                      })
                    }
                    className="rounded-md border border-border bg-surface p-2 text-xs text-text focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring"
                  >
                    <option value="">{t("Sem vínculo direto")}</option>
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
                    onClick={() =>
                      atualizarVinculo.mutate({
                        id: p.id,
                        novoAgente: p.agent_id ?? null,
                        ativo: !p.is_active,
                      })
                    }
                  >
                    {p.is_active ? t("Pausar personagem") : t("Ativar personagem")}
                  </Button>
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    onClick={() => remover.mutate(p.id)}
                  >
                    {t("Remover")}
                  </Button>
                </div>
              </div>
            </article>
          ))}
        </div>
      )}

      <form
        onSubmit={(e) => {
          e.preventDefault();
          criar.mutate();
        }}
        className="grid gap-3 rounded-lg border border-border bg-surface-elevated p-4 md:grid-cols-2"
      >
        <h3 className="text-sm font-semibold md:col-span-2">{t("Novo ou atualizar personagem")}</h3>
        <label className="flex flex-col gap-1 text-xs text-text-muted">
          {t("Código único")}
          <input
            type="text"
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
        <div className="md:col-span-2">
          <Button type="submit" disabled={criar.isPending}>
            {t("Salvar personagem")}
          </Button>
        </div>
      </form>
    </div>
  );
}

