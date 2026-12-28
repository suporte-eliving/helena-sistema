// A interface e o resumo consomem conjuntos completos. Não usar um lote parcial
// como se fosse o total. A última ordenação de cada consulta precisa ser o id.
type Falha = { code?: string; message: string };
type Pagina<T> = { data: T[] | null; error: Falha | null; count: number | null };

export async function lerConjunto<T extends { id: string }>(
  consultar: (inicio: number, fim: number) => PromiseLike<Pagina<T>>,
): Promise<{ data: T[]; error: Falha | null }> {
  const limite = 10_000;
  const lote = 500;
  const dados: T[] = [];
  const ids = new Set<string>();
  let total: number | null = null;
  while (dados.length < limite) {
    const { data, error, count } = await consultar(dados.length, dados.length + lote - 1);
    if (error) return { data: [], error };
    if (count !== null && count > limite) {
      return {
        data: [],
        error: {
          code: "LIMITE",
          message: "A consulta excedeu o limite de registros. Reduza o período ou aplique filtros.",
        },
      };
    }
    if (!data || count == null || (total !== null && count !== total)) break;
    total = count;
    for (const row of data) {
      if (!ids.has(row.id)) {
        dados.push(row);
        ids.add(row.id);
      } else {
        return {
          data: [],
          error: {
            code: "DUPLICADO",
            message: "Os dados mudaram durante a consulta. Tente novamente.",
          },
        };
      }
    }
    if (dados.length === count) return { data: dados, error: null };
    if (data.length === 0 || dados.length > count) break;
  }
  return {
    data: [],
    error: {
      code: "INCOMPLETO",
      message: "Não foi possível carregar todos os registros. Tente novamente.",
    },
  };
}
