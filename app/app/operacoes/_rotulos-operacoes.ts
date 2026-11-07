/**
 * Rótulos humanizados dos enums operacionais com literais estáticos `t("...")`,
 * garantindo legibilidade na interface em português e cobertura estática total em espanhol.
 */
export function traduzirTipoObrigacao(v: string, t: (s: string) => string): string {
  switch (v) {
    case "imposto":
      return t("Imposto");
    case "taxa":
      return t("Taxa");
    case "declaracao":
      return t("Declaração acessória");
    case "parcelamento":
      return t("Parcelamento");
    case "encargo":
      return t("Encargo trabalhista");
    default:
      return t("Outro");
  }
}

export function traduzirStatusObrigacao(v: string, t: (s: string) => string): string {
  switch (v) {
    case "pendente":
      return t("Pendente");
    case "provisionada":
      return t("Provisionada");
    case "paga":
      return t("Paga");
    case "cancelada":
      return t("Cancelada");
    default:
      return t("Pendente");
  }
}

export function traduzirTipoContrato(v: string, t: (s: string) => string): string {
  switch (v) {
    case "fornecedor":
      return t("Fornecedor");
    case "cliente":
      return t("Cliente");
    case "parceria":
      return t("Parceria");
    case "locacao":
      return t("Locação");
    case "licenca":
      return t("Licença");
    case "societario":
      return t("Societário");
    default:
      return t("Outro");
  }
}

export function traduzirCicloCobranca(v: string, t: (s: string) => string): string {
  switch (v) {
    case "unico":
      return t("Único");
    case "mensal":
      return t("Mensal");
    case "trimestral":
      return t("Trimestral");
    case "semestral":
      return t("Semestral");
    case "anual":
      return t("Anual");
    default:
      return t("Mensal");
  }
}

export function traduzirTipoAtivo(v: string, t: (s: string) => string): string {
  switch (v) {
    case "equipamento":
      return t("Equipamento");
    case "software_licenca":
      return t("Licença de software");
    case "dominio_infra":
      return t("Domínio / Infraestrutura");
    case "marca_patente":
      return t("Marca / Patente");
    case "veiculo_imovel":
      return t("Veículo / Imóvel");
    default:
      return t("Outro");
  }
}

export function traduzirStatusEntrega(v: string, t: (s: string) => string): string {
  switch (v) {
    case "pendente":
      return t("Pendente");
    case "em_preparacao":
      return t("Em preparação");
    case "em_transito":
      return t("Em trânsito");
    case "entregue":
      return t("Entregue");
    case "atrasada":
      return t("Atrasada");
    case "cancelada":
      return t("Cancelada");
    default:
      return t("Pendente");
  }
}

export function traduzirPrioridadeEntrega(v: string, t: (s: string) => string): string {
  switch (v) {
    case "baixa":
      return t("Baixa");
    case "normal":
      return t("Normal");
    case "alta":
      return t("Alta");
    case "urgente":
      return t("Urgente");
    default:
      return t("Normal");
  }
}

export function traduzirPapelSocio(v: string, t: (s: string) => string): string {
  switch (v) {
    case "socio_administrador":
      return t("Sócio administrador");
    case "socio_quotista":
      return t("Sócio quotista");
    case "conselheiro":
      return t("Conselheiro");
    case "investidor":
      return t("Investidor");
    default:
      return t("Sócio quotista");
  }
}

export function traduzirTipoAtoSocietario(v: string, t: (s: string) => string): string {
  switch (v) {
    case "decisao_executiva":
      return t("Decisão executiva");
    case "alteracao_contratual":
      return t("Alteração contratual");
    case "ata_reuniao":
      return t("Ata de reunião");
    case "procuracao":
      return t("Procuração");
    case "acordo_socios":
      return t("Acordo de sócios");
    default:
      return t("Outro");
  }
}

