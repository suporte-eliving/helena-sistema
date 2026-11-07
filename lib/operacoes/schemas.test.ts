import { describe, expect, it } from "vitest";

import {
  MODULOS_OPCIONAIS,
  MODULOS_OPCIONAIS_POR_FLAG,
} from "@/lib/instalacao/modulos";
import { moduloDoCatalogo } from "@/lib/modulos/catalogo";
import {
  ativoSchema,
  atoSocietarioSchema,
  calcularFaixaDeAtencaoOperacional,
  contratoSchema,
  ENTIDADES_OPERACOES,
  entregaSchema,
  fornecedorSchema,
  lancarObrigacaoSchema,
  obrigacaoSchema,
  socioSchema,
} from "./schemas";

describe("módulo oficial erp_operacoes (ADR-0002)", () => {
  it("está registrado em MODULOS_OPCIONAIS e CATALOGO_DE_MODULOS como módulo de tabela (fora de FLAG)", () => {
    expect(MODULOS_OPCIONAIS).toContain("erp_operacoes");
    expect(MODULOS_OPCIONAIS_POR_FLAG).not.toContain("erp_operacoes");
    const cat = moduloDoCatalogo("erp_operacoes");
    expect(cat?.slug).toBe("erp_operacoes");
    expect(cat?.nome).toContain("Operações");
  });

  it("mapeia exatamente os 7 recursos REST das 6 áreas operacionais", () => {
    expect(Object.keys(ENTIDADES_OPERACOES)).toEqual([
      "fornecedores",
      "obrigacoes",
      "contratos",
      "ativos",
      "entregas",
      "socios",
      "atos-societarios",
    ]);
  });
});

describe("schemas dos 6 submódulos operacionais", () => {
  it("valida fornecedor, obrigação fiscal, contrato, ativo, entrega, sócio e ato DEC-NNN", () => {
    expect(
      fornecedorSchema.parse({
        legal_name: "AWS Cloud Brasil Ltda",
        trade_name: "AWS",
        category: "Infraestrutura",
      }).is_active,
    ).toBe(true);

    const ob = obrigacaoSchema.parse({
      title: "DAS Simples Nacional",
      obligation_type: "imposto",
      competence_month: "2026-11-01",
      due_date: "2026-11-20",
      amount_cents: 185000,
    });
    expect(ob.status).toBe("pendente");

    const ct = contratoSchema.parse({
      title: "Contrato de Licenciamento Cloud Enterprise",
      contract_type: "licenca",
      counterparty_name: "InfraCloud",
      start_date: "2026-01-01",
      end_date: "2026-12-31",
      amount_cents: 19900,
    });
    expect(ct.renewal_notice_days).toBe(30);
    expect(ct.status).toBe("ativo");

    const at = ativoSchema.parse({
      name: "Domínio eliving.com.br",
      asset_kind: "dominio_infra",
      renewal_date: "2026-11-18",
      cost_cents: 4000,
    });
    expect(at.status).toBe("ativo");

    const ent = entregaSchema.parse({
      title: "Entrega Kit Boas-Vindas eLiving #402",
      due_date: "2026-11-10",
    });
    expect(ent.priority).toBe("normal");
    expect(ent.status).toBe("pendente");

    const soc = socioSchema.parse({
      full_name: "Rafael Melgaço",
      partner_role: "socio_administrador",
      equity_percent: 60,
    });
    expect(soc.voting_rights).toBe(true);

    const ato = atoSocietarioSchema.parse({
      decision_code: "dec-023",
      act_type: "decisao_executiva",
      title: "Pilares e Personagens Oficiais de Marca",
      effective_date: "2026-11-01",
    });
    expect(ato.decision_code).toBe("DEC-023");
    expect(ato.status).toBe("vigente");
  });

  it("rejeita código de decisão fora do padrão e percentual societário acima de 100%", () => {
    expect(
      atoSocietarioSchema.safeParse({
        decision_code: "invalido espaço!",
        act_type: "decisao_executiva",
        title: "Teste",
        effective_date: "2026-11-01",
      }).success,
    ).toBe(false);

    expect(
      socioSchema.safeParse({
        full_name: "Sócio Excedente",
        partner_role: "socio_quotista",
        equity_percent: 120,
      }).success,
    ).toBe(false);
  });

  it("valida lançamento de obrigação no caixa exigindo account_id UUID", () => {
    const parsed = lancarObrigacaoSchema.parse({
      account_id: "11111111-1111-4111-8111-111111111111",
    });
    expect(parsed.pagar_agora).toBe(false);
  });
});

describe("calcularFaixaDeAtencaoOperacional", () => {
  it("destaca obrigações vencidas/próximas, contratos em janela de renovação, licenças e entregas atrasadas, ignorando concluídos", () => {
    const resumo = calcularFaixaDeAtencaoOperacional({
      hoje: "2026-11-10",
      obrigacoes: [
        {
          id: "ob-vencida",
          title: "ISS Outubro",
          due_date: "2026-11-05",
          amount_cents: 45000,
          currency: "BRL",
          status: "pendente",
        },
        {
          id: "ob-7d",
          title: "DARF PIS/COFINS",
          due_date: "2026-11-15",
          amount_cents: 92000,
          currency: "BRL",
          status: "provisionada",
        },
        {
          id: "ob-paga",
          title: "FGTS pago",
          due_date: "2026-11-01",
          amount_cents: 30000,
          currency: "BRL",
          status: "paga",
        },
      ],
      contratos: [
        {
          id: "ct-renovacao",
          title: "Servidor VPS Produção",
          end_date: "2026-11-28",
          renewal_notice_days: 30,
          status: "ativo",
        },
        {
          id: "ct-encerrado",
          title: "Contrato Antigo",
          end_date: "2026-11-12",
          renewal_notice_days: 30,
          status: "encerrado",
        },
      ],
      ativos: [
        {
          id: "at-expirando",
          name: "Certificado Digital A1",
          renewal_date: "2026-11-20",
          status: "ativo",
        },
      ],
      entregas: [
        {
          id: "en-atrasada",
          title: "Entrega Projeto eLiving #12",
          due_date: "2026-11-08",
          status: "em_preparacao",
        },
        {
          id: "en-concluida",
          title: "Entrega Já Feita",
          due_date: "2026-11-01",
          status: "entregue",
        },
      ],
    });

    expect(resumo.obrigacoes_vencidas).toBe(1);
    expect(resumo.obrigacoes_proximos_7d).toBe(1);
    expect(resumo.contratos_renovacao).toBe(1);
    expect(resumo.ativos_expirando_15d).toBe(1);
    expect(resumo.entregas_atrasadas).toBe(1);
    expect(resumo.total_alertas).toBe(5);
    expect(resumo.itens_criticos).toHaveLength(5);
  });
});
