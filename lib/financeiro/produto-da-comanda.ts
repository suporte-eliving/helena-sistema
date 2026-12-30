import { sincronizadoDeOrigem } from "@/lib/catalogo/edicao-do-produto";

export type ProdutoDaComanda = {
  id: string;
  codigo: string;
  nome: string;
  ativo: boolean;
  origem: string;
  preco_cents: number;
  moeda: string;
  controla_estoque: boolean;
  quantidade: number;
};

export function produtoLocal(p: ProdutoDaComanda, moeda: string) {
  return p.ativo === true && typeof p.origem === "string" && !sincronizadoDeOrigem(p.origem) &&
    p.moeda === moeda && typeof p.nome === "string" && p.nome.length > 0 && p.nome.length <= 200 &&
    Number.isSafeInteger(p.preco_cents) && p.preco_cents > 0 && p.preco_cents <= 100_000_000 &&
    typeof p.controla_estoque === "boolean" && Number.isSafeInteger(p.quantidade) && p.quantidade >= 0;
}

// A mesma resposta serve para a recusa no formulário e na operação atômica.
// O banco revalida o vínculo, a moeda e os centavos sob trava da comanda.
export function recusaDoProduto(mensagem: string): { code: string; status: number; texto: string } | null {
  switch (mensagem) {
    case "produto_gestor_obrigatorio":
      return { code: "forbidden", status: 403, texto: "Entre como gestor desta empresa para operar produtos na comanda." };
    case "produto_invalido":
      return { code: "validation_failed", status: 422, texto: "Escolha um produto ativo do catálogo local desta empresa." };
    case "produto_reincluir":
    case "produto_desatualizado":
      return { code: "conflict", status: 409, texto: "O produto mudou. Remova o item e confira o catálogo antes de incluí-lo novamente." };
    case "produto_moeda_divergente":
      return { code: "validation_failed", status: 422, texto: "O produto precisa ter a mesma moeda da comanda." };
    case "produto_sem_estoque":
      return { code: "conflict", status: 409, texto: "Estoque insuficiente. Confira a quantidade do produto antes de finalizar." };
    case "produto_venda_protegida":
      return { code: "conflict", status: 409, texto: "Esta venda tem produtos vinculados. Confira a comanda antes de continuar." };
    case "produto_sem_baixa":
      return { code: "validation_failed", status: 422, texto: "Esta comanda não tem produtos com baixa de estoque." };
    case "produto_estorno_financeiro":
      return { code: "conflict", status: 409, texto: "O estorno financeiro já foi concluído sem reposição de estoque." };
    case "produto_reposicao_indisponivel":
      return { code: "conflict", status: 409, texto: "Não foi possível repor os produtos. Confira o estoque antes de estornar." };
    default:
      return null;
  }
}
