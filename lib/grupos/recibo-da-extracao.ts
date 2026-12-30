import type { ResumoDaExtracao } from "./extrair-contatos";

export type { ResultadoDaExtracao as RespostaExtracao } from "./extrair-contatos";

export type ResumoExtracaoResposta = Omit<ResumoDaExtracao, "sem_telefone"> & {
  semTelefone: number;
};

/** No recibo este campo é uma contagem, não um motivo de passagem de atendimento. */
export function resumoParaExibir(resumo?: ResumoDaExtracao): ResumoExtracaoResposta | undefined {
  if (!resumo) return;
  const { sem_telefone: semTelefone, ...demais } = resumo;
  // Não substituir uma contagem ausente por zero: o painel precisa rejeitar o recibo.
  return { ...demais, semTelefone };
}
