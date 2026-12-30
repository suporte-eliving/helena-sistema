"use client";

import * as React from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";

import { showApiError } from "@/components/feedback/ApiErrorToast";
import { Button } from "@/components/ui/button";
import { useT } from "@/hooks/i18n/useT";
import { apiClient } from "@/lib/api/client";
import { HEADER_ORG_DA_ABA, orgDaAba } from "@/lib/auth/org-da-aba";
import {
  corpoDaEdicao,
  rascunhoDaEdicao,
  sincronizadoDeOrigem,
  type RascunhoDaEdicao,
} from "@/lib/catalogo/edicao-do-produto";
import type { Produto } from "@/lib/schemas/produtos";

/**
 * O FORMULÁRIO DE EDIÇÃO — o que a tela nunca teve.
 *
 * A tela só deixava criar, importar, desativar e mexer nas fotos; para
 * consertar um preço ou uma descrição era preciso reimportar a planilha, e a
 * planilha de propósito não grava nem `descricao` nem `ativo`. O `PATCH`
 * `/api/v1/products/:id` já aceitava mudança parcial desde o começo — faltava
 * quem o chamasse.
 *
 * As duas decisões têm régua própria, em `lib/catalogo/edicao-do-produto.ts`
 * (teste sem DOM): grava só o que mudou, e `origem` externa abre tudo
 * somente leitura com o aviso de que o lugar de editar é a origem — a próxima
 * sincronização sobrescreveria. Fotos seguem livres pelo botão de sempre: a
 * integração não mexe nelas.
 */
export function EdicaoDoProduto({ produto, aoFechar }: { produto: Produto; aoFechar: () => void }) {
  const t = useT();
  const router = useRouter();
  // O rascunho e a comparação precisam da mesma versão. Um refresh do catálogo
  // pode trazer um novo saldo para este id sem remontar o editor.
  const [abertura] = React.useState(() => ({
    produto: { ...produto },
    empresa: orgDaAba()?.orgId ?? null,
  }));
  const [rascunho, setRascunho] = React.useState<RascunhoDaEdicao>(() =>
    rascunhoDaEdicao(abertura.produto),
  );
  const [salvando, setSalvando] = React.useState(false);
  const [desatualizado, setDesatualizado] = React.useState(false);
  const emEnvio = React.useRef(false);
  const ativo = React.useRef(false);
  const somenteLeitura = sincronizadoDeOrigem(abertura.produto.origem);
  const desabilitado = somenteLeitura || salvando;

  function mudouDesdeAbertura() {
    const base = abertura.produto;
    return (
      (orgDaAba()?.orgId ?? null) !== abertura.empresa ||
      produto.id !== base.id ||
      produto.origem !== base.origem ||
      produto.updated_at !== base.updated_at ||
      produto.quantidade !== base.quantidade ||
      produto.controla_estoque !== base.controla_estoque
    );
  }

  // Uma edição superada não volta a valer se a aba retornar à empresa anterior.
  if (!desatualizado && mudouDesdeAbertura()) setDesatualizado(true);
  React.useLayoutEffect(() => {
    ativo.current = !desatualizado;
    return () => { ativo.current = false; };
  }, [desatualizado]);

  function podeContinuar() {
    if (!ativo.current) return false;
    // A organização da aba também pode mudar sem nova renderização.
    if (!mudouDesdeAbertura()) return true;
    setDesatualizado(true);
    return false;
  }

  async function salvar() {
    if (somenteLeitura || emEnvio.current || !podeContinuar()) return;
    const { corpo, erro } = corpoDaEdicao(rascunho, abertura.produto, t);
    if (erro) {
      toast.error(erro);
      return;
    }
    if (Object.keys(corpo).length === 0) {
      toast.error(t("Nada para alterar."));
      return;
    }
    emEnvio.current = true;
    setSalvando(true);
    try {
      const rota = `/api/v1/products/${abertura.produto.id}`;
      if (abertura.empresa) {
        await apiClient.patch(rota, corpo, {
          headers: { [HEADER_ORG_DA_ABA]: abertura.empresa },
        });
      } else {
        await apiClient.patch(rota, corpo);
      }
      if (!podeContinuar()) return;
      toast.success(t("Produto atualizado"));
      aoFechar();
      router.refresh();
    } catch (e) {
      if (podeContinuar()) showApiError(e);
    } finally {
      emEnvio.current = false;
      if (ativo.current) setSalvando(false);
    }
  }

  if (desatualizado) {
    return (
      <div className="space-y-3 border-t bg-muted/30 p-3">
        <p role="alert" className="text-sm text-warning-fg">
          {t("O produto ou a empresa mudou. Feche a edição e reabra o produto para conferir os dados atuais.")}
        </p>
        <Button variant="ghost" onClick={aoFechar} data-testid="fechar-edicao">
          {t("Fechar edição")}
        </Button>
      </div>
    );
  }

  return (
    <div className="border-t bg-muted/30 p-3" data-testid={`edicao-${produto.codigo}`}>
      {somenteLeitura ? (
        <p
          className="mb-3 rounded-md border border-warning/35 bg-warning-bg p-3 text-sm text-warning-fg"
          data-testid="aviso-sincronizado"
        >
          {t("Sincronizado de")} {produto.origem}.{" "}
          {t("Edite na origem: o que você mudar aqui é sobrescrito na próxima sincronização.")}
        </p>
      ) : null}

      <div className="grid gap-3 sm:grid-cols-2">
        <label className="text-sm">
          {t("Código")}
          <input
            value={rascunho.codigo}
            onChange={(e) => setRascunho({ ...rascunho, codigo: e.target.value })}
            className="mt-1 h-9 w-full rounded-md border border-border bg-surface px-3 text-text focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-60"
            disabled={desabilitado}
            data-testid="edicao-codigo"
          />
        </label>
        <label className="text-sm">
          {t("Nome")}
          <input
            value={rascunho.nome}
            onChange={(e) => setRascunho({ ...rascunho, nome: e.target.value })}
            className="mt-1 h-9 w-full rounded-md border border-border bg-surface px-3 text-text focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-60"
            disabled={desabilitado}
            data-testid="edicao-nome"
          />
        </label>
        <label className="text-sm sm:col-span-2">
          {t("Descrição")}
          <textarea
            value={rascunho.descricao}
            onChange={(e) => setRascunho({ ...rascunho, descricao: e.target.value })}
            rows={3}
            className="mt-1 w-full rounded-md border border-border bg-surface px-3 py-2 text-sm text-text focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-60"
            disabled={desabilitado}
            data-testid="edicao-descricao"
          />
        </label>
        <label className="text-sm">
          {t("Marca")}
          <input
            value={rascunho.marca}
            onChange={(e) => setRascunho({ ...rascunho, marca: e.target.value })}
            className="mt-1 h-9 w-full rounded-md border border-border bg-surface px-3 text-text focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-60"
            disabled={desabilitado}
            data-testid="edicao-marca"
          />
        </label>
        <label className="text-sm">
          {t("Categoria")}
          <input
            value={rascunho.categoria}
            onChange={(e) => setRascunho({ ...rascunho, categoria: e.target.value })}
            className="mt-1 h-9 w-full rounded-md border border-border bg-surface px-3 text-text focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-60"
            disabled={desabilitado}
            data-testid="edicao-categoria"
          />
        </label>
        <label className="text-sm">
          {t("Preço de venda")}
          <input
            value={rascunho.preco}
            onChange={(e) => setRascunho({ ...rascunho, preco: e.target.value })}
            placeholder="5.499,00"
            className="mt-1 h-9 w-full rounded-md border border-border bg-surface px-3 text-text tabular-nums focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-60"
            disabled={desabilitado}
            data-testid="edicao-preco"
          />
        </label>
        <label className="text-sm">
          {t("Custo")} <span className="text-muted-foreground">{t("(opcional)")}</span>
          <input
            value={rascunho.custo}
            onChange={(e) => setRascunho({ ...rascunho, custo: e.target.value })}
            placeholder="4.100,00"
            className="mt-1 h-9 w-full rounded-md border border-border bg-surface px-3 text-text tabular-nums focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-60"
            disabled={desabilitado}
            data-testid="edicao-custo"
          />
        </label>
      </div>

      <label className="mt-3 flex items-center gap-2 text-sm">
        <input
          type="checkbox"
          checked={rascunho.controla_estoque}
          onChange={(e) => setRascunho({ ...rascunho, controla_estoque: e.target.checked })}
          disabled={desabilitado}
          data-testid="edicao-controla-estoque"
        />
        {t("Controlar estoque deste produto")}
      </label>
      {rascunho.controla_estoque ? (
        <label className="mt-2 block text-sm">
          {t("Quantidade")}
          <input
            value={rascunho.quantidade}
            onChange={(e) => setRascunho({ ...rascunho, quantidade: e.target.value })}
            className="mt-1 h-9 w-32 rounded-md border border-border bg-surface px-3 text-text tabular-nums focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-60"
            disabled={desabilitado}
            data-testid="edicao-quantidade"
          />
        </label>
      ) : null}

      <div className="mt-4 flex items-center gap-2">
        {somenteLeitura ? null : (
          <Button onClick={() => void salvar()} disabled={salvando} data-testid="salvar-edicao">
            {t(salvando ? "Salvando…" : "Salvar alterações")}
          </Button>
        )}
        <Button variant="ghost" onClick={aoFechar} data-testid="fechar-edicao">
          {t("Cancelar")}
        </Button>
      </div>
    </div>
  );
}
