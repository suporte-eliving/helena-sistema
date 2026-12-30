/**
 * Tools MCP — Maestro: Receita, Catálogo, Propostas Comerciais e Financeiro (13 tools).
 *
 * Operadas exclusivamente por gestores e administradores humanos (`requiresRole: "manager"`,
 * `apenasHumano: true` no catálogo). Toda consulta e mutação filtra explicitamente
 * `organization_id = ctx.organizationId`, respeita módulos/capacidades opcionais e grava
 * trilha de auditoria em toda escrita.
 */
import {
  AVISO_CLASSIFICACAO_ALTERADA,
  conferirPlanoDoCatalogo,
} from "@/lib/financeiro/plano-do-catalogo";
import { conferirPlanoDoLancamento } from "@/lib/financeiro/plano-do-lancamento";
import { validarDestinoDoWebhook } from "@/lib/financeiro/conta-do-webhook";
import { AVISO_OBRIGACAO, lancamentosComObrigacao } from "@/lib/financeiro/vinculos-operacoes";
import { z } from "zod";

import { ApiError } from "@/lib/api/types";
import { audit } from "@/lib/audit";
import { roleAtLeast } from "@/lib/auth/types";
import { BUCKET_DAS_FOTOS, fotoPertenceAoProduto } from "@/lib/catalogo/fotos";
import { moedaConfirmadaDaOrganizacao, moedaDaOrganizacao } from "@/lib/catalogo/moeda-da-org";
import { cancelaRetornoNoCrm } from "@/lib/followup/retorno-crm";
import {
  COLUNAS_POR_ENTIDADE,
  ENTIDADES_DO_CATALOGO,
  SCHEMA_POR_ENTIDADE,
  lerAlteracao,
  temColunaDeMoeda,
  type EntidadeDoCatalogo,
} from "@/lib/financeiro/catalogo";
import {
  conferirAlteracaoDeRecorrencia,
  conferirContaDoLancamento,
} from "@/lib/financeiro/conta-do-lancamento";
import {
  GRUPOS_DRE,
  ROTULO_GRUPO_DRE,
  normalizarMesOrcamento,
  statusExecucaoOrcamento,
  type GrupoDre,
} from "@/lib/financeiro/gerencial";
import { emitLeadActivity } from "@/lib/leads/activity-emitter";
import type { McpContext, McpToolDefinition } from "@/lib/mcp/types";
import { lerConjunto } from "@/lib/operacoes/paginas";
import { capacidadesDaOrganizacao } from "@/lib/organizacao/capacidades";
import { resolverAvisoDeRevisaoSeProntaOuEncerrada } from "@/lib/propostas/aviso-de-revisao";
import { fusoDaOrganizacao, somarDiasNoFuso } from "@/lib/propostas/data-no-fuso";
import { montarDocumentoDaProposta } from "@/lib/propostas/documento/documento-da-proposta";
import { gravarRascunho } from "@/lib/propostas/gravar-rascunho";
import { resolverItensDaProposta, type ItemResolvido } from "@/lib/propostas/itens";
import { MODELOS_BASE } from "@/lib/propostas/modelos/catalogo-base";
import { listarModelosDaOrganizacao } from "@/lib/propostas/modelos/catalogo-da-organizacao";
import { proximaVersao, secaoSchema, secoesParaGravar } from "@/lib/propostas/modelos/gravacao";
import { ROTULO_DO_MODELO } from "@/lib/propostas/modelos/rotulos";
import { slugDaEmpresa, validarModelo } from "@/lib/propostas/modelos/validar-modelo";
import { alocarNumero } from "@/lib/propostas/numeracao";
import { buscarPadroesDaOrganizacao } from "@/lib/propostas/padroes-da-organizacao";
import type { ProposalItemInput } from "@/lib/propostas/tipos";
import {
  COLUNAS_DO_PRODUTO,
  produtoCreateSchema,
  produtoPatchSchema,
} from "@/lib/schemas/produtos";
import { encryptWebhookSecret } from "@/lib/webhooks/secrets";

const DATA_ISO_REGEX = /^\d{4}-\d{2}-\d{2}$/;

function normalizarDataIsoFlexivel(valor: unknown): unknown {
  if (typeof valor !== "string") return valor;
  const limpo = valor.trim();
  const match = limpo.match(/^(\d{4}-\d{2}-\d{2})(?:[T\s].*)?$/);
  return match ? match[1] : limpo;
}

const dataIsoFlexivelSchema = z.preprocess(
  normalizarDataIsoFlexivel,
  z.string().regex(DATA_ISO_REGEX, "Use YYYY-MM-DD."),
);

function gerarCodigoAutomaticoDeProduto(nome: string): string {
  const base = nome
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toUpperCase()
    .replace(/[^A-Z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 18);
  const sufixo = String(Math.floor(100 + Math.random() * 900));
  return `${base || "PROD"}-${sufixo}`;
}

function dataIsoValida(valor: string): boolean {
  if (!DATA_ISO_REGEX.test(valor)) return false;
  const dt = new Date(`${valor}T00:00:00.000Z`);
  return !Number.isNaN(dt.getTime()) && dt.toISOString().slice(0, 10) === valor;
}

function hojeIsoUtc(): string {
  return new Date().toISOString().slice(0, 10);
}

function primeiroDiaDoMesUtc(): string {
  return `${hojeIsoUtc().slice(0, 7)}-01`;
}

function atorDoContexto(ctx: McpContext): {
  actorUserId: string | null;
  actorApiTokenId: string | undefined;
} {
  return {
    actorUserId: ctx.actor.type === "user" ? ctx.actor.id : null,
    actorApiTokenId:
      (ctx.apiTokenId || (ctx.actor.type === "api_token" ? ctx.actor.id : undefined)) || undefined,
  };
}

function erroTabelaModuloAusente(error: { code?: string } | null): boolean {
  return (
    error?.code === "42P01" ||
    error?.code === "PGRST205" ||
    error?.code === "42883" ||
    error?.code === "PGRST202"
  );
}

async function exigirPropostasLigadas(ctx: McpContext): Promise<string | null> {
  const capacidades = await capacidadesDaOrganizacao(ctx.supabase, ctx.organizationId);
  if (!capacidades.includes("propostas")) {
    return "Propostas comerciais estão desligadas nesta organização ou instalação.";
  }
  return null;
}

function normalizarDirecaoFinanceira(
  valor: "in" | "out" | "income" | "expense" | undefined,
): "in" | "out" | undefined {
  if (!valor) return undefined;
  if (valor === "income" || valor === "in") return "in";
  return "out";
}

const SECAO_PADRAO_MODELO = {
  id: "summary",
  title: "Resumo da proposta",
  titleEs: null,
  body: "Esta proposta apresenta {{project.name}} para {{client.company_or_name}}.",
  bodyEs: null,
  required: true,
  conditional: false,
};

// ─── 1. crm_create_or_update_product ─────────────────────────────────────────

const createOrUpdateProductShape = {
  product_id: z
    .string()
    .uuid()
    .optional()
    .describe("ID do produto existente para atualizar; omita para cadastrar um novo item."),
  codigo: z
    .string()
    .trim()
    .min(1)
    .max(60)
    .optional()
    .describe("Código ou SKU único do produto/serviço na organização (obrigatório ao criar)."),
  nome: z
    .string()
    .trim()
    .min(2)
    .max(200)
    .optional()
    .describe("Nome do produto ou serviço (obrigatório ao criar)."),
  preco_cents: z
    .number()
    .int()
    .min(0)
    .optional()
    .describe("Preço de venda em centavos na moeda da organização (obrigatório ao criar)."),
  custo_cents: z
    .number()
    .int()
    .min(0)
    .nullable()
    .optional()
    .describe("Custo unitário em centavos, quando aplicável."),
  descricao: z
    .string()
    .trim()
    .max(2000)
    .nullable()
    .optional()
    .describe("Descrição comercial ou especificações do item."),
  marca: z.string().trim().max(80).nullable().optional().describe("Marca do produto, se houver."),
  categoria: z
    .string()
    .trim()
    .max(80)
    .nullable()
    .optional()
    .describe("Categoria do produto ou serviço."),
  controla_estoque: z
    .boolean()
    .optional()
    .describe("Se verdadeiro, acompanha saldo de estoque em quantidade."),
  quantidade: z
    .number()
    .int()
    .min(0)
    .optional()
    .describe("Quantidade disponível em estoque."),
  ativo: z.boolean().optional().describe("Se o item está ativo para venda e busca no catálogo."),
  imagem_url: z
    .string()
    .trim()
    .url()
    .max(2000)
    .optional()
    .describe("Endereço HTTP(S) de imagem principal opcional."),
};

export const crmCreateOrUpdateProduct: McpToolDefinition<typeof createOrUpdateProductShape> = {
  name: "crm_create_or_update_product",
  description:
    "Cria um novo produto/serviço ou atualiza dados de um item existente em catalog_products (nome, código/SKU, preço em centavos, estoque, categoria, descrição e ativo).",
  inputSchema: createOrUpdateProductShape,
  category: "write",
  requiresRole: "manager",
  requiresScope: "mcp:write",
  handler: async (input, ctx) => {
    const { actorUserId, actorApiTokenId } = atorDoContexto(ctx);

    if (input.product_id) {
      const corpoCru: Record<string, unknown> = {};
      if (input.codigo !== undefined) corpoCru.codigo = input.codigo;
      if (input.nome !== undefined) corpoCru.nome = input.nome;
      if (input.preco_cents !== undefined) corpoCru.preco_cents = input.preco_cents;
      if (input.custo_cents !== undefined) corpoCru.custo_cents = input.custo_cents;
      if (input.descricao !== undefined) corpoCru.descricao = input.descricao ?? undefined;
      if (input.marca !== undefined) corpoCru.marca = input.marca ?? undefined;
      if (input.categoria !== undefined) corpoCru.categoria = input.categoria ?? undefined;
      if (input.controla_estoque !== undefined) corpoCru.controla_estoque = input.controla_estoque;
      if (input.quantidade !== undefined) corpoCru.quantidade = input.quantidade;
      if (input.ativo !== undefined) corpoCru.ativo = input.ativo;
      if (input.imagem_url !== undefined) corpoCru.imagem_url = input.imagem_url;

      if (Object.keys(corpoCru).length === 0) {
        return { error: "Informe ao menos um campo para atualizar o produto." };
      }

      const validado = produtoPatchSchema.safeParse(corpoCru);
      if (!validado.success) {
        return { error: validado.error.issues[0]?.message ?? "Dados inválidos para atualização." };
      }

      const camposUpdate: Record<string, unknown> = {};
      for (const chave of Object.keys(corpoCru)) {
        if (chave in validado.data) {
          camposUpdate[chave] = (validado.data as Record<string, unknown>)[chave];
        }
      }
      if (input.descricao === null) camposUpdate.descricao = null;
      if (input.marca === null) camposUpdate.marca = null;
      if (input.categoria === null) camposUpdate.categoria = null;
      camposUpdate.updated_at = new Date().toISOString();

      const { data, error } = await ctx.supabase
        .from("catalog_products")
        .update(camposUpdate)
        .eq("organization_id", ctx.organizationId)
        .eq("id", input.product_id)
        .select(COLUNAS_DO_PRODUTO)
        .maybeSingle();

      if (error) {
        if (error.code === "23505") {
          return { error: "Já existe outro produto com este código nesta organização." };
        }
        throw new Error(`crm_create_or_update_product (update): ${error.message}`);
      }
      if (!data) {
        return { error: "Produto não encontrado nesta organização." };
      }

      const prod = data as unknown as { id: string; codigo: string; preco_cents: number };
      void audit({
        action: "catalog_product.updated",
        actorUserId,
        actorApiTokenId,
        organizationId: ctx.organizationId,
        resourceType: "catalog_product",
        resourceId: prod.id,
        requestId: ctx.requestId,
        bypassedRls: true,
        metadata: {
          campos: Object.keys(camposUpdate).filter((k) => k !== "updated_at"),
          codigo: prod.codigo,
        },
      });

      return { action: "updated", product: data };
    }

    const codigoFinal =
      input.codigo?.trim() ||
      (input.nome?.trim() ? gerarCodigoAutomaticoDeProduto(input.nome.trim()) : undefined);

    const validadoCriacao = produtoCreateSchema.safeParse({
      codigo: codigoFinal,
      nome: input.nome,
      preco_cents: input.preco_cents,
      custo_cents: input.custo_cents ?? undefined,
      descricao: input.descricao ?? undefined,
      marca: input.marca ?? undefined,
      categoria: input.categoria ?? undefined,
      controla_estoque: input.controla_estoque ?? true,
      quantidade: input.quantidade ?? 0,
      ativo: input.ativo ?? true,
      imagem_url: input.imagem_url,
    });
    if (!validadoCriacao.success) {
      return {
        error:
          validadoCriacao.error.issues[0]?.message ??
          "Para criar um produto, informe codigo, nome e preco_cents válidos.",
      };
    }

    const moeda = await moedaDaOrganizacao(ctx.supabase, ctx.organizationId);
    const { fotos: _fotosIgnoradas, ...dadosProduto } = validadoCriacao.data;

    const { data, error } = await ctx.supabase
      .from("catalog_products")
      .insert({
        ...dadosProduto,
        organization_id: ctx.organizationId,
        moeda,
        origem: "manual",
      })
      .select(COLUNAS_DO_PRODUTO)
      .single();

    if (error) {
      if (error.code === "23505") {
        return { error: `Já existe um produto com o código "${validadoCriacao.data.codigo}".` };
      }
      throw new Error(`crm_create_or_update_product (insert): ${error.message}`);
    }

    const criado = data as unknown as { id: string; codigo: string; preco_cents: number };
    void audit({
      action: "catalog_product.created",
      actorUserId,
      actorApiTokenId,
      organizationId: ctx.organizationId,
      resourceType: "catalog_product",
      resourceId: criado.id,
      requestId: ctx.requestId,
      bypassedRls: true,
      metadata: {
        codigo: criado.codigo,
        preco_cents: criado.preco_cents,
        moeda,
        origem: "manual",
      },
    });

    return { action: "created", product: data };
  },
};

// ─── 2. crm_archive_or_delete_product ────────────────────────────────────────

const archiveOrDeleteProductShape = {
  product_id: z.string().uuid().describe("ID do produto no catálogo da organização."),
  mode: z
    .enum(["archive", "delete"])
    .default("archive")
    .describe("Use 'archive' para desativar sem apagar histórico ou 'delete' para excluir."),
};

export const crmArchiveOrDeleteProduct: McpToolDefinition<typeof archiveOrDeleteProductShape> = {
  name: "crm_archive_or_delete_product",
  description:
    "Desativa (ativo = false) ou exclui definitivamente um item de catalog_products da organização.",
  inputSchema: archiveOrDeleteProductShape,
  category: "write",
  requiresRole: "manager",
  requiresScope: "mcp:write",
  handler: async (input, ctx) => {
    const { actorUserId, actorApiTokenId } = atorDoContexto(ctx);

    const { data: existente, error: erroBusca } = await ctx.supabase
      .from("catalog_products")
      .select("id, codigo, nome, ativo, fotos")
      .eq("organization_id", ctx.organizationId)
      .eq("id", input.product_id)
      .maybeSingle();

    if (erroBusca) throw new Error(`crm_archive_or_delete_product: ${erroBusca.message}`);
    if (!existente) return { error: "Produto não encontrado nesta organização." };

    if (input.mode === "archive") {
      const { data: desativado, error } = await ctx.supabase
        .from("catalog_products")
        .update({ ativo: false, updated_at: new Date().toISOString() })
        .eq("organization_id", ctx.organizationId)
        .eq("id", input.product_id)
        .select(COLUNAS_DO_PRODUTO)
        .single();

      if (error) throw new Error(`crm_archive_or_delete_product (archive): ${error.message}`);

      void audit({
        action: "catalog_product.updated",
        actorUserId,
        actorApiTokenId,
        organizationId: ctx.organizationId,
        resourceType: "catalog_product",
        resourceId: input.product_id,
        requestId: ctx.requestId,
        bypassedRls: true,
        metadata: { campos: ["ativo"], ativo: false, codigo: existente.codigo },
      });

      return { action: "archived", product: desativado };
    }

    const { error: erroDelete } = await ctx.supabase
      .from("catalog_products")
      .delete()
      .eq("organization_id", ctx.organizationId)
      .eq("id", input.product_id);

    if (erroDelete) {
      if (erroDelete.code === "23503") {
        return {
          error:
            "Este produto está referenciado em outros registros e não pode ser excluído. Use mode='archive' para desativá-lo.",
        };
      }
      throw new Error(`crm_archive_or_delete_product (delete): ${erroDelete.message}`);
    }

    const fotos = Array.isArray(existente.fotos) ? (existente.fotos as string[]) : [];
    const fotosDoProduto = fotos.filter((c) =>
      fotoPertenceAoProduto(c, ctx.organizationId, input.product_id),
    );
    if (fotosDoProduto.length > 0) {
      await ctx.supabase.storage.from(BUCKET_DAS_FOTOS).remove(fotosDoProduto).catch(() => {});
    }

    void audit({
      action: "catalog_product.deleted",
      actorUserId,
      actorApiTokenId,
      organizationId: ctx.organizationId,
      resourceType: "catalog_product",
      resourceId: input.product_id,
      requestId: ctx.requestId,
      bypassedRls: true,
      metadata: { codigo: existente.codigo, nome: existente.nome },
    });

    return { action: "deleted", id: input.product_id, codigo: existente.codigo };
  },
};

// ─── 3. crm_list_and_get_proposals ───────────────────────────────────────────

const listAndGetProposalsShape = {
  proposal_id: z
    .string()
    .uuid()
    .optional()
    .describe("ID de uma proposta específica para trazer detalhes completos e itens."),
  status: z
    .enum(["rascunho", "enviando", "enviada", "aceita", "recusada", "substituida", "cancelada", "vencida"])
    .optional()
    .describe("Filtra propostas pela situação atual."),
  lead_id: z.string().uuid().optional().describe("Filtra propostas vinculadas a um negócio."),
  contact_id: z.string().uuid().optional().describe("Filtra propostas vinculadas a um contato."),
  limit: z.number().int().min(1).max(100).default(25).describe("Máximo de propostas retornadas."),
};

export const crmListAndGetProposals: McpToolDefinition<typeof listAndGetProposalsShape> = {
  name: "crm_list_and_get_proposals",
  description:
    "Lista propostas comerciais (crm_proposals) com seus respectivos itens (crm_proposal_items), filtrando por status, negócio, contato ou ID específico.",
  inputSchema: listAndGetProposalsShape,
  category: "read",
  requiresRole: "manager",
  requiresScope: "mcp:read",
  handler: async (input, ctx) => {
    const recusa = await exigirPropostasLigadas(ctx);
    if (recusa) return { error: recusa };

    let query = ctx.supabase
      .from("crm_proposals")
      .select(
        "id, numero, ano, versao, titulo, status, pricing_status, total_cents, moeda, valid_until, prazo_dias_uteis, condicoes, pagamento, resumo_comercial, template_slug, template_slug_sugerido, lead_id, contact_id, destinatario_nome, sent_at, decided_at, decision_reason, revision, created_at, updated_at",
      )
      .eq("organization_id", ctx.organizationId)
      .order("created_at", { ascending: false })
      .limit(input.limit);

    if (input.proposal_id) query = query.eq("id", input.proposal_id);
    if (input.status) query = query.eq("status", input.status);
    if (input.lead_id) query = query.eq("lead_id", input.lead_id);
    if (input.contact_id) query = query.eq("contact_id", input.contact_id);

    const { data: propostas, error } = await query;
    if (error) throw new Error(`crm_list_and_get_proposals: ${error.message}`);

    const lista = propostas ?? [];
    if (lista.length === 0) {
      return { proposals: [], total: 0 };
    }

    const ids = lista.map((p) => p.id);
    // O limite é de propostas. Uma única página de itens pode cortar o conjunto do lote.
    const { data: itens, error: erroItens, count: totalItens } = await ctx.supabase
      .from("crm_proposal_items")
      .select(
        "id, proposal_id, product_id, descricao, quantidade, preco_unitario_cents, desconto_cents, position",
        { count: "exact" },
      )
      .eq("organization_id", ctx.organizationId)
      .in("proposal_id", ids)
      .order("position", { ascending: true });

    if (erroItens || !Array.isArray(itens) || totalItens !== itens.length) {
      throw new Error("crm_list_and_get_proposals (items): Falha ao carregar os itens.");
    }

    const itensPorProposta = new Map<string, unknown[]>();
    for (const item of itens) {
      const atual = itensPorProposta.get(item.proposal_id) ?? [];
      atual.push(item);
      itensPorProposta.set(item.proposal_id, atual);
    }

    const resultado = lista.map((proposta) => ({
      ...proposta,
      items: itensPorProposta.get(proposta.id) ?? [],
    }));

    return { proposals: resultado, total: resultado.length };
  },
};

// ─── 4. crm_update_proposal_items_and_terms ──────────────────────────────────

const itemInputSchema = z.object({
  product_id: z.string().uuid().nullable().optional(),
  descricao: z.string().trim().min(1).max(500),
  quantidade: z.number().positive().default(1),
  preco_unitario_cents: z.number().int().min(0).nullable().optional(),
  desconto_cents: z.number().int().min(0).default(0),
});

const updateProposalItemsAndTermsShape = {
  proposal_id: z
    .string()
    .uuid()
    .optional()
    .describe(
      "ID da proposta em rascunho a editar. Omita para criar um novo rascunho de proposta (informando lead_id ou contact_id).",
    ),
  lead_id: z
    .string()
    .uuid()
    .optional()
    .describe(
      "ID do negócio (lead) para criar um novo rascunho de proposta ou retomar o rascunho aberto desse negócio.",
    ),
  contact_id: z
    .string()
    .uuid()
    .optional()
    .describe(
      "ID do contato/cliente quando for criar uma proposta e ainda não tiver o lead_id (o sistema localiza ou abre o negócio automaticamente).",
    ),
  titulo: z.string().trim().min(1).max(200).optional().describe("Título da proposta comercial."),
  valid_until: dataIsoFlexivelSchema
    .nullable()
    .optional()
    .describe("Data limite de validade da proposta (YYYY-MM-DD)."),
  prazo_dias_uteis: z
    .number()
    .int()
    .min(1)
    .max(365)
    .nullable()
    .optional()
    .describe("Prazo estimado de entrega em dias úteis."),
  condicoes: z
    .string()
    .trim()
    .max(4000)
    .nullable()
    .optional()
    .describe("Condições comerciais e observações gerais."),
  pagamento: z
    .string()
    .trim()
    .max(2000)
    .nullable()
    .optional()
    .describe("Termos e formas de pagamento propostos."),
  resumo_comercial: z
    .string()
    .trim()
    .max(4000)
    .nullable()
    .optional()
    .describe("Resumo executivo ou observações da proposta."),
  template_slug: z
    .string()
    .trim()
    .min(1)
    .max(100)
    .optional()
    .describe("Slug do modelo de documento confirmado para a proposta."),
  items: z
    .array(itemInputSchema)
    .min(1)
    .max(100)
    .optional()
    .describe("Lista completa de itens da proposta em rascunho."),
};

export const crmUpdateProposalItemsAndTerms: McpToolDefinition<
  typeof updateProposalItemsAndTermsShape
> = {
  name: "crm_update_proposal_items_and_terms",
  description:
    "Cria um novo rascunho de proposta comercial (via lead_id ou contact_id) ou atualiza título, validade, prazo, condições comerciais, forma de pagamento, modelo e itens (com descontos) de uma proposta em rascunho.",
  inputSchema: updateProposalItemsAndTermsShape,
  category: "write",
  requiresRole: "manager",
  requiresScope: "mcp:write",
  handler: async (input, ctx) => {
    const recusa = await exigirPropostasLigadas(ctx);
    if (recusa) return { error: recusa };

    const { actorUserId, actorApiTokenId } = atorDoContexto(ctx);

    if (input.valid_until && !dataIsoValida(input.valid_until)) {
      return { error: "valid_until inválida. Informe uma data real no formato YYYY-MM-DD." };
    }

    let proposalId = input.proposal_id;
    let nova: {
      lead_id: string;
      contact_id: string;
      titulo: string;
      moeda: string;
      condicoes: string | null;
      valid_until: string | null;
    } | null = null;

    if (!proposalId) {
      if (!input.lead_id && !input.contact_id) {
        return {
          error:
            "Informe proposal_id (para editar proposta existente) ou lead_id / contact_id (para criar ou retomar rascunho de proposta do cliente).",
        };
      }

      let leadRow: { id: string; contact_id: string | null; title: string } | null = null;

      if (input.lead_id) {
        const { data: leadData } = await ctx.supabase
          .from("crm_leads")
          .select("id, contact_id, title")
          .eq("organization_id", ctx.organizationId)
          .eq("id", input.lead_id)
          .maybeSingle();
        if (!leadData) return { error: "Negócio (lead_id) não encontrado nesta organização." };
        leadRow = leadData as { id: string; contact_id: string | null; title: string };
        if (!leadRow.contact_id && input.contact_id) {
          const { data: contato, error: erroContato } = await ctx.supabase
            .from("contacts")
            .select("id")
            .eq("organization_id", ctx.organizationId)
            .eq("id", input.contact_id)
            .maybeSingle();
          if (erroContato || !contato) return { error: "Contato não encontrado nesta organização." };
          const { data: vinculo, error: erroVinculo } = await ctx.supabase
            .from("crm_leads")
            .update({ contact_id: input.contact_id })
            .eq("organization_id", ctx.organizationId)
            .eq("id", leadRow.id)
            .is("contact_id", null)
            .select("contact_id")
            .maybeSingle();
          if (erroVinculo || vinculo?.contact_id !== input.contact_id) {
            return { error: "Não foi possível vincular o contato. Confira o negócio antes de continuar." };
          }
          leadRow.contact_id = input.contact_id;
        }
      } else if (input.contact_id) {
        const { data: contato } = await ctx.supabase
          .from("contacts")
          .select("id, name")
          .eq("organization_id", ctx.organizationId)
          .eq("id", input.contact_id)
          .maybeSingle();
        if (!contato) return { error: "Contato (contact_id) não encontrado nesta organização." };

        const { data: leadExistente, error: erroNegocio } = await ctx.supabase
          .from("crm_leads")
          .select("id, contact_id, title")
          .eq("organization_id", ctx.organizationId)
          .eq("contact_id", input.contact_id)
          .eq("status", "open")
          .order("created_at", { ascending: false })
          .limit(1)
          .maybeSingle();

        if (erroNegocio) return { error: "Não foi possível consultar o negócio deste contato." };
        if (leadExistente) {
          leadRow = leadExistente as { id: string; contact_id: string | null; title: string };
        } else {
          // Auto-cria negócio aberto no funil padrão da empresa para vincular a proposta
          const { data: pipelines } = await ctx.supabase
            .from("crm_pipelines")
            .select("id, is_default")
            .eq("organization_id", ctx.organizationId)
            .order("is_default", { ascending: false })
            .order("created_at", { ascending: true })
            .limit(1);
          const pipelineId = pipelines?.[0]?.id;
          if (!pipelineId) {
            return { error: "Nenhum funil (pipeline) encontrado nesta organização para abrir o negócio da proposta." };
          }
          const { data: stages } = await ctx.supabase
            .from("crm_stages")
            .select("id")
            .eq("organization_id", ctx.organizationId)
            .eq("pipeline_id", pipelineId)
            .order("position", { ascending: true })
            .limit(1);
          const stageId = stages?.[0]?.id;
          if (!stageId) {
            return { error: "Nenhuma etapa encontrada no funil para abrir o negócio da proposta." };
          }
          const tituloNegocio =
            input.titulo?.trim() ||
            ((contato as { name?: string | null }).name?.trim()
              ? `Proposta — ${(contato as { name: string }).name.trim()}`
              : "Negócio Comercial");
          const { data: novoLead, error: erroNovoLead } = await ctx.supabase
            .from("crm_leads")
            .insert({
              organization_id: ctx.organizationId,
              pipeline_id: pipelineId,
              stage_id: stageId,
              contact_id: input.contact_id,
              title: tituloNegocio,
              status: "open",
            })
            .select("id, contact_id, title")
            .single();
          if (erroNovoLead || !novoLead) {
            return { error: "Não foi possível criar o negócio para vincular a proposta." };
          }
          leadRow = novoLead as { id: string; contact_id: string | null; title: string };
        }
      }

      if (!leadRow || !leadRow.contact_id) {
        return {
          error:
            "Este negócio não possui um contato vinculado. Informe contact_id ou vincule um contato ao negócio antes de criar a proposta.",
        };
      }

      // Verifica se já existe rascunho aberto para este negócio
      const { data: rascunhoExistente, error: erroRascunho } = await ctx.supabase
        .from("crm_proposals")
        .select("id")
        .eq("organization_id", ctx.organizationId)
        .eq("lead_id", leadRow.id)
        .eq("status", "rascunho")
        .maybeSingle();

      if (erroRascunho) return { error: "Não foi possível verificar o rascunho deste negócio." };
      if (rascunhoExistente) {
        proposalId = rascunhoExistente.id;
      } else {
        const moeda = await moedaConfirmadaDaOrganizacao(ctx.supabase, ctx.organizationId);
        if (!moeda) return { error: "Não foi possível confirmar a moeda da organização." };
        const padroes = await buscarPadroesDaOrganizacao(ctx.supabase, ctx.organizationId);
        const fuso = await fusoDaOrganizacao(ctx.supabase, ctx.organizationId);
        const validUntilPadrao = somarDiasNoFuso(new Date(), padroes.defaultValidDays, fuso);
        const tituloInicial = input.titulo?.trim() || leadRow.title || "Proposta Comercial";

        nova = {
          lead_id: leadRow.id,
          contact_id: leadRow.contact_id,
          titulo: tituloInicial,
          condicoes: input.condicoes !== undefined ? input.condicoes : padroes.defaultConditions,
          valid_until: input.valid_until !== undefined ? input.valid_until : validUntilPadrao,
          moeda,
        };
      }
    }

    let anterior: { id: string; revision: number; moeda: string } | null = null;
    if (proposalId) {
      const { data: atual, error: erroAtual } = await ctx.supabase
        .from("crm_proposals")
        .select("id, status, moeda, revision")
        .eq("organization_id", ctx.organizationId)
        .eq("id", proposalId)
        .maybeSingle();
      if (erroAtual) return { error: "Não foi possível carregar a proposta." };
      if (!atual) return { error: "Proposta não encontrada nesta organização." };
      if (atual.status !== "rascunho") {
        return { error: "Apenas propostas em rascunho podem ser editadas." };
      }
      anterior = { id: proposalId, revision: Number(atual.revision), moeda: atual.moeda };
    }
    const moeda = anterior?.moeda ?? nova?.moeda;
    if (!moeda) return { error: "Proposta não localizada." };

    const patch: Record<string, unknown> = nova ? { ...nova } : {};
    if (input.titulo !== undefined) patch.titulo = input.titulo;
    if (input.valid_until !== undefined) patch.valid_until = input.valid_until;
    if (input.prazo_dias_uteis !== undefined) patch.prazo_dias_uteis = input.prazo_dias_uteis;
    if (input.condicoes !== undefined) patch.condicoes = input.condicoes;
    if (input.pagamento !== undefined) patch.pagamento = input.pagamento;
    if (input.resumo_comercial !== undefined) patch.resumo_comercial = input.resumo_comercial;
    if (input.template_slug !== undefined) {
      patch.template_slug = input.template_slug;
    }

    let itensResolvidos: ItemResolvido[] | null = null;

    if (input.items !== undefined) {
      const itensNormalizados: ProposalItemInput[] = input.items.map((it, idx) => ({
        product_id: it.product_id ?? null,
        descricao: it.descricao,
        quantidade: it.quantidade,
        preco_unitario_cents: it.preco_unitario_cents ?? null,
        desconto_cents: it.desconto_cents ?? 0,
        position: idx,
      }));

      const resolvido = await resolverItensDaProposta(
        ctx.supabase,
        ctx.organizationId,
        itensNormalizados,
        moeda,
      );
      if (!resolvido.ok) {
        return { error: resolvido.motivo };
      }

      patch.total_cents = resolvido.totalCents;
      patch.pricing_status = resolvido.pricingStatus;

      itensResolvidos = resolvido.itens;
    }

    const salvo = await gravarRascunho(ctx.supabase, ctx.organizationId, anterior, patch, itensResolvidos);
    if (!salvo.ok) {
      return {
        error: salvo.conflito
          ? "O rascunho ou o catálogo mudou. Consulte a proposta antes de continuar."
          : "Não foi possível gravar a proposta e seus itens.",
      };
    }
    const propostaAtualizada = salvo.proposta;
    proposalId = propostaAtualizada.id;
    const criadaAgora = nova !== null;
    if (nova) {
      await emitLeadActivity(ctx.supabase, {
        organizationId: ctx.organizationId,
        leadId: nova.lead_id,
        contactId: nova.contact_id,
        type: "proposal_drafted",
        sourceModule: "proposals",
        sourceId: proposalId,
        actor: ctx.actor,
        reason: "Rascunho de proposta criado pelo Maestro: " + nova.titulo,
      });
    }

    void resolverAvisoDeRevisaoSeProntaOuEncerrada(
      ctx.supabase,
      ctx.organizationId,
      proposalId,
    );

    void audit({
      action: criadaAgora ? "proposal.drafted" : "proposal.edited",
      actorUserId,
      actorApiTokenId,
      organizationId: ctx.organizationId,
      resourceType: "crm_proposals",
      resourceId: proposalId,
      requestId: ctx.requestId,
      bypassedRls: true,
      metadata: {
        revision: propostaAtualizada.revision,
        itens_atualizados: input.items !== undefined,
        criada_agora: criadaAgora,
      },
    });

    return {
      proposal: propostaAtualizada,
      created: criadaAgora,
      ...(itensResolvidos !== null ? { items: salvo.itens } : {}),
    };
  },
};

// ─── 5. crm_decide_proposal_status ───────────────────────────────────────────

const decideProposalStatusShape = {
  proposal_id: z.string().uuid().describe("ID da proposta comercial."),
  status: z
    .enum(["enviada", "aceita", "recusada", "cancelada"])
    .describe("Novo status desejado: 'enviada', 'aceita', 'recusada' ou 'cancelada' (descartar rascunho)."),
  reason: z
    .string()
    .trim()
    .max(1000)
    .optional()
    .describe("Motivo opcional da decisão (ex.: razão da recusa ou observação do aceite)."),
};

export const crmDecideProposalStatus: McpToolDefinition<typeof decideProposalStatusShape> = {
  name: "crm_decide_proposal_status",
  description:
    "Registra a mudança de status de uma proposta comercial em crm_proposals: marca como enviada, aceita, recusada ou cancelada.",
  inputSchema: decideProposalStatusShape,
  category: "write",
  requiresRole: "manager",
  requiresScope: "mcp:write",
  handler: async (input, ctx) => {
    const recusa = await exigirPropostasLigadas(ctx);
    if (recusa) return { error: recusa };

    const { actorUserId, actorApiTokenId } = atorDoContexto(ctx);
    const agoraIso = new Date().toISOString();

    const { data: proposta, error: erroBusca } = await ctx.supabase
      .from("crm_proposals")
      .select("*")
      .eq("organization_id", ctx.organizationId)
      .eq("id", input.proposal_id)
      .maybeSingle();

    if (erroBusca) throw new Error(`crm_decide_proposal_status: ${erroBusca.message}`);
    if (!proposta) return { error: "Proposta não encontrada nesta organização." };

    if (input.status === "cancelada") {
      if (proposta.status !== "rascunho") {
        return { error: "Apenas propostas em rascunho podem ser descartadas como canceladas." };
      }

      const { data: descartada, error } = await ctx.supabase
        .from("crm_proposals")
        .update({ status: "cancelada", updated_at: agoraIso })
        .eq("organization_id", ctx.organizationId)
        .eq("id", input.proposal_id)
        .eq("status", "rascunho")
        .select("id, status, updated_at")
        .maybeSingle();

      if (error) throw new Error(`crm_decide_proposal_status (cancel): ${error.message}`);
      if (!descartada) return { error: "O estado da proposta mudou antes do descarte." };

      void resolverAvisoDeRevisaoSeProntaOuEncerrada(
        ctx.supabase,
        ctx.organizationId,
        input.proposal_id,
        { forcar: true },
      );

      void audit({
        action: "proposal.discarded",
        actorUserId,
        actorApiTokenId,
        organizationId: ctx.organizationId,
        resourceType: "crm_proposals",
        resourceId: input.proposal_id,
        requestId: ctx.requestId,
        bypassedRls: true,
      });

      return { id: input.proposal_id, status: "cancelada" };
    }

    if (input.status === "enviada") {
      if (proposta.status !== "rascunho") {
        return {
          error: `Apenas uma proposta em rascunho pode ser marcada como enviada (situação atual: "${proposta.status}").`,
        };
      }

      const { data: itens, error: erroItens, count: totalItens } = await ctx.supabase
        .from("crm_proposal_items")
        .select("id, descricao, preco_unitario_cents", { count: "exact" })
        .eq("organization_id", ctx.organizationId)
        .eq("proposal_id", input.proposal_id);

      if (erroItens || !Array.isArray(itens) || totalItens !== itens.length) {
        return { error: "Falha ao carregar os itens." };
      }
      if (itens.length === 0) {
        return { error: "A proposta não possui itens cadastrados para ser marcada como enviada." };
      }
      if (proposta.pricing_status === "missing" || itens.some((item) => item.preco_unitario_cents == null)) {
        return { error: "Defina o preço de todos os itens antes de marcar a proposta como enviada." };
      }
      if (!proposta.template_slug) {
        return { error: "Confirme o modelo da proposta (template_slug) antes de marcá-la como enviada." };
      }

      const { data: contatoDoc } = proposta.contact_id
        ? await ctx.supabase
            .from("contacts")
            .select("name, display_name")
            .eq("organization_id", ctx.organizationId)
            .eq("id", proposta.contact_id)
            .maybeSingle()
        : { data: null };

      const documento = await montarDocumentoDaProposta(
        ctx.supabase,
        ctx.organizationId,
        proposta as never,
        contatoDoc ?? null,
      );
      if (documento && documento.camposFaltando.length > 0) {
        return {
          error: `Preencha os campos pendentes do documento antes de enviar: ${documento.camposFaltando.map((c) => c.rotulo).join(", ")}.`,
        };
      }

      const numeroEAno =
        proposta.numero != null && proposta.ano != null
          ? { numero: proposta.numero as number, ano: proposta.ano as number }
          : await alocarNumero(ctx.supabase, {
              orgId: ctx.organizationId,
              propostaId: input.proposal_id,
            });

      const { data: enviada, error: erroEnvio } = await ctx.supabase
        .from("crm_proposals")
        .update({
          status: "enviada",
          sent_at: agoraIso,
          sent_by_user_id: actorUserId,
          template_snapshot: documento ? documento.modelo : null,
          rendered_snapshot: documento
            ? { secoes: documento.secoes, variaveisFaltando: documento.pendencias }
            : null,
          updated_at: agoraIso,
        })
        .eq("organization_id", ctx.organizationId)
        .eq("id", input.proposal_id)
        .eq("status", "rascunho")
        .eq("revision", proposta.revision)
        .select("id, numero, ano, status, total_cents, sent_at")
        .maybeSingle();

      if (erroEnvio) throw new Error(`crm_decide_proposal_status (send): ${erroEnvio.message}`);
      if (!enviada) return { error: "Não foi possível marcar a proposta como enviada." };

      void resolverAvisoDeRevisaoSeProntaOuEncerrada(
        ctx.supabase,
        ctx.organizationId,
        input.proposal_id,
        { forcar: true },
      );

      if (proposta.substitui_id) {
        await ctx.supabase
          .from("crm_proposals")
          .update({ status: "substituida", updated_at: agoraIso })
          .eq("organization_id", ctx.organizationId)
          .eq("id", proposta.substitui_id)
          .eq("status", "enviada");
      }

      if (proposta.lead_id) {
        await ctx.supabase
          .from("crm_leads")
          .update({ value_cents: proposta.total_cents })
          .eq("organization_id", ctx.organizationId)
          .eq("id", proposta.lead_id);

        await emitLeadActivity(ctx.supabase, {
          organizationId: ctx.organizationId,
          leadId: proposta.lead_id,
          contactId: proposta.contact_id,
          type: "proposal_sent",
          sourceModule: "proposals",
          sourceId: input.proposal_id,
          actor: ctx.actor,
          reason: `Proposta ${numeroEAno.numero}/${numeroEAno.ano} marcada como enviada`,
        });
      }

      void audit({
        action: "proposal.sent",
        actorUserId,
        actorApiTokenId,
        organizationId: ctx.organizationId,
        resourceType: "crm_proposals",
        resourceId: input.proposal_id,
        requestId: ctx.requestId,
        bypassedRls: true,
        metadata: { numero: numeroEAno.numero, ano: numeroEAno.ano },
      });

      return enviada;
    }

    // aceita | recusada
    if (proposta.status !== "enviada") {
      return {
        error: `Só é possível aceitar ou recusar uma proposta enviada (situação atual: "${proposta.status}").`,
      };
    }

    const { data: decidida, error: erroDecisao } = await ctx.supabase
      .from("crm_proposals")
      .update({
        status: input.status,
        decided_at: agoraIso,
        decided_by_user_id: actorUserId,
        decision_reason: input.reason ?? null,
        updated_at: agoraIso,
      })
      .eq("organization_id", ctx.organizationId)
      .eq("id", input.proposal_id)
      .eq("status", "enviada")
      .select("id, status, decided_at, decision_reason, lead_id, contact_id, retorno_id")
      .maybeSingle();

    if (erroDecisao) throw new Error(`crm_decide_proposal_status (decide): ${erroDecisao.message}`);
    if (!decidida) return { error: "A proposta não está mais em estado enviada." };

    if (decidida.lead_id) {
      await emitLeadActivity(ctx.supabase, {
        organizationId: ctx.organizationId,
        leadId: decidida.lead_id,
        contactId: decidida.contact_id,
        type: input.status === "aceita" ? "proposal_accepted" : "proposal_declined",
        sourceModule: "proposals",
        sourceId: input.proposal_id,
        actor: ctx.actor,
        reason:
          input.status === "aceita"
            ? "Proposta aceita pelo cliente"
            : `Proposta recusada${input.reason ? `: ${input.reason}` : ""}`,
      });
    }

    if (decidida.retorno_id) {
      try {
        await cancelaRetornoNoCrm(
          { admin: ctx.supabase, orgId: ctx.organizationId, actor: ctx.actor },
          decidida.retorno_id,
          { motivo: `Proposta ${input.status} — retorno automático encerrado` },
        );
      } catch {
        // Best-effort: decisão já foi gravada.
      }
    }

    void audit({
      action: input.status === "aceita" ? "proposal.aceita" : "proposal.recusada",
      actorUserId,
      actorApiTokenId,
      organizationId: ctx.organizationId,
      resourceType: "crm_proposals",
      resourceId: input.proposal_id,
      requestId: ctx.requestId,
      bypassedRls: true,
    });

    return {
      id: decidida.id,
      status: decidida.status,
      decided_at: decidida.decided_at,
      decision_reason: decidida.decision_reason,
    };
  },
};

// ─── 6. crm_manage_proposal_templates ────────────────────────────────────────

const manageProposalTemplatesShape = {
  action: z
    .enum(["list", "create", "customize_base", "update", "deactivate"])
    .default("list")
    .describe(
      "Operação sobre proposal_templates: listar modelos disponíveis, criar novo, personalizar base, atualizar cópia ativa ou desativar.",
    ),
  slug: z
    .string()
    .trim()
    .min(1)
    .max(100)
    .optional()
    .describe("Slug do modelo (obrigatório em customize_base, update e deactivate)."),
  nome: z
    .string()
    .trim()
    .min(2)
    .max(80)
    .optional()
    .describe("Nome de exibição do modelo (obrigatório em create e update)."),
  descricao: z
    .string()
    .trim()
    .max(300)
    .nullable()
    .optional()
    .describe("Descrição opcional do modelo."),
  sections: z
    .array(secaoSchema)
    .min(1)
    .max(40)
    .optional()
    .describe("Seções do modelo com id, title, body, required e conditional."),
  section_order: z
    .array(z.string().max(60))
    .min(1)
    .max(40)
    .optional()
    .describe("Ordem dos IDs das seções do modelo."),
};

export const crmManageProposalTemplates: McpToolDefinition<typeof manageProposalTemplatesShape> = {
  name: "crm_manage_proposal_templates",
  description:
    "Lista, cria, personaliza a partir da base da plataforma, atualiza ou desativa modelos de proposta comercial em proposal_templates.",
  inputSchema: manageProposalTemplatesShape,
  category: "write",
  requiresRole: "manager",
  requiresScope: "mcp:write",
  handler: async (input, ctx) => {
    const recusa = await exigirPropostasLigadas(ctx);
    if (recusa) return { error: recusa };

    if (input.action === "list") {
      const templates = await listarModelosDaOrganizacao(ctx.supabase, ctx.organizationId);
      return { action: "list", templates, total: templates.length };
    }

    if (!roleAtLeast(ctx.role, "admin")) {
      throw new ApiError(
        403,
        "forbidden",
        undefined,
        ctx.requestId,
        "Apenas administradores podem criar, personalizar, atualizar ou desativar modelos de proposta.",
      );
    }

    const { actorUserId, actorApiTokenId } = atorDoContexto(ctx);

    if (input.action === "customize_base") {
      if (!input.slug || !Object.hasOwn(MODELOS_BASE, input.slug)) {
        return { error: "Informe um slug válido de modelo da plataforma para personalizar." };
      }
      const { data: ativa } = await ctx.supabase
        .from("proposal_templates")
        .select("id")
        .eq("organization_id", ctx.organizationId)
        .eq("slug", input.slug)
        .eq("is_active", true)
        .maybeSingle();
      if (ativa) {
        return { error: "Este modelo base já possui uma cópia personalizada ativa na empresa." };
      }

      const base = MODELOS_BASE[input.slug]!;
      const version = await proximaVersao(ctx.supabase, ctx.organizationId, input.slug);
      const { data: criada, error } = await ctx.supabase
        .from("proposal_templates")
        .insert({
          organization_id: ctx.organizationId,
          slug: input.slug,
          version,
          base_slug: input.slug,
          base_version: base.version,
          nome: input.nome ?? ROTULO_DO_MODELO[input.slug] ?? input.slug,
          descricao: input.descricao ?? null,
          sections: secoesParaGravar(base.sections),
          section_order: base.sectionOrder,
          is_active: true,
        })
        .select("id, slug, nome, version, is_active")
        .single();

      if (error) throw new Error(`crm_manage_proposal_templates (customize): ${error.message}`);

      void audit({
        action: "proposal_template.saved",
        actorUserId,
        actorApiTokenId,
        organizationId: ctx.organizationId,
        resourceType: "proposal_templates",
        resourceId: criada.id,
        requestId: ctx.requestId,
        bypassedRls: true,
        metadata: { slug: criada.slug, acao: "personalizar", version: criada.version },
      });

      return { action: "customized", template: criada };
    }

    if (input.action === "create") {
      if (!input.nome) {
        return { error: "Informe o nome do novo modelo de proposta." };
      }
      const secoesEntrada = input.sections ?? [SECAO_PADRAO_MODELO];
      const ordemEntrada = input.section_order ?? secoesEntrada.map((s) => s.id);
      const erros = validarModelo({
        nome: input.nome,
        descricao: input.descricao ?? null,
        sections: secoesEntrada.map((s) => ({ ...s, titleEs: null, bodyEs: null })),
        sectionOrder: ordemEntrada,
      });
      if (erros.length > 0) {
        return { error: erros[0]?.mensagem ?? "Modelo inválido.", details: erros };
      }

      let slug = slugDaEmpresa(input.nome);
      for (let n = 2; n <= 9; n++) {
        const { data: existe } = await ctx.supabase
          .from("proposal_templates")
          .select("id")
          .eq("organization_id", ctx.organizationId)
          .eq("slug", slug)
          .eq("is_active", true)
          .maybeSingle();
        if (!existe) break;
        slug = `${slugDaEmpresa(input.nome).slice(0, 57)}_${n}`;
      }

      const version = await proximaVersao(ctx.supabase, ctx.organizationId, slug);
      const { data: criada, error } = await ctx.supabase
        .from("proposal_templates")
        .insert({
          organization_id: ctx.organizationId,
          slug,
          version,
          base_slug: null,
          base_version: null,
          nome: input.nome.trim(),
          descricao: input.descricao ?? null,
          sections: secoesParaGravar(secoesEntrada),
          section_order: ordemEntrada,
          is_active: true,
        })
        .select("id, slug, nome, version, is_active")
        .single();

      if (error) {
        if (error.code === "23505") {
          return { error: "Já existe um modelo ativo com este identificador." };
        }
        throw new Error(`crm_manage_proposal_templates (create): ${error.message}`);
      }

      void audit({
        action: "proposal_template.saved",
        actorUserId,
        actorApiTokenId,
        organizationId: ctx.organizationId,
        resourceType: "proposal_templates",
        resourceId: criada.id,
        requestId: ctx.requestId,
        bypassedRls: true,
        metadata: { slug: criada.slug, acao: "novo", version: criada.version },
      });

      return { action: "created", template: criada };
    }

    if (!input.slug) {
      return { error: "Informe o slug do modelo para atualizar ou desativar." };
    }

    const { data: copiaAtiva, error: erroCopia } = await ctx.supabase
      .from("proposal_templates")
      .select("id, slug, nome, descricao, sections, section_order, version")
      .eq("organization_id", ctx.organizationId)
      .eq("slug", input.slug)
      .eq("is_active", true)
      .maybeSingle();

    if (erroCopia) throw new Error(`crm_manage_proposal_templates: ${erroCopia.message}`);
    if (!copiaAtiva) {
      return {
        error:
          "Não há cópia ativa deste modelo na organização. Caso seja um modelo base, use action='customize_base' primeiro.",
      };
    }

    if (input.action === "deactivate") {
      const { error } = await ctx.supabase
        .from("proposal_templates")
        .update({ is_active: false, updated_at: new Date().toISOString() })
        .eq("organization_id", ctx.organizationId)
        .eq("id", copiaAtiva.id);

      if (error) throw new Error(`crm_manage_proposal_templates (deactivate): ${error.message}`);

      void audit({
        action: "proposal_template.deactivated",
        actorUserId,
        actorApiTokenId,
        organizationId: ctx.organizationId,
        resourceType: "proposal_templates",
        resourceId: copiaAtiva.id,
        requestId: ctx.requestId,
        bypassedRls: true,
        metadata: { slug: input.slug },
      });

      return { action: "deactivated", slug: input.slug };
    }

    // update
    const secoesAtuais = Array.isArray(copiaAtiva.sections)
      ? (copiaAtiva.sections as Array<{
          id: string;
          title: string;
          body: string;
          required: boolean;
          conditional: boolean;
        }>)
      : [SECAO_PADRAO_MODELO];
    const secoesFinais = input.sections ?? secoesAtuais;
    const ordemFinal = input.section_order ?? copiaAtiva.section_order ?? secoesFinais.map((s) => s.id);
    const nomeFinal = input.nome ?? copiaAtiva.nome ?? ROTULO_DO_MODELO[input.slug] ?? input.slug;
    const descricaoFinal =
      input.descricao !== undefined ? input.descricao : (copiaAtiva.descricao ?? null);

    const erros = validarModelo({
      nome: nomeFinal,
      descricao: descricaoFinal,
      sections: secoesFinais.map((s) => ({ ...s, titleEs: null, bodyEs: null })),
      sectionOrder: ordemFinal,
    });
    if (erros.length > 0) {
      return { error: erros[0]?.mensagem ?? "Modelo inválido.", details: erros };
    }

    const novaVersao = await proximaVersao(ctx.supabase, ctx.organizationId, input.slug);
    const { data: atualizado, error: erroUpdate } = await ctx.supabase
      .from("proposal_templates")
      .update({
        nome: nomeFinal.trim(),
        descricao: descricaoFinal,
        sections: secoesParaGravar(secoesFinais),
        section_order: ordemFinal,
        version: novaVersao,
        updated_at: new Date().toISOString(),
      })
      .eq("organization_id", ctx.organizationId)
      .eq("id", copiaAtiva.id)
      .select("id, slug, nome, version, is_active")
      .single();

    if (erroUpdate) throw new Error(`crm_manage_proposal_templates (update): ${erroUpdate.message}`);

    void audit({
      action: "proposal_template.saved",
      actorUserId,
      actorApiTokenId,
      organizationId: ctx.organizationId,
      resourceType: "proposal_templates",
      resourceId: copiaAtiva.id,
      requestId: ctx.requestId,
      bypassedRls: true,
      metadata: { slug: input.slug, version: novaVersao },
    });

    return { action: "updated", template: atualizado };
  },
};

// ─── 7. crm_list_financial_entries ───────────────────────────────────────────

const listFinancialEntriesShape = {
  type: z
    .enum(["in", "out", "income", "expense"])
    .optional()
    .describe("Filtra por direção: 'income'/'in' (receita) ou 'expense'/'out' (despesa)."),
  status: z
    .enum(["pending", "paid"])
    .optional()
    .describe("Filtra por situação do lançamento ('pending' ou 'paid')."),
  from_date: dataIsoFlexivelSchema
    .optional()
    .describe("Data inicial do filtro (YYYY-MM-DD, aplicada sobre due_date/entry_date)."),
  to_date: dataIsoFlexivelSchema
    .optional()
    .describe("Data final do filtro (YYYY-MM-DD)."),
  account_id: z.string().uuid().optional().describe("Filtra por conta financeira."),
  account_plan_id: z
    .string()
    .uuid()
    .optional()
    .describe("Filtra por categoria / plano de contas."),
  supplier_id: z.string().uuid().optional().describe("Filtra por fornecedor vinculado."),
  contact_id: z
    .string()
    .uuid()
    .optional()
    .describe("Filtra lançamentos ligados às vendas/comandas ou fornecedor deste contato."),
  limit: z.number().int().min(1).max(200).default(50).describe("Máximo de lançamentos."),
};

export const crmListFinancialEntries: McpToolDefinition<typeof listFinancialEntriesShape> = {
  name: "crm_list_financial_entries",
  description:
    "Lista lançamentos financeiros (financial_entries) da organização filtrando por tipo (income/expense), status (pending/paid), período, conta, contato ou categoria.",
  inputSchema: listFinancialEntriesShape,
  category: "read",
  requiresRole: "manager",
  requiresScope: "mcp:read",
  handler: async (input, ctx) => {
    const direcao = normalizarDirecaoFinanceira(input.type);

    let saleIdsDoContato: string[] | null = null;
    let supplierIdsDoContato: string[] | null = null;
    if (input.contact_id) {
      const [vendasRes, fornRes] = await Promise.all([
        ctx.supabase
          .from("sales")
          .select("id")
          .eq("organization_id", ctx.organizationId)
          .eq("contact_id", input.contact_id),
        ctx.supabase
          .from("erp_suppliers")
          .select("id")
          .eq("organization_id", ctx.organizationId)
          .eq("contact_id", input.contact_id),
      ]);
      saleIdsDoContato = (vendasRes.data ?? []).map((s) => s.id);
      supplierIdsDoContato = !fornRes.error ? (fornRes.data ?? []).map((f) => f.id) : [];

      if (saleIdsDoContato.length === 0 && supplierIdsDoContato.length === 0) {
        return { entries: [], total: 0 };
      }
    }

    let query = ctx.supabase
      .from("financial_entries")
      .select(
        "id, direction, status, origin, amount_cents, currency, description, entry_date, due_date, competence_date, paid_at, account_id, account_plan_id, supplier_id, sale_id, recurring_entry_id, created_at",
      )
      .eq("organization_id", ctx.organizationId)
      .order("entry_date", { ascending: false })
      .order("created_at", { ascending: false })
      .limit(input.limit);

    if (direcao) query = query.eq("direction", direcao);
    if (input.status) query = query.eq("status", input.status);
    if (input.account_id) query = query.eq("account_id", input.account_id);
    if (input.account_plan_id) query = query.eq("account_plan_id", input.account_plan_id);
    if (input.supplier_id) query = query.eq("supplier_id", input.supplier_id);
    if (input.from_date) query = query.gte("entry_date", input.from_date);
    if (input.to_date) query = query.lte("entry_date", input.to_date);

    if (saleIdsDoContato !== null && supplierIdsDoContato !== null) {
      if (saleIdsDoContato.length > 0 && supplierIdsDoContato.length > 0) {
        query = query.or(
          `sale_id.in.(${saleIdsDoContato.join(",")}),supplier_id.in.(${supplierIdsDoContato.join(",")})`,
        );
      } else if (saleIdsDoContato.length > 0) {
        query = query.in("sale_id", saleIdsDoContato);
      } else {
        query = query.in("supplier_id", supplierIdsDoContato);
      }
    }

    const [{ data, error }, contasRes, planosRes] = await Promise.all([
      query,
      ctx.supabase
        .from("financial_accounts")
        .select("id, name")
        .eq("organization_id", ctx.organizationId),
      ctx.supabase
        .from("account_plans")
        .select("id, code, name, dre_group")
        .eq("organization_id", ctx.organizationId),
    ]);
    if (error) {
      if (erroTabelaModuloAusente(error)) {
        return { error: "As tabelas do módulo financeiro ainda não estão provisionadas." };
      }
      throw new Error(`crm_list_financial_entries: ${error.message}`);
    }

    const mapaContas = new Map((contasRes.data ?? []).map((c) => [c.id, { name: c.name }]));
    const mapaPlanos = new Map(
      (planosRes.data ?? []).map((p) => [
        p.id,
        { code: p.code, name: p.name, dre_group: p.dre_group },
      ]),
    );

    const entries = (data ?? []).map((row) => ({
      ...row,
      financial_accounts: row.account_id ? (mapaContas.get(row.account_id) ?? null) : null,
      account_plans: row.account_plan_id ? (mapaPlanos.get(row.account_plan_id) ?? null) : null,
    }));
    return { entries, total: entries.length };
  },
};

// ─── 8. crm_create_financial_entry ───────────────────────────────────────────

const createFinancialEntryShape = {
  type: z
    .enum(["in", "out", "income", "expense"])
    .describe("Tipo do lançamento: 'income'/'in' para receita ou 'expense'/'out' para despesa."),
  amount_cents: z
    .number()
    .int()
    .min(1)
    .max(1_000_000_000)
    .describe("Valor em centavos (inteiro positivo)."),
  description: z.string().trim().min(1).max(300).describe("Descrição clara do lançamento."),
  account_id: z
    .string()
    .uuid()
    .optional()
    .describe("ID da conta financeira (ou omita se informar payment_method_id com conta vinculada)."),
  payment_method_id: z
    .string()
    .uuid()
    .optional()
    .describe("ID da forma de pagamento opcional para resolver automaticamente a conta financeira."),
  account_plan_id: z
    .string()
    .uuid()
    .nullable()
    .optional()
    .describe("ID do plano de contas / categoria DRE."),
  supplier_id: z
    .string()
    .uuid()
    .nullable()
    .optional()
    .describe("ID do fornecedor em erp_suppliers, quando aplicável."),
  contact_id: z
    .string()
    .uuid()
    .optional()
    .describe("ID do contato relacionado (se vinculado a fornecedor, preenche automaticamente)."),
  due_date: dataIsoFlexivelSchema
    .optional()
    .describe("Data de vencimento (YYYY-MM-DD)."),
  entry_date: dataIsoFlexivelSchema
    .optional()
    .describe("Data de lançamento (YYYY-MM-DD; padrão hoje)."),
  competence_date: dataIsoFlexivelSchema
    .optional()
    .describe("Data de competência contábil (YYYY-MM-DD)."),
  paid: z
    .boolean()
    .default(false)
    .describe("Se verdadeiro, já nasce liquidado (status='paid'); caso contrário nasce 'pending'."),
  paid_date: dataIsoFlexivelSchema
    .optional()
    .describe("Data efetiva de pagamento/recebimento quando paid=true (YYYY-MM-DD)."),
};

export const crmCreateFinancialEntry: McpToolDefinition<typeof createFinancialEntryShape> = {
  name: "crm_create_financial_entry",
  description:
    "Lança uma receita ou despesa manual em financial_entries com valor em centavos, conta financeira, forma de pagamento, plano de contas DRE, vencimento e status pago/pendente.",
  inputSchema: createFinancialEntryShape,
  category: "write",
  requiresRole: "manager",
  requiresScope: "mcp:write",
  handler: async (input, ctx) => {
    const { actorUserId, actorApiTokenId } = atorDoContexto(ctx);
    const direction = normalizarDirecaoFinanceira(input.type)!;
    const hoje = hojeIsoUtc();

    for (const [rotulo, valor] of [
      ["due_date", input.due_date],
      ["entry_date", input.entry_date],
      ["competence_date", input.competence_date],
      ["paid_date", input.paid_date],
    ] as const) {
      if (valor !== undefined && !dataIsoValida(valor)) {
        return { error: `Campo ${rotulo} inválido. Use uma data real YYYY-MM-DD.` };
      }
    }

    // Sem classificação válida nem mesmo a criação automática de conta deve prosseguir.
    const recusaPlano = await conferirPlanoDoLancamento(
      ctx.supabase, ctx.organizationId, input.account_plan_id, direction,
    );
    if (recusaPlano) return { error: recusaPlano.mensagem };

    const moeda = await moedaConfirmadaDaOrganizacao(ctx.supabase, ctx.organizationId);
    if (!moeda) return { error: "Não foi possível confirmar a moeda da organização." };

    let accountId = input.account_id ?? null;
    if (input.payment_method_id) {
      const { data: forma } = await ctx.supabase
        .from("payment_methods")
        .select("id, account_id, is_active")
        .eq("organization_id", ctx.organizationId)
        .eq("id", input.payment_method_id)
        .maybeSingle();
      if (!forma || !forma.is_active || !forma.account_id) {
        return {
          error:
            "Forma de pagamento não encontrada, inativa ou sem conta financeira vinculada. Informe account_id.",
        };
      }
      if (accountId && accountId !== forma.account_id) {
        return { error: "A conta informada não corresponde à conta da forma de pagamento." };
      }
      accountId = forma.account_id;
    }

    if (!accountId) {
      const { data: contasAtivas, error: erroContas } = await ctx.supabase
        .from("financial_accounts")
        .select("id, name")
        .eq("organization_id", ctx.organizationId)
        .eq("is_active", true)
        .eq("currency", moeda)
        .order("created_at", { ascending: true })
        .limit(10);

      if (erroContas || !contasAtivas) {
        return { error: "Não foi possível consultar as contas financeiras." };
      }
      const listaContas = contasAtivas as Array<{ id: string; name: string }>;
      if (listaContas.length === 1 && listaContas[0]) {
        accountId = listaContas[0].id;
      } else if (listaContas.length > 1) {
        const descMin = input.description.toLowerCase();
        const casouPorNome = listaContas.find((c) => descMin.includes(c.name.toLowerCase()));
        accountId = (casouPorNome ?? listaContas[0])!.id;
      } else {
        // Não abrir outro caixa se já existe uma conta ativa em moeda diferente.
        const { data: outras, error: erroBusca } = await ctx.supabase
          .from("financial_accounts")
          .select("id")
          .eq("organization_id", ctx.organizationId)
          .eq("is_active", true)
          .limit(1);
        if (erroBusca || !outras) return { error: "Não foi possível consultar as contas financeiras." };
        if (outras.length) {
          return { error: "Indique uma conta ativa na moeda da organização." };
        }
        const { data: contaCriada, error: erroContaPadrao } = await ctx.supabase
          .from("financial_accounts")
          .insert({
            organization_id: ctx.organizationId,
            name: "Caixa Principal",
            kind: "bank",
            currency: moeda,
            opening_balance_cents: 0,
            is_active: true,
          })
          .select("id")
          .single();
        if (erroContaPadrao || !contaCriada) {
          return {
            error: "Informe account_id ou um payment_method_id vinculado a uma conta ativa.",
          };
        }
        accountId = contaCriada.id;
      }
    }

    const recusa = await conferirContaDoLancamento(ctx.supabase, ctx.organizationId, accountId, moeda);
    if (recusa) return { error: recusa.mensagem };

    let supplierId = input.supplier_id ?? null;
    if (!supplierId && input.contact_id) {
      const { data: fornContato } = await ctx.supabase
        .from("erp_suppliers")
        .select("id")
        .eq("organization_id", ctx.organizationId)
        .eq("contact_id", input.contact_id)
        .limit(1)
        .maybeSingle();
      if (fornContato) supplierId = fornContato.id;
    } else if (supplierId) {
      const { data: forn } = await ctx.supabase
        .from("erp_suppliers")
        .select("id")
        .eq("organization_id", ctx.organizationId)
        .eq("id", supplierId)
        .maybeSingle();
      if (!forn) return { error: "Fornecedor não encontrado nesta organização." };
    }

    const dataLancamento = input.entry_date ?? input.due_date ?? hoje;
    const dataCompetencia = input.competence_date ?? dataLancamento;
    const jaPago = input.paid === true || Boolean(input.paid_date);
    const pagoEm = jaPago
      ? input.paid_date
        ? `${input.paid_date}T12:00:00.000Z`
        : new Date().toISOString()
      : null;

    const { data: criado, error } = await ctx.supabase
      .from("financial_entries")
      .insert({
        organization_id: ctx.organizationId,
        account_id: accountId,
        account_plan_id: input.account_plan_id ?? null,
        supplier_id: supplierId,
        direction,
        amount_cents: input.amount_cents,
        currency: moeda,
        description: input.description,
        entry_date: dataLancamento,
        competence_date: dataCompetencia,
        due_date: input.due_date ?? null,
        status: jaPago ? "paid" : "pending",
        paid_at: pagoEm,
        origin: "manual",
        created_by_user_id: actorUserId,
      })
      .select(
        "id, direction, status, amount_cents, currency, description, entry_date, due_date, competence_date, paid_at, account_id, account_plan_id, supplier_id",
      )
      .single();

    if (error) {
      if (erroTabelaModuloAusente(error)) {
        return { error: "As tabelas do módulo financeiro não estão instaladas." };
      }
      throw new Error(`crm_create_financial_entry: ${error.message}`);
    }

    void audit({
      action: "financeiro.lancamento_criado",
      actorUserId,
      actorApiTokenId,
      organizationId: ctx.organizationId,
      resourceType: "financial_entry",
      resourceId: criado.id,
      requestId: ctx.requestId,
      bypassedRls: true,
      metadata: {
        direction: criado.direction,
        amount_cents: criado.amount_cents,
        status: criado.status,
      },
    });

    return { entry: criado };
  },
};

// ─── 9. crm_update_or_settle_financial_entry ─────────────────────────────────

const updateOrSettleFinancialEntryShape = {
  entry_id: z.string().uuid().describe("ID do lançamento em financial_entries."),
  settle: z
    .boolean()
    .optional()
    .describe("Se verdadeiro, dá baixa no lançamento marcando-o como pago/recebido (status='paid')."),
  due_date: z
    .preprocess(normalizarDataIsoFlexivel, z.string().regex(DATA_ISO_REGEX, "Use YYYY-MM-DD."))
    .nullable()
    .optional()
    .describe("Nova data de vencimento (YYYY-MM-DD)."),
  competence_date: z
    .preprocess(normalizarDataIsoFlexivel, z.string().regex(DATA_ISO_REGEX, "Use YYYY-MM-DD."))
    .nullable()
    .optional()
    .describe("Nova data de competência (YYYY-MM-DD)."),
  account_plan_id: z
    .string()
    .uuid()
    .nullable()
    .optional()
    .describe("Novo plano de contas / categoria DRE."),
  supplier_id: z
    .string()
    .uuid()
    .nullable()
    .optional()
    .describe("Fornecedor vinculado ao lançamento."),
  amount_cents: z
    .number()
    .int()
    .min(1)
    .max(1_000_000_000)
    .optional()
    .describe("Novo valor em centavos (permitido apenas enquanto o lançamento estiver pendente e manual)."),
  description: z
    .string()
    .trim()
    .min(1)
    .max(300)
    .optional()
    .describe("Nova descrição (permitida apenas enquanto pendente e manual)."),
};

const CAMPOS_LANCAMENTO =
  "id, direction, status, origin, amount_cents, currency, description, entry_date, due_date, competence_date, paid_at, account_id, account_plan_id, supplier_id";

export const crmUpdateOrSettleFinancialEntry: McpToolDefinition<
  typeof updateOrSettleFinancialEntryShape
> = {
  name: "crm_update_or_settle_financial_entry",
  description:
    "Dá baixa (pago/recebido) ou atualiza vencimento, competência, categoria DRE, fornecedor ou valor (se pendente) de um lançamento em financial_entries.",
  inputSchema: updateOrSettleFinancialEntryShape,
  category: "write",
  requiresRole: "manager",
  requiresScope: "mcp:write",
  handler: async (input, ctx) => {
    const { actorUserId, actorApiTokenId } = atorDoContexto(ctx);

    const { data: atual, error: erroAtual } = await ctx.supabase
      .from("financial_entries")
      .select(`${CAMPOS_LANCAMENTO}, updated_at`)
      .eq("organization_id", ctx.organizationId)
      .eq("id", input.entry_id)
      .maybeSingle();

    if (erroAtual) throw new Error(`crm_update_or_settle_financial_entry: ${erroAtual.message}`);
    if (!atual) return { error: "Lançamento financeiro não encontrado nesta organização." };
    if (atual.origin === "manual" && atual.status !== "paid") {
      const vinculos = await lancamentosComObrigacao(ctx.supabase, ctx.organizationId, [input.entry_id]);
      if (!vinculos) return { error: "Não foi possível verificar a origem do lançamento." };
      if (vinculos.has(input.entry_id)) return { error: AVISO_OBRIGACAO };
    }

    if (input.due_date && !dataIsoValida(input.due_date)) {
      return { error: "due_date inválida. Use o formato YYYY-MM-DD." };
    }
    if (input.competence_date && !dataIsoValida(input.competence_date)) {
      return { error: "competence_date inválida. Use o formato YYYY-MM-DD." };
    }

    if (
      (input.amount_cents !== undefined || input.description !== undefined) &&
      (atual.status === "paid" || atual.origin !== "manual")
    ) {
      return {
        error:
          "Só é possível alterar valor e descrição de lançamentos manuais pendentes. Confira a classificação e a origem.",
      };
    }

    const recusaPlano = await conferirPlanoDoLancamento(
      ctx.supabase, ctx.organizationId, input.account_plan_id, atual.direction,
    );
    if (recusaPlano) return { error: recusaPlano.mensagem };

    if (input.supplier_id) {
      const { data: forn } = await ctx.supabase
        .from("erp_suppliers")
        .select("id")
        .eq("organization_id", ctx.organizationId)
        .eq("id", input.supplier_id)
        .maybeSingle();
      if (!forn) return { error: "Fornecedor inválido para esta organização." };
    }

    const mudancas: Record<string, unknown> = {};
    if (input.due_date !== undefined) mudancas.due_date = input.due_date;
    if (input.competence_date !== undefined) mudancas.competence_date = input.competence_date;
    if (input.account_plan_id !== undefined) mudancas.account_plan_id = input.account_plan_id;
    if (input.supplier_id !== undefined) mudancas.supplier_id = input.supplier_id;
    if (input.amount_cents !== undefined) mudancas.amount_cents = input.amount_cents;
    if (input.description !== undefined) mudancas.description = input.description;

    const vaiLiquidar = input.settle === true && atual.status !== "paid";
    if (Object.keys(mudancas).length === 0 && input.settle !== true) {
      return { error: "Informe settle=true ou pelo menos um campo para atualizar." };
    }

    if (vaiLiquidar) {
      const recusa = await conferirContaDoLancamento(
        ctx.supabase,
        ctx.organizationId,
        atual.account_id,
        atual.currency,
      );
      if (recusa) return { error: recusa.mensagem };
    }

    const { updated_at: versao, ...anterior } = atual;
    let final = anterior;
    const campos = Object.keys(mudancas);
    if (campos.length > 0 || vaiLiquidar) {
      // A edição e a baixa têm de atingir juntas a mesma versão que foi conferida.
      const agora = new Date().toISOString();
      const { data: gravado, error } = await ctx.supabase
        .from("financial_entries")
        .update({
          ...mudancas,
          ...(vaiLiquidar ? { status: "paid", paid_at: agora } : {}),
          updated_at: agora,
        })
        .eq("organization_id", ctx.organizationId)
        .eq("id", input.entry_id)
        .eq("status", atual.status)
        .eq("origin", atual.origin)
        .eq("account_id", atual.account_id)
        .eq("currency", atual.currency)
        .eq("amount_cents", atual.amount_cents)
        .eq("direction", atual.direction)
        .eq("updated_at", versao)
        .select(CAMPOS_LANCAMENTO)
        .maybeSingle();
      if (error) {
        return {
          error: "Não foi possível atualizar o lançamento. Consulte o caixa antes de tentar de novo.",
        };
      }
      if (!gravado) {
        return {
          error: "O lançamento mudou ou não está mais disponível. Confira o caixa antes de continuar.",
        };
      }
      final = gravado;
    }

    if (campos.length > 0) {
      void audit({
        action: "financeiro.lancamento_classificado",
        actorUserId,
        actorApiTokenId,
        organizationId: ctx.organizationId,
        resourceType: "financial_entry",
        resourceId: input.entry_id,
        requestId: ctx.requestId,
        bypassedRls: true,
        metadata: { campos },
      });
    }

    if (vaiLiquidar) {
      void audit({
        action: "financeiro.lancamento_pago",
        actorUserId,
        actorApiTokenId,
        organizationId: ctx.organizationId,
        resourceType: "financial_entry",
        resourceId: input.entry_id,
        requestId: ctx.requestId,
        bypassedRls: true,
        metadata: {
          amount_cents: final.amount_cents,
          direction: final.direction,
        },
      });
    }

    return {
      entry: final,
      settled: vaiLiquidar,
      already_paid: input.settle === true && atual.status === "paid",
    };
  },
};

// ─── 10. crm_delete_financial_entry ──────────────────────────────────────────

const deleteFinancialEntryShape = {
  entry_id: z.string().uuid().describe("ID do lançamento manual pendente a excluir."),
};

export const crmDeleteFinancialEntry: McpToolDefinition<typeof deleteFinancialEntryShape> = {
  name: "crm_delete_financial_entry",
  description:
    "Exclui apenas lançamentos financeiros manuais pendentes sem vínculo com obrigações.",
  inputSchema: deleteFinancialEntryShape,
  category: "write",
  requiresRole: "manager",
  requiresScope: "mcp:write",
  handler: async (input, ctx) => {
    const { actorUserId, actorApiTokenId } = atorDoContexto(ctx);

    const { data: atual, error: erroBusca } = await ctx.supabase
      .from("financial_entries")
      .select("id, status, origin, amount_cents, direction, account_id, currency, updated_at")
      .eq("organization_id", ctx.organizationId)
      .eq("id", input.entry_id)
      .maybeSingle();

    if (erroBusca) return { error: "Não foi possível consultar o lançamento." };
    if (!atual) return { error: "Lançamento financeiro não encontrado nesta organização." };
    if (atual.origin === "manual" && atual.status !== "paid") {
      const vinculos = await lancamentosComObrigacao(ctx.supabase, ctx.organizationId, [input.entry_id]);
      if (!vinculos) return { error: "Não foi possível verificar a origem do lançamento." };
      if (vinculos.has(input.entry_id)) return { error: AVISO_OBRIGACAO };
    }

    if (atual.status === "paid") {
      return {
        error:
          "Lançamento pago não pode ser apagado. Registre um lançamento contrário para estornar o efeito no caixa.",
      };
    }
    if (atual.origin !== "manual") {
      return {
        error:
          atual.origin === "recurring"
            ? "Este lançamento é recorrente. Para interromper os próximos, desative a recorrência no catálogo financeiro."
            : "Este lançamento foi gerado automaticamente. Confira a operação de origem.",
      };
    }

    const { data: removido, error } = await ctx.supabase
      .from("financial_entries")
      .delete()
      .eq("organization_id", ctx.organizationId)
      .eq("id", input.entry_id)
      .eq("status", "pending")
      .eq("origin", "manual")
      .eq("account_id", atual.account_id)
      .eq("currency", atual.currency)
      .eq("amount_cents", atual.amount_cents)
      .eq("direction", atual.direction)
      .eq("updated_at", atual.updated_at)
      .select("id")
      .maybeSingle();

    if (error) return { error: "Não foi possível remover o lançamento. Confira o caixa." };
    if (!removido) {
      return { error: "O lançamento mudou ou já foi removido. Confira o caixa antes de continuar." };
    }

    void audit({
      action: "financeiro.lancamento_removido",
      actorUserId,
      actorApiTokenId,
      organizationId: ctx.organizationId,
      resourceType: "financial_entry",
      resourceId: input.entry_id,
      requestId: ctx.requestId,
      bypassedRls: true,
      metadata: { amount_cents: atual.amount_cents },
    });

    return { id: input.entry_id, removed: true };
  },
};

// ─── 11. crm_list_financial_catalog_and_accounts ─────────────────────────────

const listFinancialCatalogAndAccountsShape = {
  include_inactive: z
    .boolean()
    .default(false)
    .describe("Se verdadeiro, inclui contas, formas e recorrências inativas."),
  budget_month: z
    .string()
    .optional()
    .describe("Mês de competência opcional (YYYY-MM ou YYYY-MM-01) para filtrar financial_budgets."),
};

export const crmListFinancialCatalogAndAccounts: McpToolDefinition<
  typeof listFinancialCatalogAndAccountsShape
> = {
  name: "crm_list_financial_catalog_and_accounts",
  description:
    "Lista contas financeiras (financial_accounts), formas de pagamento (payment_methods), planos de contas (account_plans), recorrências (recurring_entries) e metas de orçamento (financial_budgets).",
  inputSchema: listFinancialCatalogAndAccountsShape,
  category: "read",
  requiresRole: "manager",
  requiresScope: "mcp:read",
  handler: async (input, ctx) => {
    let mesOrcamento: string | null = null;
    if (input.budget_month) {
      mesOrcamento = normalizarMesOrcamento(input.budget_month);
      if (!mesOrcamento) {
        return { error: "budget_month inválido. Use o formato YYYY-MM." };
      }
    }

    let qContas = ctx.supabase
      .from("financial_accounts")
      .select("id, name, kind, opening_balance_cents, currency, is_active, created_at")
      .eq("organization_id", ctx.organizationId)
      .order("name", { ascending: true });

    let qFormas = ctx.supabase
      .from("payment_methods")
      .select("id, name, account_id, is_active, created_at")
      .eq("organization_id", ctx.organizationId)
      .order("name", { ascending: true });

    let qPlanos = ctx.supabase
      .from("account_plans")
      .select("id, code, name, direction, dre_group, is_active, created_at")
      .eq("organization_id", ctx.organizationId)
      .order("name", { ascending: true });

    let qRecorrencias = ctx.supabase
      .from("recurring_entries")
      .select(
        "id, name, account_id, account_plan_id, supplier_id, direction, amount_cents, currency, day_of_month, is_active, created_at",
      )
      .eq("organization_id", ctx.organizationId)
      .order("day_of_month", { ascending: true });

    let qOrcamentos = ctx.supabase
      .from("financial_budgets")
      .select("id, account_plan_id, period_month, budget_cents, currency, notes, updated_at")
      .eq("organization_id", ctx.organizationId)
      .order("period_month", { ascending: false })
      .limit(200);

    if (!input.include_inactive) {
      qContas = qContas.eq("is_active", true);
      qFormas = qFormas.eq("is_active", true);
      qPlanos = qPlanos.eq("is_active", true);
      qRecorrencias = qRecorrencias.eq("is_active", true);
    }
    if (mesOrcamento) {
      qOrcamentos = qOrcamentos.eq("period_month", mesOrcamento);
    }

    const [contasRes, formasRes, planosRes, recRes, orcRes, payHooksRes] = await Promise.all([
      qContas,
      qFormas,
      qPlanos,
      qRecorrencias,
      qOrcamentos,
      ctx.supabase
        .from("payment_webhook_endpoints")
        .select(
          "id, name, gateway_provider, path_token, account_id, account_plan_id, pipeline_id, won_stage_id, send_welcome_whatsapp, is_active, events_processed, last_event_at",
        )
        .eq("organization_id", ctx.organizationId)
        .order("created_at", { ascending: false }),
    ]);

    for (const r of [contasRes, formasRes, planosRes, recRes]) {
      if (r.error) {
        if (erroTabelaModuloAusente(r.error)) {
          return { error: "As tabelas do módulo financeiro não estão instaladas." };
        }
        throw new Error(`crm_list_financial_catalog_and_accounts: ${r.error.message}`);
      }
    }

    if (orcRes.error && !erroTabelaModuloAusente(orcRes.error)) {
      throw new Error(`crm_list_financial_catalog_and_accounts: ${orcRes.error.message}`);
    }

    const mapaPlanos = new Map(
      (planosRes.data ?? []).map((p) => [
        p.id,
        { code: p.code, name: p.name, direction: p.direction, dre_group: p.dre_group },
      ]),
    );

    const budgets = (!orcRes.error ? (orcRes.data ?? []) : []).map((b) => ({
      ...b,
      account_plans: mapaPlanos.get(b.account_plan_id) ?? null,
    }));

    const appBase = (process.env.NEXT_PUBLIC_APP_URL || "http://localhost:3000").replace(
      /\/+$/,
      "",
    );
    const paymentWebhooks = (!payHooksRes.error ? (payHooksRes.data ?? []) : []).map((w) => ({
      ...w,
      webhook_url: `${appBase}/api/v1/webhooks/payment/${String((w as { path_token: string }).path_token)}`,
    }));

    return {
      accounts: contasRes.data ?? [],
      payment_methods: formasRes.data ?? [],
      account_plans: planosRes.data ?? [],
      recurring_entries: recRes.data ?? [],
      budgets,
      payment_webhooks: paymentWebhooks,
    };
  },
};

// ─── 12. crm_get_financial_executive_summary ─────────────────────────────────

const getFinancialExecutiveSummaryShape = {
  from_date: dataIsoFlexivelSchema
    .optional()
    .describe("Data inicial do período (YYYY-MM-DD; padrão primeiro dia do mês atual)."),
  to_date: dataIsoFlexivelSchema
    .optional()
    .describe("Data final do período (YYYY-MM-DD; padrão hoje)."),
  regime: z
    .enum(["competencia", "caixa"])
    .default("competencia")
    .describe("Regime de apuração do agrupamento DRE ('competencia' ou 'caixa')."),
};

interface TotaisExecutivoMoeda {
  receitas_realizadas_cents: number;
  a_receber_cents: number;
  despesas_pagas_cents: number;
  a_pagar_cents: number;
  inadimplencia_receber_cents: number;
  atrasos_pagar_cents: number;
  saldo_liquido_realizado_cents: number;
  saldo_projetado_periodo_cents: number;
  dre_por_grupo: Array<{
    dre_group: string;
    rotulo: string;
    direction: string;
    total_cents: number;
  }>;
}

export const crmGetFinancialExecutiveSummary: McpToolDefinition<
  typeof getFinancialExecutiveSummaryShape
> = {
  name: "crm_get_financial_executive_summary",
  description:
    "Calcula o resumo executivo financeiro da organização no período, separado por moeda: receitas realizadas, a receber, despesas pagas, a pagar, inadimplência, saldo líquido, saldos de contas e agrupamento DRE por categoria.",
  inputSchema: getFinancialExecutiveSummaryShape,
  category: "read",
  requiresRole: "manager",
  requiresScope: "mcp:read",
  handler: async (input, ctx) => {
    const hoje = hojeIsoUtc();
    const de = input.from_date ?? primeiroDiaDoMesUtc();
    const ate = input.to_date ?? hoje;

    if (!dataIsoValida(de) || !dataIsoValida(ate) || de > ate) {
      return { error: "Período inválido. Verifique from_date e to_date (YYYY-MM-DD)." };
    }

    const [lancamentosRes, contasRes, planosRes, dreRpcRes, orcamentosRes] = await Promise.all([
      lerConjunto((inicio, fim) =>
        ctx.supabase
          .from("financial_entries")
          .select(
            "id, account_id, direction, status, amount_cents, currency, entry_date, due_date, competence_date, paid_at, account_plan_id",
            { count: "exact" },
          )
          .eq("organization_id", ctx.organizationId)
          .order("id")
          .range(inicio, fim),
      ),
      lerConjunto((inicio, fim) =>
        ctx.supabase
          .from("financial_accounts")
          .select("id, name, kind, currency, opening_balance_cents, is_active", { count: "exact" })
          .eq("organization_id", ctx.organizationId)
          .eq("is_active", true)
          .order("id")
          .range(inicio, fim),
      ),
      lerConjunto((inicio, fim) =>
        ctx.supabase
          .from("account_plans")
          .select("id, dre_group, name, direction", { count: "exact" })
          .eq("organization_id", ctx.organizationId)
          .order("id")
          .range(inicio, fim),
      ),
      ctx.supabase.rpc("fn_dre_gerencial", {
        p_org: ctx.organizationId,
        p_de: de,
        p_ate: ate,
        p_regime: input.regime,
      }),
      lerConjunto((inicio, fim) =>
        ctx.supabase
          .from("financial_budgets")
          .select("id, account_plan_id, budget_cents, currency, period_month", { count: "exact" })
          .eq("organization_id", ctx.organizationId)
          .gte("period_month", `${de.slice(0, 7)}-01`)
          .lte("period_month", `${ate.slice(0, 7)}-01`)
          .order("id")
          .range(inicio, fim),
      ),
    ]);

    if (lancamentosRes.error && erroTabelaModuloAusente(lancamentosRes.error)) {
      return { error: "As tabelas do módulo financeiro não estão instaladas." };
    }
    if (lancamentosRes.error || contasRes.error || planosRes.error || orcamentosRes.error) {
      return { error: "Não foi possível confirmar todos os dados do resumo financeiro." };
    }

    const mapaPlanos = new Map((planosRes.data ?? []).map((p) => [p.id, p]));

    const porMoeda: Record<string, TotaisExecutivoMoeda> = {};
    const garantirMoeda = (moedaCrua: string | null | undefined): TotaisExecutivoMoeda => {
      const m = (moedaCrua || "BRL").toUpperCase();
      let bloco = porMoeda[m];
      if (!bloco) {
        bloco = {
          receitas_realizadas_cents: 0,
          a_receber_cents: 0,
          despesas_pagas_cents: 0,
          a_pagar_cents: 0,
          inadimplencia_receber_cents: 0,
          atrasos_pagar_cents: 0,
          saldo_liquido_realizado_cents: 0,
          saldo_projetado_periodo_cents: 0,
          dre_por_grupo: [],
        };
        porMoeda[m] = bloco;
      }
      return bloco;
    };

    const dreAcumulado = new Map<string, number>();
    const realizadoPorPlano = new Map<string, number>();
    const chaveMeta = (plano: string, moeda: string, data: string) =>
      `${plano}|${moeda}|${data.slice(0, 7)}`;
    const moedaPorConta = new Map<string, string>();
    for (const conta of contasRes.data) {
      if (!conta.currency) return { error: "Não foi possível confirmar a moeda da conta." };
      moedaPorConta.set(conta.id, conta.currency);
    }
    const movimentoLiquidoPagoPorConta = new Map<string, number>();

    for (const linha of lancamentosRes.data ?? []) {
      if (!linha.currency) return { error: "Não foi possível confirmar a moeda do lançamento." };
      const valor = Number(linha.amount_cents ?? 0);
      const bloco = garantirMoeda(linha.currency);
      const dataPago = linha.paid_at ? String(linha.paid_at).slice(0, 10) : linha.entry_date;
      const dataVenc = linha.due_date ?? linha.entry_date;
      const dataComp = linha.competence_date ?? linha.entry_date;

      if (linha.status === "paid") {
        // Uma baixa histórica incompatível continua no resultado da sua própria
        // moeda, mas não vira saldo na moeda atual da conta sem conversão.
        if (linha.account_id && moedaPorConta.get(linha.account_id) === linha.currency) {
          const deltaConta = linha.direction === "in" ? valor : -valor;
          movimentoLiquidoPagoPorConta.set(
            linha.account_id,
            (movimentoLiquidoPagoPorConta.get(linha.account_id) ?? 0) + deltaConta,
          );
        }
        if (dataPago >= de && dataPago <= ate) {
          if (linha.direction === "in") {
            bloco.receitas_realizadas_cents += valor;
          } else {
            bloco.despesas_pagas_cents += valor;
          }
        }
      } else if (linha.status === "pending") {
        if (dataVenc >= de && dataVenc <= ate) {
          if (linha.direction === "in") {
            bloco.a_receber_cents += valor;
          } else {
            bloco.a_pagar_cents += valor;
          }
        }
        if (linha.due_date && linha.due_date < hoje) {
          if (linha.direction === "in") {
            bloco.inadimplencia_receber_cents += valor;
          } else {
            bloco.atrasos_pagar_cents += valor;
          }
        }
      }

      // Como em fn_orcado_vs_realizado, a meta mensal considera a competência
      // dos pagos e pendentes. O regime escolhido altera somente a DRE.
      if (
        linha.account_plan_id &&
        (linha.status === "paid" || linha.status === "pending") &&
        dataComp >= de && dataComp <= ate
      ) {
        const chave = chaveMeta(linha.account_plan_id, linha.currency, dataComp);
        realizadoPorPlano.set(chave, (realizadoPorPlano.get(chave) ?? 0) + valor);
      }

      const dataDre = input.regime === "caixa" ? dataPago : dataComp;
      const contaNoDre = input.regime === "caixa" ? linha.status === "paid" : true;
      if (contaNoDre && dataDre >= de && dataDre <= ate) {
        const planoRel = linha.account_plan_id ? mapaPlanos.get(linha.account_plan_id) : undefined;
        const grupoPadrao = linha.direction === "in" ? "receita_bruta" : "despesas_fixas";
        const grupo = (planoRel?.dre_group as string | undefined) ?? grupoPadrao;
        const chave = `${(linha.currency || "BRL").toUpperCase()}|${grupo}|${linha.direction}`;
        dreAcumulado.set(chave, (dreAcumulado.get(chave) ?? 0) + valor);
      }
    }

    for (const [chave, totalCents] of dreAcumulado.entries()) {
      const [moeda, grupo, direction] = chave.split("|");
      const bloco = garantirMoeda(moeda);
      const rotulo =
        (GRUPOS_DRE as readonly string[]).includes(grupo ?? "")
          ? ROTULO_GRUPO_DRE[grupo as GrupoDre]
          : (grupo ?? "Outros");
      bloco.dre_por_grupo.push({
        dre_group: grupo ?? "outros",
        rotulo,
        direction: direction ?? "out",
        total_cents: totalCents,
      });
    }

    for (const bloco of Object.values(porMoeda)) {
      bloco.saldo_liquido_realizado_cents =
        bloco.receitas_realizadas_cents - bloco.despesas_pagas_cents;
      bloco.saldo_projetado_periodo_cents =
        bloco.receitas_realizadas_cents +
        bloco.a_receber_cents -
        (bloco.despesas_pagas_cents + bloco.a_pagar_cents);
    }

    const metasMes = [];
    for (const b of orcamentosRes.data) {
      if (!b.currency) return { error: "Não foi possível confirmar a moeda da meta." };
      const direcao = mapaPlanos.get(b.account_plan_id)?.direction;
      if (direcao !== "in" && direcao !== "out") {
        return { error: "Não foi possível confirmar a direção do plano de contas da meta." };
      }
      const chave = chaveMeta(b.account_plan_id, b.currency, b.period_month);
      const realizado = realizadoPorPlano.get(chave) ?? 0;
      metasMes.push({
        account_plan_id: b.account_plan_id,
        period_month: b.period_month,
        currency: b.currency,
        budget_cents: b.budget_cents,
        realized_cents: realizado,
        execucao: statusExecucaoOrcamento(direcao, b.budget_cents, realizado),
      });
    }

    const contasComSaldo = (contasRes.data ?? []).map((c) => ({
      ...c,
      current_balance_cents:
        Number(c.opening_balance_cents ?? 0) + (movimentoLiquidoPagoPorConta.get(c.id) ?? 0),
    }));

    return {
      period: { from_date: de, to_date: ate, regime: input.regime },
      by_currency: porMoeda,
      dre_rpc: !dreRpcRes.error ? dreRpcRes.data : null,
      accounts: contasComSaldo,
      budget_execution: metasMes,
    };
  },
};

// ─── 13. crm_manage_financial_accounts_and_budgets (ÚLTIMA TOOL = WRITE) ─────

const manageFinancialAccountsAndBudgetsShape = {
  entity: z
    .enum([
      "account",
      "payment_method",
      "account_plan",
      "recurring_entry",
      "budget",
      "payment_webhook",
    ])
    .describe("Qual item do catálogo financeiro criar ou atualizar."),
  id: z
    .string()
    .uuid()
    .optional()
    .describe("ID do item existente para atualizar (em budget, a chave inclui o plano, o mês e a moeda da organização)."),
  is_active: z
    .boolean()
    .optional()
    .describe("Ativa ou inativa conta, forma de pagamento, plano de contas, recorrência ou webhook."),
  name: z
    .string()
    .trim()
    .min(2)
    .max(80)
    .optional()
    .describe("Nome da conta, forma de pagamento, plano de contas, recorrência ou webhook."),
  gateway_provider: z
    .enum(["pagseguro", "asaas", "stripe", "mercadopago", "generic"])
    .optional()
    .describe("Provedor do gateway quando entity='payment_webhook'."),
  pipeline_id: z
    .string()
    .uuid()
    .nullable()
    .optional()
    .describe("Funil alvo quando entity='payment_webhook'."),
  won_stage_id: z
    .string()
    .uuid()
    .nullable()
    .optional()
    .describe("Etapa Ganho alvo quando entity='payment_webhook'."),
  send_welcome_whatsapp: z
    .boolean()
    .optional()
    .describe("Envia mensagem automática de boas-vindas quando entity='payment_webhook'."),
  welcome_template: z
    .string()
    .trim()
    .max(1200)
    .optional()
    .describe("Texto de boas-vindas quando entity='payment_webhook'."),
  kind: z
    .enum(["cash", "bank", "other"])
    .optional()
    .describe("Tipo da conta financeira (quando entity='account')."),
  opening_balance_cents: z
    .number()
    .int()
    .optional()
    .describe("Saldo inicial da conta em centavos (quando entity='account')."),
  account_id: z
    .string()
    .uuid()
    .nullable()
    .optional()
    .describe("ID da conta vinculada (para payment_method ou recurring_entry)."),
  account_plan_id: z
    .string()
    .uuid()
    .nullable()
    .optional()
    .describe("ID do plano de contas (para recurring_entry ou obrigatório em budget)."),
  supplier_id: z
    .string()
    .uuid()
    .nullable()
    .optional()
    .describe("ID do fornecedor opcional (para recurring_entry)."),
  direction: z
    .enum(["in", "out"])
    .optional()
    .describe("Direção 'in' ou 'out' (para account_plan ou recurring_entry)."),
  code: z
    .string()
    .trim()
    .min(1)
    .max(24)
    .nullable()
    .optional()
    .describe("Código contábil opcional do plano de contas."),
  dre_group: z
    .enum(GRUPOS_DRE)
    .optional()
    .describe("Grupo do DRE Gerencial (quando entity='account_plan')."),
  amount_cents: z
    .number()
    .int()
    .min(1)
    .max(1_000_000_000)
    .optional()
    .describe("Valor em centavos da recorrência (quando entity='recurring_entry')."),
  day_of_month: z
    .number()
    .int()
    .min(1)
    .max(31)
    .optional()
    .describe("Dia do mês de vencimento de 1 a 31 (quando entity='recurring_entry')."),
  period_month: z
    .string()
    .optional()
    .describe("Competência mensal YYYY-MM para meta de orçamento (quando entity='budget')."),
  budget_cents: z
    .number()
    .int()
    .min(0)
    .max(10_000_000_000)
    .optional()
    .describe("Valor orçado em centavos (quando entity='budget'; se omitido com delete_budget=true, remove)."),
  notes: z
    .string()
    .trim()
    .max(300)
    .nullable()
    .optional()
    .describe("Observações da meta de orçamento (quando entity='budget')."),
  delete_budget: z
    .boolean()
    .optional()
    .describe("Se verdadeiro em entity='budget', remove a meta de orçamento informada."),
};

const MAPA_ENTIDADE_CATALOGO: Record<
  Exclude<
    z.infer<z.ZodObject<typeof manageFinancialAccountsAndBudgetsShape>>["entity"],
    "budget" | "payment_webhook"
  >,
  EntidadeDoCatalogo
> = {
  account: "contas",
  payment_method: "formas_de_pagamento",
  account_plan: "planos_de_conta",
  recurring_entry: "recorrencias",
};

export const crmManageFinancialAccountsAndBudgets: McpToolDefinition<
  typeof manageFinancialAccountsAndBudgetsShape
> = {
  name: "crm_manage_financial_accounts_and_budgets",
  description:
    "Cria ou atualiza conta financeira, forma de pagamento, plano de contas, recorrência ou meta mensal de orçamento.",
  inputSchema: manageFinancialAccountsAndBudgetsShape,
  category: "write",
  requiresRole: "manager",
  requiresScope: "mcp:write",
  handler: async (input, ctx) => {
    const { actorUserId, actorApiTokenId } = atorDoContexto(ctx);

    if (input.entity === "payment_webhook") {
      if (!input.id && !input.account_id) {
        return { error: "Informe account_id (ex.: conta PagSeguro) para criar um payment_webhook." };
      }

      type Endpoint = {
        id: string;
        account_id: string;
        account_plan_id: string | null;
        gateway_provider: string;
        pipeline_id: string | null;
        won_stage_id: string | null;
        updated_at: string;
      };
      let atualEndpoint: Endpoint | null = null;
      if (input.id) {
        const { data: existente, error: errExistente } = await ctx.supabase
          .from("payment_webhook_endpoints")
          .select("id, account_id, account_plan_id, gateway_provider, pipeline_id, won_stage_id, updated_at")
          .eq("organization_id", ctx.organizationId)
          .eq("id", input.id)
          .maybeSingle();
        if (errExistente || !existente?.updated_at || existente.id !== input.id) {
          return { error: "Endpoint de webhook financeiro não encontrado." };
        }
        atualEndpoint = existente as Endpoint;
      }

      // Uma edição parcial precisa validar a combinação final. Conta é obrigatória,
      // enquanto null em account_plan_id remove a classificação anterior.
      const conta = input.account_id ?? atualEndpoint?.account_id;
      if (!conta) return { error: "Conta financeira inválida para esta organização." };
      const plano = input.account_plan_id === undefined ? atualEndpoint?.account_plan_id : input.account_plan_id;
      const provedor = input.gateway_provider ?? atualEndpoint?.gateway_provider ?? "pagseguro";
      const apenasDesligar = input.is_active === false &&
        conta === atualEndpoint?.account_id && plano === atualEndpoint?.account_plan_id &&
        provedor === atualEndpoint?.gateway_provider;
      const recusa = await validarDestinoDoWebhook(
        ctx.supabase, ctx.organizationId, conta, plano, provedor, apenasDesligar,
      );
      if (recusa) return { error: recusa.message };

      const pipelineIdEfetivo =
        input.pipeline_id !== undefined
          ? input.pipeline_id
          : (atualEndpoint?.pipeline_id ?? null);
      const wonStageIdEfetivo =
        input.won_stage_id !== undefined
          ? input.won_stage_id
          : (atualEndpoint?.won_stage_id ?? null);

      const [pipelineRes, stageRes] = await Promise.all([
        typeof input.pipeline_id === "string"
          ? ctx.supabase
              .from("crm_pipelines")
              .select("id")
              .eq("organization_id", ctx.organizationId)
              .eq("id", input.pipeline_id)
              .maybeSingle()
          : Promise.resolve({ data: { id: "skipped" }, error: null }),
        typeof wonStageIdEfetivo === "string"
          ? ctx.supabase
              .from("crm_stages")
              .select("id, pipeline_id")
              .eq("organization_id", ctx.organizationId)
              .eq("id", wonStageIdEfetivo)
              .maybeSingle()
          : Promise.resolve({ data: { id: "skipped", pipeline_id: null }, error: null }),
      ]);

      if (typeof input.pipeline_id === "string" && !pipelineRes.data) {
        return { error: "Funil inválido para esta organização." };
      }
      if (typeof wonStageIdEfetivo === "string") {
        const stage = stageRes.data as { id: string; pipeline_id: string | null } | null;
        if (!stage) {
          return { error: "Etapa de ganho inválida para esta organização." };
        }
        if (pipelineIdEfetivo && stage.pipeline_id !== pipelineIdEfetivo) {
          return { error: "Etapa de ganho não pertence ao funil selecionado." };
        }
      }

      let secretEncrypted: string | null | undefined;
      const rawSecret = (input as { secret?: unknown }).secret;
      if (rawSecret !== undefined) {
        if (rawSecret === null) {
          secretEncrypted = null;
        } else if (typeof rawSecret === "string") {
          const trimmed = rawSecret.trim();
          if (trimmed) {
            const encrypted = await encryptWebhookSecret(ctx.supabase, trimmed);
            if (!encrypted) {
              return {
                error:
                  "Não foi possível criptografar o segredo do webhook. Configure a chave de criptografia antes de salvar.",
              };
            }
            secretEncrypted = encrypted;
          } else {
            secretEncrypted = null;
          }
        } else {
          return { error: "Segredo do webhook inválido." };
        }
      }

      const { randomBytes } = await import("node:crypto");
      const agoraIso = new Date().toISOString();
      const appBase = (process.env.NEXT_PUBLIC_APP_URL || "http://localhost:3000").replace(
        /\/+$/,
        "",
      );

      if (input.id && atualEndpoint) {
        const patch: Record<string, unknown> = { updated_at: agoraIso };
        if (input.name !== undefined) patch.name = input.name;
        if (input.gateway_provider !== undefined) patch.gateway_provider = input.gateway_provider;
        if (input.account_id !== undefined && input.account_id !== null) {
          patch.account_id = input.account_id;
        }
        if (input.account_plan_id !== undefined) patch.account_plan_id = input.account_plan_id;
        if (input.pipeline_id !== undefined) patch.pipeline_id = input.pipeline_id;
        if (input.won_stage_id !== undefined) patch.won_stage_id = input.won_stage_id;
        if (input.send_welcome_whatsapp !== undefined) {
          patch.send_welcome_whatsapp = input.send_welcome_whatsapp;
        }
        if (input.welcome_template !== undefined) patch.welcome_template = input.welcome_template;
        if (input.is_active !== undefined) patch.is_active = input.is_active;
        if (secretEncrypted !== undefined) patch.secret_encrypted = secretEncrypted || null;

        const { data: atualizado, error: errUp } = await ctx.supabase
          .from("payment_webhook_endpoints")
          .update(patch)
          .eq("organization_id", ctx.organizationId)
          .eq("id", input.id)
          .eq("updated_at", atualEndpoint.updated_at)
          .select("id, name, gateway_provider, path_token, account_id, is_active")
          .maybeSingle();

        if (errUp || !atualizado || atualizado.id !== input.id ||
            atualizado.account_id !== conta || atualizado.gateway_provider !== provedor ||
            (input.is_active !== undefined && atualizado.is_active !== input.is_active)) {
          return { error: "O gateway mudou. Confira o cadastro atualizado." };
        }
        const upId = String((atualizado as { id: string }).id);
        void audit({
          action: "financeiro.payment_webhook_saved",
          actorUserId,
          actorApiTokenId,
          organizationId: ctx.organizationId,
          resourceType: "payment_webhook_endpoints",
          resourceId: upId,
          requestId: ctx.requestId,
          bypassedRls: true,
          metadata: {
            account_id: conta,
            gateway_provider: (atualizado as { gateway_provider: string }).gateway_provider,
            is_active: (atualizado as { is_active: boolean }).is_active,
          },
        });
        return {
          action: "updated",
          payment_webhook: {
            ...atualizado,
            webhook_url: `${appBase}/api/v1/webhooks/payment/${String((atualizado as { path_token: string }).path_token)}`,
          },
        };
      }

      if (!input.account_id) {
        return { error: "Informe account_id (ex.: conta PagSeguro) para criar um payment_webhook." };
      }
      const prov = input.gateway_provider ?? "pagseguro";
      const token = `${prov.slice(0, 2)}_${randomBytes(18).toString("hex")}`;
      const { data: criadoHook, error: errCr } = await ctx.supabase
        .from("payment_webhook_endpoints")
        .insert({
          organization_id: ctx.organizationId,
          name: input.name ?? `${prov.toUpperCase()} — Recebimentos`,
          gateway_provider: prov,
          path_token: token,
          secret_encrypted: secretEncrypted || null,
          account_id: input.account_id,
          account_plan_id: input.account_plan_id ?? null,
          pipeline_id: input.pipeline_id ?? null,
          won_stage_id: input.won_stage_id ?? null,
          send_welcome_whatsapp: input.send_welcome_whatsapp ?? true,
          welcome_template: input.welcome_template ?? "",
          is_active: input.is_active ?? true,
          updated_at: agoraIso,
        })
        .select("id, name, gateway_provider, path_token, account_id, is_active")
        .single();

      if (errCr || !criadoHook) {
        return { error: errCr?.message ?? "Não foi possível criar o endpoint de webhook financeiro." };
      }
      const crId = String((criadoHook as { id: string }).id);
      void audit({
        action: "financeiro.payment_webhook_saved",
        actorUserId,
        actorApiTokenId,
        organizationId: ctx.organizationId,
        resourceType: "payment_webhook_endpoints",
        resourceId: crId,
        requestId: ctx.requestId,
        bypassedRls: true,
        metadata: {
          gateway_provider: prov,
          account_id: input.account_id,
        },
      });
      return {
        action: "created",
        payment_webhook: {
          ...criadoHook,
          webhook_url: `${appBase}/api/v1/webhooks/payment/${token}`,
        },
      };
    }

    if (input.entity === "budget") {
      if (input.delete_budget === true) {
        if (!input.id) {
          return { error: "Informe o id da meta de orçamento para excluí-la." };
        }
        const { data: removida, error: erroDel } = await ctx.supabase
          .from("financial_budgets")
          .delete()
          .eq("organization_id", ctx.organizationId)
          .eq("id", input.id)
          .select("id, account_plan_id, period_month")
          .maybeSingle();
        if (erroDel) throw new Error(`crm_manage_financial_accounts_and_budgets: ${erroDel.message}`);
        if (!removida) return { error: "Meta de orçamento não encontrada nesta organização." };

        void audit({
          action: "financeiro.orcamento_removido",
          actorUserId,
          actorApiTokenId,
          organizationId: ctx.organizationId,
          resourceType: "financial_budget",
          resourceId: removida.id,
          requestId: ctx.requestId,
          bypassedRls: true,
          metadata: {
            account_plan_id: removida.account_plan_id,
            period_month: removida.period_month,
          },
        });
        return { action: "deleted", budget: removida };
      }

      if (!input.account_plan_id || !input.period_month || input.budget_cents === undefined) {
        return {
          error:
            "Para salvar uma meta de orçamento, informe account_plan_id, period_month (YYYY-MM) e budget_cents.",
        };
      }
      const mes = normalizarMesOrcamento(input.period_month);
      if (!mes) return { error: "period_month inválido. Use o formato YYYY-MM." };

      const { data: plano } = await ctx.supabase
        .from("account_plans")
        .select("id")
        .eq("organization_id", ctx.organizationId)
        .eq("id", input.account_plan_id)
        .maybeSingle();
      if (!plano) return { error: "Plano de contas não encontrado nesta organização." };

      const moeda = await moedaConfirmadaDaOrganizacao(ctx.supabase, ctx.organizationId);
      if (!moeda) return { error: "Não foi possível confirmar a moeda da organização." };
      const { data: orcamento, error } = await ctx.supabase
        .from("financial_budgets")
        .upsert(
          {
            organization_id: ctx.organizationId,
            account_plan_id: input.account_plan_id,
            period_month: mes,
            budget_cents: input.budget_cents,
            currency: moeda,
            notes: input.notes ?? null,
            owner_user_id: actorUserId,
            updated_at: new Date().toISOString(),
          },
          { onConflict: "organization_id,account_plan_id,period_month,currency" },
        )
        .select("id, account_plan_id, period_month, budget_cents, currency, notes, updated_at")
        .single();

      if (error) throw new Error(`crm_manage_financial_accounts_and_budgets (budget): ${error.message}`);

      void audit({
        action: "financeiro.orcamento_definido",
        actorUserId,
        actorApiTokenId,
        organizationId: ctx.organizationId,
        resourceType: "financial_budget",
        resourceId: orcamento.id,
        requestId: ctx.requestId,
        bypassedRls: true,
        metadata: {
          account_plan_id: orcamento.account_plan_id,
          period_month: orcamento.period_month,
          budget_cents: orcamento.budget_cents,
        },
      });

      return { action: "upserted", budget: orcamento };
    }

    const tipoCatalogo = MAPA_ENTIDADE_CATALOGO[input.entity];
    const tabela = ENTIDADES_DO_CATALOGO[tipoCatalogo];
    const colunas = COLUNAS_POR_ENTIDADE[tipoCatalogo];

    const corpo: Record<string, unknown> = {};
    if (input.name !== undefined) corpo.name = input.name;
    if (input.kind !== undefined) corpo.kind = input.kind;
    if (input.opening_balance_cents !== undefined) {
      corpo.opening_balance_cents = input.opening_balance_cents;
    }
    if (input.account_id !== undefined) corpo.account_id = input.account_id;
    if (input.account_plan_id !== undefined) corpo.account_plan_id = input.account_plan_id;
    if (input.supplier_id !== undefined) corpo.supplier_id = input.supplier_id;
    if (input.direction !== undefined) corpo.direction = input.direction;
    if (input.code !== undefined) corpo.code = input.code;
    if (input.dre_group !== undefined) corpo.dre_group = input.dre_group;
    if (input.amount_cents !== undefined) corpo.amount_cents = input.amount_cents;
    if (input.day_of_month !== undefined) corpo.day_of_month = input.day_of_month;

    if (tipoCatalogo !== "recorrencias" && typeof corpo.account_id === "string") {
      const { data: contaRef } = await ctx.supabase
        .from("financial_accounts")
        .select("id")
        .eq("organization_id", ctx.organizationId)
        .eq("id", corpo.account_id)
        .maybeSingle();
      if (!contaRef) return { error: "Conta financeira referenciada não pertence a esta organização." };
    }

    if (tipoCatalogo !== "recorrencias" && typeof corpo.account_plan_id === "string") {
      const { data: planoRef } = await ctx.supabase
        .from("account_plans")
        .select("id")
        .eq("organization_id", ctx.organizationId)
        .eq("id", corpo.account_plan_id)
        .maybeSingle();
      if (!planoRef) return { error: "Plano de contas referenciado não pertence a esta organização." };
    }

    if (input.id) {
      let camposPatch: Record<string, unknown> = {};
      if (Object.keys(corpo).length > 0) {
        const alteracao = lerAlteracao(tipoCatalogo, corpo);
        if (!alteracao.ok) return { error: alteracao.mensagem };
        camposPatch = { ...alteracao.campos };
      }
      if (input.is_active !== undefined) {
        camposPatch.is_active = input.is_active;
      }
      if (Object.keys(camposPatch).length === 0) {
        return { error: "Informe ao menos um campo ou is_active para atualizar o registro." };
      }
      const novaConta = typeof camposPatch.account_id === "string" ? camposPatch.account_id : undefined;
      if (tipoCatalogo === "recorrencias" && (novaConta || camposPatch.is_active === true)) {
        const recusa = await conferirAlteracaoDeRecorrencia(
          ctx.supabase,
          ctx.organizationId,
          input.id,
          novaConta,
        );
        if (recusa) return { error: recusa.mensagem };
      }
      const plano = await conferirPlanoDoCatalogo(
        ctx.supabase, ctx.organizationId, tipoCatalogo, camposPatch, input.id,
      );
      if (!plano.ok) return { error: plano.mensagem };
      camposPatch.updated_at = new Date().toISOString();

      let editar = ctx.supabase
        .from(tabela)
        .update(camposPatch)
        .eq("organization_id", ctx.organizationId)
        .eq("id", input.id);
      if (plano.versao) editar = editar.eq("updated_at", plano.versao);
      const { data: atualizado, error } = await editar.select(colunas).maybeSingle();

      if (error) {
        if (error.code === "23505") {
          return { error: "Já existe outro item com este nome/código nesta organização." };
        }
        throw new Error(`crm_manage_financial_accounts_and_budgets (update): ${error.message}`);
      }
      if (!atualizado && plano.versao) return { error: AVISO_CLASSIFICACAO_ALTERADA };
      if (!atualizado) return { error: "Item do catálogo financeiro não encontrado." };

      const inativou = input.is_active === false;
      void audit({
        action: inativou ? "financeiro.catalogo_inativado" : "financeiro.catalogo_alterado",
        actorUserId,
        actorApiTokenId,
        organizationId: ctx.organizationId,
        resourceType: tabela,
        resourceId: input.id,
        requestId: ctx.requestId,
        bypassedRls: true,
        metadata: { tipo: tipoCatalogo, campos: Object.keys(camposPatch) },
      });

      return { action: "updated", entity: input.entity, item: atualizado };
    }

    const validado = SCHEMA_POR_ENTIDADE[tipoCatalogo].safeParse(corpo);
    if (!validado.success) {
      return {
        error: validado.error.issues[0]?.message ?? "Dados inválidos para criação no catálogo financeiro.",
      };
    }

    const dadosInsercao: Record<string, unknown> = {
      ...(validado.data as Record<string, unknown>),
      organization_id: ctx.organizationId,
      ...(input.is_active !== undefined ? { is_active: input.is_active } : {}),
      ...(tipoCatalogo === "recorrencias" ? { created_by_user_id: actorUserId } : {}),
    };
    const plano = await conferirPlanoDoCatalogo(
      ctx.supabase, ctx.organizationId, tipoCatalogo, dadosInsercao, undefined,
    );
    if (!plano.ok) return { error: plano.mensagem };
    if (temColunaDeMoeda(tipoCatalogo)) {
      const moeda = await moedaConfirmadaDaOrganizacao(ctx.supabase, ctx.organizationId);
      if (!moeda) return { error: "Não foi possível confirmar a moeda da organização." };
      if (tipoCatalogo === "recorrencias") {
        const recusa = await conferirContaDoLancamento(
          ctx.supabase,
          ctx.organizationId,
          typeof dadosInsercao.account_id === "string" ? dadosInsercao.account_id : null,
          moeda,
        );
        if (recusa) return { error: recusa.mensagem };
      }
      dadosInsercao.currency = moeda;
    }

    const { data: criado, error } = await ctx.supabase
      .from(tabela)
      .insert(dadosInsercao)
      .select(colunas)
      .single();

    if (error) {
      if (error.code === "23505") {
        return { error: "Já existe um item com este nome/código no catálogo financeiro." };
      }
      throw new Error(`crm_manage_financial_accounts_and_budgets (insert): ${error.message}`);
    }

    const itemCriado = criado as unknown as { id: string };
    void audit({
      action: "financeiro.catalogo_criado",
      actorUserId,
      actorApiTokenId,
      organizationId: ctx.organizationId,
      resourceType: tabela,
      resourceId: itemCriado.id,
      requestId: ctx.requestId,
      bypassedRls: true,
      metadata: { tipo: tipoCatalogo },
    });

    return { action: "created", entity: input.entity, item: criado };
  },
};

export const TOOLS_HANDLER_MAESTRO_RECEITA_FINANCEIRO = [
  crmCreateOrUpdateProduct,
  crmArchiveOrDeleteProduct,
  crmListAndGetProposals,
  crmUpdateProposalItemsAndTerms,
  crmDecideProposalStatus,
  crmManageProposalTemplates,
  crmListFinancialEntries,
  crmCreateFinancialEntry,
  crmUpdateOrSettleFinancialEntry,
  crmDeleteFinancialEntry,
  crmListFinancialCatalogAndAccounts,
  crmGetFinancialExecutiveSummary,
  crmManageFinancialAccountsAndBudgets,
];
