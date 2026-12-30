"use client";

import { useQuery } from "@tanstack/react-query";
import { type RefObject, useRef, useState } from "react";

import { Button } from "@/components/ui/button";
import { useT } from "@/hooks/i18n/useT";
import { apiClient } from "@/lib/api/client";
import { HEADER_ORG_DA_ABA } from "@/lib/auth/org-da-aba";
import { produtoLocal, type ProdutoDaComanda } from "@/lib/financeiro/produto-da-comanda";
import { formatCents } from "@/lib/money";

type Lista = { data: ProdutoDaComanda[]; meta?: { has_more?: boolean } };

export function IncluirProduto({
  orgId, moeda, pendente, botaoRef, onIncluir,
}: {
  orgId: string;
  moeda: string;
  pendente: boolean;
  botaoRef: RefObject<HTMLButtonElement | null>;
  onIncluir: (corpo: Record<string, unknown>) => Promise<void>;
}) {
  const t = useT();
  const [texto, setTexto] = useState("");
  const [consulta, setConsulta] = useState("");
  const [selecionado, setSelecionado] = useState<ProdutoDaComanda | null>(null);
  const [quantidade, setQuantidade] = useState("1");
  const gravando = useRef(false);
  const busca = useQuery({
    queryKey: ["produtos-da-comanda", orgId, moeda, consulta],
    enabled: consulta.length >= 2,
    retry: false,
    queryFn: async () => {
      const resposta = await apiClient.get<Lista>(
        "/api/v1/products?pagina=1&busca=" + encodeURIComponent(consulta),
        { headers: { [HEADER_ORG_DA_ABA]: orgId } },
      );
      if (!Array.isArray(resposta?.data)) throw new Error("catalogo_incompleto");
      return resposta;
    },
  });
  const pronto = consulta.length >= 2 && consulta === texto.trim() && busca.isSuccess && !busca.isFetching;
  const opcoes = pronto ? busca.data?.data.filter(p => produtoLocal(p, moeda)) ?? [] : [];
  const atual = opcoes.find(p => p.id === selecionado?.id);
  // Uma atualização de preço não vale como aceite de quem montou a comanda.
  const escolhido = atual && selecionado && atual.nome === selecionado.nome &&
    atual.preco_cents === selecionado.preco_cents && atual.controla_estoque === selecionado.controla_estoque
    ? atual : null;
  const unidades = /^[1-9]\d{0,2}$/.test(quantidade) ? Number(quantidade) : 0;
  const insuficiente = escolhido && escolhido.controla_estoque && unidades > escolhido.quantidade;
  const habilitado = !pendente && !!escolhido && unidades > 0 && !insuficiente;
  const buscar = () => {
    if (pendente || busca.isFetching || texto.trim().length < 2) return;
    setSelecionado(null);
    if (consulta === texto.trim()) void busca.refetch();
    else setConsulta(texto.trim());
  };

  return (
    <form className="flex min-w-0 flex-col gap-3 border-t border-border pt-3"
      onSubmit={async e => {
        e.preventDefault();
        if (!habilitado || !escolhido || gravando.current) return;
        gravando.current = true;
        try {
          await onIncluir({
            product_id: escolhido.id,
            product_controls_stock: escolhido.controla_estoque,
            description: escolhido.nome,
            unit_price_cents: escolhido.preco_cents,
            quantity: unidades,
          });
          setTexto("");
          setConsulta("");
          setSelecionado(null);
          setQuantidade("1");
        } catch {
          // A comanda continua com o rascunho e a chave de conferência na aba.
        } finally {
          gravando.current = false;
        }
      }}
    >
      <div className="flex min-w-0 flex-wrap items-end gap-2">
        <label className="flex min-w-0 flex-1 flex-col gap-1 text-xs font-medium text-text-muted">
          {t("Código ou nome do produto")}
          <input data-testid="busca-item-produto" value={texto} disabled={pendente} maxLength={160}
            className="min-w-0 rounded-md border border-border bg-surface px-3 py-2 text-sm text-text"
            onChange={e => {
              setTexto(e.target.value);
              setConsulta("");
              setSelecionado(null);
            }}
            onKeyDown={e => {
              if (e.key === "Enter") {
                e.preventDefault();
                buscar();
              }
            }}
          />
        </label>
        <Button type="button" variant="outline" onClick={buscar}
          disabled={pendente || busca.isFetching || texto.trim().length < 2}>
          {t("Buscar produto")}
        </Button>
      </div>
      {consulta && busca.isFetching ? <p role="status">{t("Consultando o catálogo…")}</p> : null}
      {consulta && busca.isError ? (
        <p role="alert" className="text-sm text-destructive">{t("Não foi possível consultar o catálogo.")}</p>
      ) : null}
      {pronto && !opcoes.length ? (
        <p role="status" className="text-sm">{t("Nenhum produto local ativo com preço na moeda da comanda nesta página.")}</p>
      ) : null}
      {pronto && busca.data?.meta?.has_more ? (
        <p role="status" className="text-sm">{t("Há mais produtos. Refine a busca ou informe o código.")}</p>
      ) : null}
      {opcoes.length > 0 ? (
        <div className="flex min-w-0 flex-wrap items-end gap-2">
          <label className="flex min-w-0 flex-[2_1_15rem] flex-col gap-1 text-xs font-medium text-text-muted">
            {t("Produto do catálogo")}
            <select data-testid="item-produto" value={escolhido?.id ?? ""} disabled={pendente}
              className="w-full min-w-0 rounded-md border border-border bg-surface px-3 py-2 text-sm text-text"
              onChange={e => setSelecionado(opcoes.find(p => p.id === e.target.value) ?? null)}>
              <option value="">{t("Escolha")}</option>
              {opcoes.map(p => (
                <option key={p.id} value={p.id} disabled={p.controla_estoque && p.quantidade < 1}>
                  {p.codigo} · {p.nome} · {formatCents(p.preco_cents, moeda)}
                  {p.controla_estoque ? " · " + p.quantidade + " " + t("em estoque") : ""}
                </option>
              ))}
            </select>
          </label>
          <label className="flex flex-col gap-1 text-xs font-medium text-text-muted">
            {t("Quantidade")}
            <input data-testid="item-produto-quantidade" inputMode="numeric" value={quantidade}
              onChange={e => setQuantidade(e.target.value)} disabled={pendente} maxLength={3}
              className="w-24 rounded-md border border-border bg-surface px-3 py-2 text-right text-sm text-text" />
          </label>
          <Button type="submit" ref={botaoRef} data-testid="incluir-produto" disabled={!habilitado}>
            {t("Incluir produto")}
          </Button>
        </div>
      ) : null}
      {pronto && selecionado && !escolhido ? (
        <p role="alert">{t("O produto mudou. Confira os dados e selecione novamente.")}</p>
      ) : null}
      {escolhido ? (
        <div role="status" className="break-words text-sm">
          <p>{escolhido.nome} · {formatCents(escolhido.preco_cents, moeda)} × {unidades} = {formatCents(escolhido.preco_cents * unidades, moeda)}</p>
          <p>{escolhido.controla_estoque
            ? t("A baixa de estoque ocorre ao finalizar a comanda.")
            : t("Este produto não controla estoque.")}</p>
          {!unidades ? <p role="alert">{t("Informe uma quantidade inteira de 1 a 999.")}</p> : null}
          {insuficiente ? <p role="alert">{t("Estoque insuficiente. Confira a quantidade do produto antes de finalizar.")}</p> : null}
        </div>
      ) : null}
    </form>
  );
}
