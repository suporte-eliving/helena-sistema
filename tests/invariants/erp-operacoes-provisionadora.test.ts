/**
 * A PROVISIONADORA DO MÓDULO `erp_operacoes` — os 6 cadastros de retaguarda
 * operacional nascem na instalação do módulo (ADR-0002, D2/D3/D4/D5).
 */
import { moldeDeProvisionadora } from "./molde-de-provisionadora";

const TABELAS_ERP_OPERACOES = [
  "erp_suppliers",
  "erp_tax_obligations",
  "erp_contracts",
  "erp_assets",
  "erp_deliveries",
  "erp_corporate_partners",
  "erp_corporate_acts",
] as const;

moldeDeProvisionadora({
  modulo: "erp_operacoes",
  tabelas: TABELAS_ERP_OPERACOES,
  protecaoPropria: TABELAS_ERP_OPERACOES,
});
