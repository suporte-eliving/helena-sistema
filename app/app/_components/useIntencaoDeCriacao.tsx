"use client";

import { useState, useSyncExternalStore } from "react";

import { showApiError } from "@/components/feedback/ApiErrorToast";
import { Button } from "@/components/ui/button";
import { useAuth } from "@/hooks/auth/AuthProvider";
import { useT } from "@/hooks/i18n/useT";
import { type Acao, AVISO_DE_CRIACAO_INCERTA, chaveNaAba, IntencoesDaAba, type Registro, reutilizavel } from "@/lib/api/intencao-de-criacao";
import { ApiError } from "@/lib/api/types";

const aba = new IntencoesDaAba();
const servidor = () => null;

export function resultadoDaRecusaHttp(status: number, codigo: unknown) {
  if (status === 409) {
    // Sem corpo ou código, não sabemos se a gravação já começou. O cliente
    // HTTP sintetiza unknown_error quando o servidor não devolve um código.
    if (typeof codigo !== "string" || !codigo.trim() || codigo === "unknown_error" ||
        codigo === "idempotency_in_progress") return "incerta";
    if (codigo === "idempotency_conflict") return "conflito";
  }
  return status >= 400 && status < 500 && status !== 408 ? "recusa" : "incerta";
}

export function resultadoDaFalha(erro: unknown) {
  return erro instanceof ApiError ? resultadoDaRecusaHttp(erro.status, erro.code) : "incerta";
}

export function avisarFalhaDeCriacao(erro: unknown) {
  if (resultadoDaFalha(erro) === "recusa") {
    showApiError(erro);
    return;
  }
  showApiError(erro, AVISO_DE_CRIACAO_INCERTA);
}

export function useIntencaoDeCriacao(acao: Acao, alvo: string) {
  const { user, activeOrg } = useAuth();
  const chave = user?.id && activeOrg?.orgId && alvo ? chaveNaAba(user.id, activeOrg.orgId, acao, alvo) : "";
  const pendente = useSyncExternalStore(aba.assinar, () => chave ? aba.ler(chave) : null, servidor);
  const [autorizado, autorizar] = useState<Registro | null>(null);
  const parado = pendente !== null && pendente.estado !== "em_curso";
  const conferido = parado && pendente === autorizado;
  const conferir = parado && !conferido;
  const novaObrigatoria = conferido && !reutilizavel(pendente);
  return {
    orgId: activeOrg?.orgId,
    comPendencia: pendente !== null,
    conferir,
    conferido,
    novaObrigatoria,
    bloqueado: !chave || conferir || novaObrigatoria || pendente?.estado === "em_curso",
    fila: pendente?.estado === "fila",
    volatil: !!chave && aba.semArmazenamento(chave),
    confirmar: () => { if (parado) autorizar(pendente); },
    nova: () => {
      if (conferido) aba.descartar(chave, pendente);
      autorizar(null);
    },
    iniciar: () => {
      if (!chave) return null;
      return aba.iniciar(chave, conferido ? autorizado : null);
    },
  };
}

export function AvisoDaIntencao({ controle }: { controle: ReturnType<typeof useIntencaoDeCriacao> }) {
  const t = useT();
  return (
    <>
      {controle.volatil ? (
        <p role="status" className="col-span-full text-sm text-muted-foreground">
          {t("O navegador não permitiu salvar a pendência. Não recarregue a página até conferir o resultado.")}
        </p>
      ) : null}
      {controle.conferido ? (
        <div role="status" className="col-span-full flex flex-wrap items-center gap-2 text-sm text-muted-foreground">
          {controle.novaObrigatoria
            ? t("O pedido anterior não pode ser retomado. Só inicie outro se for uma nova operação.")
            : t("Ao tentar novamente, use os mesmos dados do pedido anterior.")}
          <Button type="button" variant="outline" onClick={controle.nova}>
            {t("Iniciar nova operação")}
          </Button>
        </div>
      ) : null}
    </>
  );
}
