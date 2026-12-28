/**
 * Domínio e validações do Módulo Oficial `erp_operacoes` (ADR-0002).
 *
 * Cobre exclusivamente os 6 cadastros de retaguarda que não pertenciam ao núcleo do CRM:
 * 1. Fornecedores (`erp_suppliers`)
 * 2. Obrigações e Impostos (`erp_tax_obligations`)
 * 3. Contratos (`erp_contracts`)
 * 4. Ativos e Licenças (`erp_assets`)
 * 5. Entregas Operacionais (`erp_deliveries`)
 * 6. Societário e Decisões Executivas (`erp_corporate_partners` + `erp_corporate_acts`)
 */
import { z } from "zod";

import type { AuditAction } from "@/lib/audit/actions";
import type { Role } from "@/lib/auth/types";

const dataIsoSchema = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Use o formato YYYY-MM-DD.");
const textoOpcional = (max: number) => z.string().trim().max(max).nullable().optional();
const uuidOpcional = z.string().uuid().nullable().optional();

// ─── 1. Fornecedores ─────────────────────────────────────────────────────────
export const fornecedorSchema = z.object({
  legal_name: z.string().trim().min(2, "Informe a razão social ou nome do fornecedor.").max(180),
  trade_name: textoOpcional(140),
  tax_id: textoOpcional(32),
  category: textoOpcional(80),
  email: z.string().trim().email("E-mail inválido.").max(160).nullable().optional(),
  phone: textoOpcional(40),
  pix_key: textoOpcional(160),
  bank_info: textoOpcional(240),
  contact_id: uuidOpcional,
  notes: textoOpcional(2000),
  is_active: z.boolean().default(true),
});

export const fornecedorPatchSchema = fornecedorSchema.partial();

// ─── 2. Obrigações e Impostos ────────────────────────────────────────────────
export const TIPOS_OBRIGACAO = [
  "imposto",
  "taxa",
  "declaracao",
  "parcelamento",
  "encargo",
  "outro",
] as const;

export const STATUS_OBRIGACAO = ["pendente", "provisionada", "paga", "cancelada"] as const;

export const obrigacaoSchema = z.object({
  title: z.string().trim().min(2, "Informe a descrição da obrigação.").max(180),
  obligation_type: z.enum(TIPOS_OBRIGACAO).default("imposto"),
  competence_month: dataIsoSchema,
  due_date: dataIsoSchema,
  amount_cents: z.number().int().min(0),
  // A provisão e o pagamento exigem o recibo da função transacional do caixa.
  status: z.enum(["pendente", "cancelada"]).default("pendente"),
  document_code: textoOpcional(120),
  supplier_id: uuidOpcional,
  account_plan_id: uuidOpcional,
  notes: textoOpcional(2000),
});

export const obrigacaoPatchSchema = obrigacaoSchema.partial();

export const lancarObrigacaoSchema = z.object({
  account_id: z.string().uuid("Selecione uma conta financeira válida."),
  pagar_agora: z.boolean().default(false),
});

// ─── 3. Contratos ────────────────────────────────────────────────────────────
export const TIPOS_CONTRATO = [
  "fornecedor",
  "cliente",
  "parceria",
  "locacao",
  "licenca",
  "societario",
  "outro",
] as const;

export const CICLOS_COBRANCA_CONTRATO = [
  "unico",
  "mensal",
  "trimestral",
  "semestral",
  "anual",
] as const;

export const STATUS_CONTRATO = ["rascunho", "ativo", "suspenso", "encerrado"] as const;

export const contratoSchema = z.object({
  title: z.string().trim().min(2, "Informe o título do contrato.").max(180),
  contract_type: z.enum(TIPOS_CONTRATO).default("fornecedor"),
  counterparty_name: z.string().trim().min(2, "Informe a contraparte.").max(180),
  supplier_id: uuidOpcional,
  contact_id: uuidOpcional,
  start_date: dataIsoSchema,
  end_date: dataIsoSchema.nullable().optional(),
  renewal_notice_days: z.number().int().min(0).max(365).default(30),
  auto_renew: z.boolean().default(false),
  amount_cents: z.number().int().min(0).default(0),
  billing_cycle: z.enum(CICLOS_COBRANCA_CONTRATO).default("mensal"),
  status: z.enum(STATUS_CONTRATO).default("ativo"),
  document_url: z.string().trim().url("URL inválida.").max(500).nullable().optional(),
  notes: textoOpcional(2000),
});

export const contratoPatchSchema = contratoSchema.partial();

// ─── 4. Ativos e Licenças ────────────────────────────────────────────────────
export const TIPOS_ATIVO = [
  "equipamento",
  "software_licenca",
  "dominio_infra",
  "marca_patente",
  "veiculo_imovel",
  "outro",
] as const;

export const CICLOS_CUSTO_ATIVO = ["unico", "mensal", "anual"] as const;
export const STATUS_ATIVO = ["ativo", "em_manutencao", "expirado", "baixado"] as const;

export const ativoSchema = z.object({
  name: z.string().trim().min(2, "Informe o nome do ativo ou licença.").max(180),
  asset_kind: z.enum(TIPOS_ATIVO).default("software_licenca"),
  identifier_code: textoOpcional(120),
  supplier_id: uuidOpcional,
  assigned_to_name: textoOpcional(140),
  acquisition_date: dataIsoSchema.nullable().optional(),
  renewal_date: dataIsoSchema.nullable().optional(),
  cost_cents: z.number().int().min(0).default(0),
  billing_cycle: z.enum(CICLOS_CUSTO_ATIVO).default("mensal"),
  status: z.enum(STATUS_ATIVO).default("ativo"),
  notes: textoOpcional(2000),
});

export const ativoPatchSchema = ativoSchema.partial();

// ─── 5. Entregas Operacionais ────────────────────────────────────────────────
export const STATUS_ENTREGA = [
  "pendente",
  "em_preparacao",
  "em_transito",
  "entregue",
  "atrasada",
  "cancelada",
] as const;

export const PRIORIDADES_ENTREGA = ["baixa", "normal", "alta", "urgente"] as const;

export const entregaSchema = z.object({
  title: z.string().trim().min(2, "Informe o título da entrega.").max(180),
  contact_id: uuidOpcional,
  lead_id: uuidOpcional,
  supplier_id: uuidOpcional,
  responsible_name: textoOpcional(140),
  status: z.enum(STATUS_ENTREGA).default("pendente"),
  priority: z.enum(PRIORIDADES_ENTREGA).default("normal"),
  due_date: dataIsoSchema.nullable().optional(),
  delivered_at: z.string().datetime().nullable().optional(),
  tracking_code: textoOpcional(120),
  notes: textoOpcional(2000),
});

export const entregaPatchSchema = entregaSchema.partial();

// ─── 6. Societário e Decisões Executivas ─────────────────────────────────────
export const PAPEIS_SOCIO = [
  "socio_administrador",
  "socio_quotista",
  "conselheiro",
  "investidor",
] as const;

export const socioSchema = z.object({
  full_name: z.string().trim().min(2, "Informe o nome completo do sócio.").max(180),
  partner_role: z.enum(PAPEIS_SOCIO).default("socio_quotista"),
  tax_id: textoOpcional(32),
  equity_percent: z.number().min(0.01).max(100),
  voting_rights: z.boolean().default(true),
  joined_at: dataIsoSchema.nullable().optional(),
  exited_at: dataIsoSchema.nullable().optional(),
  pro_labore_cents: z.number().int().min(0).default(0),
  is_active: z.boolean().default(true),
  notes: textoOpcional(2000),
});

export const socioPatchSchema = socioSchema.partial();

export const TIPOS_ATO_SOCIETARIO = [
  "decisao_executiva",
  "alteracao_contratual",
  "ata_reuniao",
  "procuracao",
  "acordo_socios",
  "outro",
] as const;

export const STATUS_ATO_SOCIETARIO = ["vigente", "revogado", "arquivado"] as const;

export const atoSocietarioSchema = z.object({
  decision_code: z
    .string()
    .trim()
    .transform((s) => s.toUpperCase())
    .refine((s) => /^[A-Z0-9-]{3,24}$/.test(s), {
      message: "Use código alfanumérico curto, ex.: DEC-023.",
    }),
  act_type: z.enum(TIPOS_ATO_SOCIETARIO).default("decisao_executiva"),
  title: z.string().trim().min(2, "Informe o título do ato ou decisão.").max(180),
  summary: textoOpcional(4000),
  effective_date: dataIsoSchema,
  expiration_date: dataIsoSchema.nullable().optional(),
  document_url: z.string().trim().url("URL inválida.").max(500).nullable().optional(),
  status: z.enum(STATUS_ATO_SOCIETARIO).default("vigente"),
});

export const atoSocietarioPatchSchema = atoSocietarioSchema.partial();

// ─── Mapa Canônico de Entidades REST (`/api/v1/operacoes/[entidade]`) ────────
export interface ConfigEntidadeOperacoes {
  tabela:
    | "erp_suppliers"
    | "erp_tax_obligations"
    | "erp_contracts"
    | "erp_assets"
    | "erp_deliveries"
    | "erp_corporate_partners"
    | "erp_corporate_acts";
  minRoleWrite: Role;
  temMoeda: boolean;
  ordenarPor: string;
  ordenarAsc: boolean;
  auditSaved: AuditAction;
  auditDeleted: AuditAction;
  createSchema: z.ZodType<Record<string, unknown>>;
  patchSchema: z.ZodType<Record<string, unknown>>;
}

export const ENTIDADES_OPERACOES = {
  fornecedores: {
    tabela: "erp_suppliers",
    minRoleWrite: "manager",
    temMoeda: false,
    ordenarPor: "legal_name",
    ordenarAsc: true,
    auditSaved: "operacoes.supplier_saved",
    auditDeleted: "operacoes.supplier_deleted",
    createSchema: fornecedorSchema as unknown as z.ZodType<Record<string, unknown>>,
    patchSchema: fornecedorPatchSchema as unknown as z.ZodType<Record<string, unknown>>,
  },
  obrigacoes: {
    tabela: "erp_tax_obligations",
    minRoleWrite: "manager",
    temMoeda: true,
    ordenarPor: "due_date",
    ordenarAsc: true,
    auditSaved: "operacoes.tax_obligation_saved",
    auditDeleted: "operacoes.tax_obligation_deleted",
    createSchema: obrigacaoSchema as unknown as z.ZodType<Record<string, unknown>>,
    patchSchema: obrigacaoPatchSchema as unknown as z.ZodType<Record<string, unknown>>,
  },
  contratos: {
    tabela: "erp_contracts",
    minRoleWrite: "manager",
    temMoeda: true,
    ordenarPor: "end_date",
    ordenarAsc: true,
    auditSaved: "operacoes.contract_saved",
    auditDeleted: "operacoes.contract_deleted",
    createSchema: contratoSchema as unknown as z.ZodType<Record<string, unknown>>,
    patchSchema: contratoPatchSchema as unknown as z.ZodType<Record<string, unknown>>,
  },
  ativos: {
    tabela: "erp_assets",
    minRoleWrite: "manager",
    temMoeda: true,
    ordenarPor: "renewal_date",
    ordenarAsc: true,
    auditSaved: "operacoes.asset_saved",
    auditDeleted: "operacoes.asset_deleted",
    createSchema: ativoSchema as unknown as z.ZodType<Record<string, unknown>>,
    patchSchema: ativoPatchSchema as unknown as z.ZodType<Record<string, unknown>>,
  },
  entregas: {
    tabela: "erp_deliveries",
    minRoleWrite: "manager",
    temMoeda: false,
    ordenarPor: "due_date",
    ordenarAsc: true,
    auditSaved: "operacoes.delivery_saved",
    auditDeleted: "operacoes.delivery_deleted",
    createSchema: entregaSchema as unknown as z.ZodType<Record<string, unknown>>,
    patchSchema: entregaPatchSchema as unknown as z.ZodType<Record<string, unknown>>,
  },
  socios: {
    tabela: "erp_corporate_partners",
    minRoleWrite: "admin",
    temMoeda: true,
    ordenarPor: "equity_percent",
    ordenarAsc: false,
    auditSaved: "operacoes.corporate_partner_saved",
    auditDeleted: "operacoes.corporate_partner_deleted",
    createSchema: socioSchema as unknown as z.ZodType<Record<string, unknown>>,
    patchSchema: socioPatchSchema as unknown as z.ZodType<Record<string, unknown>>,
  },
  "atos-societarios": {
    tabela: "erp_corporate_acts",
    minRoleWrite: "admin",
    temMoeda: false,
    ordenarPor: "effective_date",
    ordenarAsc: false,
    auditSaved: "operacoes.corporate_act_saved",
    auditDeleted: "operacoes.corporate_act_deleted",
    createSchema: atoSocietarioSchema as unknown as z.ZodType<Record<string, unknown>>,
    patchSchema: atoSocietarioPatchSchema as unknown as z.ZodType<Record<string, unknown>>,
  },
} as const satisfies Record<string, ConfigEntidadeOperacoes>;

export type EntidadeOperacoesSlug = keyof typeof ENTIDADES_OPERACOES;

export function ehEntidadeOperacoes(valor: string): valor is EntidadeOperacoesSlug {
  return Object.prototype.hasOwnProperty.call(ENTIDADES_OPERACOES, valor);
}

// ─── Faixa de Atenção Imediata (cálculo determinístico) ──────────────────────
function somarDiasIso(isoDate: string, dias: number): string {
  const [y, m, d] = isoDate.split("-").map(Number);
  const dt = new Date(Date.UTC(y ?? 2026, (m ?? 1) - 1, (d ?? 1) + dias));
  return dt.toISOString().slice(0, 10);
}

export interface ItemCriticoOperacional {
  id: string;
  aba: "obrigacoes" | "contratos" | "ativos" | "entregas";
  severidade: "critico" | "atencao";
  titulo: string;
  data_referencia: string;
}

export interface ResumoAtencaoOperacional {
  obrigacoes_vencidas: number;
  obrigacoes_proximos_7d: number;
  contratos_renovacao: number;
  ativos_expirando_15d: number;
  entregas_atrasadas: number;
  total_alertas: number;
  itens_criticos: ItemCriticoOperacional[];
}

export function calcularFaixaDeAtencaoOperacional(entrada: {
  hoje: string;
  obrigacoes: ReadonlyArray<{
    id: string;
    title: string;
    due_date: string;
    amount_cents: number;
    currency: string;
    status: string;
  }>;
  contratos: ReadonlyArray<{
    id: string;
    title: string;
    end_date: string | null;
    renewal_notice_days: number;
    status: string;
  }>;
  ativos: ReadonlyArray<{
    id: string;
    name: string;
    renewal_date: string | null;
    status: string;
  }>;
  entregas: ReadonlyArray<{
    id: string;
    title: string;
    due_date: string | null;
    status: string;
  }>;
}): ResumoAtencaoOperacional {
  const { hoje } = entrada;
  const limite7d = somarDiasIso(hoje, 7);
  const limite15d = somarDiasIso(hoje, 15);

  let obrigacoesVencidas = 0;
  let obrigacoesProximos7d = 0;
  let contratosRenovacao = 0;
  let ativosExpirando15d = 0;
  let entregasAtrasadas = 0;
  const itensCriticos: ItemCriticoOperacional[] = [];

  for (const ob of entrada.obrigacoes) {
    if (ob.status !== "pendente" && ob.status !== "provisionada") continue;
    if (ob.due_date < hoje) {
      obrigacoesVencidas += 1;
      itensCriticos.push({
        id: ob.id,
        aba: "obrigacoes",
        severidade: "critico",
        titulo: ob.title,
        data_referencia: ob.due_date,
      });
    } else if (ob.due_date <= limite7d) {
      obrigacoesProximos7d += 1;
      itensCriticos.push({
        id: ob.id,
        aba: "obrigacoes",
        severidade: "atencao",
        titulo: ob.title,
        data_referencia: ob.due_date,
      });
    }
  }

  for (const ct of entrada.contratos) {
    if (ct.status !== "ativo" || !ct.end_date) continue;
    const limiteAviso = somarDiasIso(hoje, Math.max(ct.renewal_notice_days ?? 30, 1));
    if (ct.end_date <= limiteAviso) {
      contratosRenovacao += 1;
      itensCriticos.push({
        id: ct.id,
        aba: "contratos",
        severidade: ct.end_date < hoje ? "critico" : "atencao",
        titulo: ct.title,
        data_referencia: ct.end_date,
      });
    }
  }

  for (const at of entrada.ativos) {
    if (at.status !== "ativo" || !at.renewal_date) continue;
    if (at.renewal_date <= limite15d) {
      ativosExpirando15d += 1;
      itensCriticos.push({
        id: at.id,
        aba: "ativos",
        severidade: at.renewal_date < hoje ? "critico" : "atencao",
        titulo: at.name,
        data_referencia: at.renewal_date,
      });
    }
  }

  for (const en of entrada.entregas) {
    if (en.status === "entregue" || en.status === "cancelada") continue;
    if (en.status === "atrasada" || (en.due_date !== null && en.due_date < hoje)) {
      entregasAtrasadas += 1;
      itensCriticos.push({
        id: en.id,
        aba: "entregas",
        severidade: "critico",
        titulo: en.title,
        data_referencia: en.due_date ?? hoje,
      });
    }
  }

  itensCriticos.sort((a, b) => a.data_referencia.localeCompare(b.data_referencia));

  return {
    obrigacoes_vencidas: obrigacoesVencidas,
    obrigacoes_proximos_7d: obrigacoesProximos7d,
    contratos_renovacao: contratosRenovacao,
    ativos_expirando_15d: ativosExpirando15d,
    entregas_atrasadas: entregasAtrasadas,
    total_alertas:
      obrigacoesVencidas +
      obrigacoesProximos7d +
      contratosRenovacao +
      ativosExpirando15d +
      entregasAtrasadas,
    itens_criticos: itensCriticos,
  };
}

