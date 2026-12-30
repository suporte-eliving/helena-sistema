import type { MarcaDeSaida } from "@/lib/branding/saida";

export const OUTDATED_REVISION_MESSAGE =
  "O conteúdo desta postagem foi atualizado após a emissão deste link. Solicite um novo link da versão atual.";

export const APPROVAL_PUBLIC_COPY = {
  badge: "Aprovação Externa de Conteúdo",
  subtitle: "Confira a versão exata submetida para validação editorial antes da publicação.",
  reviewerLabelPrefix: "Destinatário:",
  revisionLabelPrefix: "Revisão avaliada:",
  scheduledForLabel: "Data programada",
  notScheduledYet: "Aguardando definição após aprovação",
  channelsLabel: "Redes de destino",
  contentLabel: "Texto da publicação",
  emptyContent: "Sem legenda textual nesta peça.",
  mediaLabel: "Mídias vinculadas",
  commentsLabel: "Histórico desta revisão",
  decisionBoxTitle: "Registrar decisão editorial",
  noteLabel: "Observações ou ajustes necessários",
  notePlaceholder:
    "Opcional ao aprovar; obrigatório ao solicitar ajustes para orientar a equipe.",
  approveButton: "Aprovar versão atual",
  approveButtonBusy: "Registrando aprovação...",
  requestChangesButton: "Solicitar ajustes",
  requestChangesButtonBusy: "Enviando solicitação...",
  noteRequiredError: "Descreva os ajustes necessários antes de devolver a postagem para revisão.",
  alreadyApprovedBadge: "Versão aprovada",
  alreadyChangesRequestedBadge: "Ajustes solicitados",
  decidedAtPrefix: "Decisão registrada em",
  unavailableTitle: "Link de aprovação indisponível",
  securityFooter:
    "Link protegido por verificação criptográfica de versão. Somente a revisão vinculada a este endereço pode ser aprovada.",
} as const;

export const REPORT_PUBLIC_COPY = {
  badge: "Relatório Compartilhado de Marketing",
  periodPrefix: "Período analisado:",
  generatedAtPrefix: "Emitido em:",
  networksTitle: "Desempenho por rede social",
  networkCol: "Rede",
  impressionsCol: "Impressões",
  reachCol: "Alcance único na rede",
  engagementCol: "Interações",
  clicksCol: "Cliques",
  unavailableValue: "Indisponível",
  topPostsTitle: "Conteúdos de maior destaque",
  noTopPosts: "Nenhuma publicação com métricas registradas neste recorte.",
  bestTimesTitle: "Recomendações de horário",
  costsTitle: "Resumo operacional do período",
  unavailableReportTitle: "Relatório compartilhado indisponível",
  securityFooter:
    "Dados consolidados diretamente das integrações autorizadas da empresa. Indicadores não fornecidos pela rede permanecem marcados como Indisponível.",
} as const;

export interface SanitizedPublicApprovalView {
  brand: MarcaDeSaida;
  organizationDisplayName: string;
  reviewerLabel: string;
  expiresAt?: string;
  expiresAtFormatted: string;
  alreadyDecided: boolean;
  canDecide: boolean;
  canApprove?: boolean;
  decision: "approved" | "changes_requested" | null;
  decisionNote: string | null;
  decidedAt?: string | null;
  decidedAtFormatted: string | null;
  post: {
    title: string;
    content: string;
    revision: number;
    status: string;
    scheduledFor?: string | null;
    scheduledFormatted: string | null;
    scheduledTimezone: string;
    networkLabels: string[];
    variants?: Array<{
      networkLabel: string;
      title: string;
      content: string;
      mediaPreviews: Array<{ type: string; url: string | null; altText: string }>;
    }>;
    mediaPreviews: Array<{
      type: string;
      url: string | null;
      altText: string;
    }>;
    comments: Array<{
      id: string;
      authorLabel: string;
      body: string;
      createdAt?: string;
      createdAtFormatted: string;
      kind: string;
    }>;
  };
}
