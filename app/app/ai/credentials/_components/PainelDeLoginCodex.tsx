"use client";

import { useState, useTransition } from "react";

import {
  conectarLoginCodex,
  desconectarLoginCodexAgora,
  usarContaChatGpt,
} from "@/app/actions/settings/conectarLoginCodex";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { useT } from "@/hooks/i18n/useT";
import { irAoDesafioDeMfa } from "@/lib/auth/ir-ao-desafio-de-mfa";
import {
  MENSAGEM_DA_RECUSA_DE_ESCRITA,
  ehRecusaDeEscrita,
} from "@/lib/auth/recusa-de-escrita-de-admin";

/**
 * O PAINEL SIWC — o link, o campo de colagem, o aviso e o estado
 * da conta DESTA empresa.
 *
 * ─── Por que ele mora em Credenciais e não mais em /admin/sistema ──────────
 *
 * O cofre e a conta principal são da empresa. O
 * interruptor continua sendo o da instalação, em `/admin/sistema`, mas quem
 * CONECTA é o admin da empresa, no mesmo lugar onde ela já guarda as outras
 * credenciais de IA. Quem revende escolhe se conecta a conta dele em cada
 * empresa ou deixa o cliente conectar a dele — e o caminho do revendedor é o
 * modo suporte `full`, que já resolve como admin da empresa.
 *
 * ─── O aviso é longo de propósito ──────────────────────────────────────────
 *
 * As três frases são as que alguém só descobre depois de quebrar: o
 * SIWC usa o fluxo público documentado pela OpenAI para apps auto-hospedados;
 * o recurso nasce DESLIGADO (o interruptor é da instalação), e eventual
 * reserva continua sendo a chave de API da própria organização.
 */
export function PainelDeLoginCodex({
  organizationId,
  url,
  codeVerifier,
  conectado,
  validada,
  siwcAutorizado,
  contas = [],
}: {
  organizationId: string;
  url: string;
  codeVerifier: string;
  /** Há linha de login nesta empresa? Vem do servidor, já filtrado por módulo. */
  conectado: boolean;
  /** `validated_at` preenchido — a troca (ou a renovação) provou o login. */
  validada: boolean;
  /** A credencial salva autoriza os scopes SIWC para usar a assinatura. */
  siwcAutorizado: boolean;
  contas?: { subject: string; nome: string; principal: boolean }[];
}) {
  const t = useT();
  const [codigo, setCodigo] = useState("");
  // RSC refresh não pode trocar o verifier do link que a pessoa já abriu.
  const [sessao] = useState({ url, codeVerifier });
  const [tentativaUsada, setTentativaUsada] = useState(false);
  const [erro, setErro] = useState<string | null>(null);
  const [conectouAgora, setConectouAgora] = useState(false);
  const [pendente, startTransition] = useTransition();

  /** As falhas que as actions devolvem — na voz de quem opera a VPS. */
  const NOSSAS_MENSAGENS: Record<string, string> = {
    invalid_input:
      "O código colado não tem cara de código. Cole o endereço inteiro que o navegador mostrou.",
    troca_recusada:
      "A OpenAI não concluiu a troca. O código pode ter expirado, já ter sido usado ou pertencer a outra tentativa. Clique em Gerar novo link de autorização, autorize e cole o retorno nesta mesma aba.",
    plano_nao_autorizado:
      "Esta conta não concedeu os escopos necessários para usar modelos pela assinatura. Gere um link novo, autorize o acesso e conecte novamente.",
    identidade_invalida:
      "Não foi possível validar a identidade devolvida pela OpenAI. Gere um link novo e tente conectar outra vez.",
    conta_diferente:
      "Use Adicionar conta para preservar a assinatura atual e conectar outra.",
    conta_nao_encontrada: "Esta conta não está salva nesta empresa. Atualize a página.",
    registro_incompleto:
      "A OpenAI não concluiu o cadastro desta instalação. Recarregue a tela e tente de novo.",
    host_siwc:
      "Não foi possível registrar o identificador desta instalação. Tente de novo e, se persistir, peça ao administrador da instalação para verificar o banco.",
    cifragem:
      "Este servidor não tem a chave de cifra (AI_CRED_AES_KEY) configurada, então o login não pode ser guardado.",
    banco: "O banco recusou a gravação. Tente de novo em instantes.",
    modulo_desligado:
      "O recurso está desligado nesta instalação. Só quem administra a instalação pode ligá-lo, em Recursos opcionais.",
    forbidden_role: "Somente o administrador desta empresa pode conectar a conta.",
    forbidden_tenant: "Você não tem uma empresa ativa para gravar esta conta.",
    empresa_alterada: "A empresa ativa mudou. Recarregue a página antes de continuar.",
    unauthenticated: "Sessão expirada. Entre de novo.",
    somente_leitura: "Acompanhamento somente leitura ou encerrado.",
    retorno_sem_estado:
      "Cole o endereço inteiro da barra do navegador (começa com http://127.0.0.1:1455/auth/callback), não só o código.",
    estado_invalido:
      "Este endereço não veio do link desta tela, aberto por você nesta empresa — ou o link venceu (vale 10 minutos e uma vez só). Recarregue a página, abra o link de novo e cole o endereço novo.",
  };

  function conectar() {
    setErro(null);
    const limpo = codigo.trim();
    startTransition(async () => {
      setTentativaUsada(true);
      let r: Awaited<ReturnType<typeof conectarLoginCodex>>;
      try {
        r = await conectarLoginCodex({ codigo: limpo, codeVerifier: sessao.codeVerifier, adicionarConta: true });
      } catch {
        setErro(t("A conexão com o servidor foi interrompida. Atualize a página para conferir se a conta foi salva antes de autorizar novamente."));
        return;
      }
      if (r.ok) {
        setConectouAgora(true);
        setCodigo("");
        return;
      }
      if (r.error === "mfa_required") return irAoDesafioDeMfa();
      setErro(
        t(
          ehRecusaDeEscrita(r.error)
            ? MENSAGEM_DA_RECUSA_DE_ESCRITA[r.error]
            : (NOSSAS_MENSAGENS[r.error] ?? "Não deu para conectar. Tente de novo em instantes."),
        ),
      );
    });
  }

  function desconectar() {
    setErro(null);
    startTransition(async () => {
      const r = await desconectarLoginCodexAgora(organizationId);
      if (r.ok) {
        setConectouAgora(false);
        return;
      }
      if (r.error === "mfa_required") return irAoDesafioDeMfa();
      setErro(t(NOSSAS_MENSAGENS[r.error] ?? "Não deu para desconectar. Tente de novo em instantes."));
    });
  }

  const jaConectado = (conectado && !conectouAgora) || conectouAgora;

  return (
    <Card className="min-w-0 max-w-full overflow-hidden" data-testid="painel-login-codex">
      <CardHeader>
        <CardTitle>{t("Contas ChatGPT desta empresa")}</CardTitle>
        <CardDescription>
          {t(
            "Cada empresa conecta a própria conta do ChatGPT. Abra o link e entre com a conta que tem a assinatura. No fim, o navegador vai para http://127.0.0.1:1455/auth/callback, que pode não abrir — é esperado. Copie esse endereço inteiro, da barra do navegador, e cole aqui.",
          )}
        </CardDescription>
      </CardHeader>
      <CardContent className="max-w-3xl space-y-4">
        <p className="text-sm">{t("Adicione outra conta sem apagar a atual. A nova conta será a principal. Para usar outra empresa, selecione-a no menu superior antes de conectar.")}</p>
        {contas.map((conta) => (
          <div key={conta.subject} className="flex flex-wrap items-center justify-between gap-3 rounded-lg border p-3">
            <span className="min-w-0 break-all text-sm">{conta.nome} · {conta.principal ? t("Principal") : t("Salva")}</span>
            {!conta.principal && conta.subject && <Button variant="outline" disabled={pendente} onClick={() => startTransition(async () => {
              setErro(null);
              try {
                const r = await usarContaChatGpt(conta.subject, organizationId);
                if (!r.ok) {
                  if (r.error === "mfa_required") return irAoDesafioDeMfa();
                  setErro(t(NOSSAS_MENSAGENS[r.error] ?? "Não foi possível selecionar a conta."));
                }
              } catch {
                setErro(t("Não foi possível confirmar a gravação. Recarregue a página antes de tentar novamente."));
              }
            })}>{t("Usar como principal")}</Button>}
          </div>
        ))}
        <div className="space-y-1">
          <Label htmlFor="codex-link" className="text-sm">
            {t("Link de acesso")}
          </Label>
          <Input className="min-w-0 w-full" id="codex-link" readOnly value={sessao.url} onFocus={(e) => e.currentTarget.select()} />
          <div className="flex flex-wrap gap-2 pt-2">
            {!tentativaUsada && <Button asChild><a href={sessao.url} target="_blank" rel="noopener noreferrer">{t("Autorizar nova conta ChatGPT")}</a></Button>}
            <Button variant="outline" disabled={pendente} onClick={() => window.location.reload()}>{t("Gerar novo link de autorização")}</Button>
          </div>
        </div>

        <div className="flex flex-col items-stretch gap-3 sm:flex-row sm:items-end">
          <div className="min-w-0 flex-1 space-y-1">
            <Label htmlFor="codex-codigo" className="text-sm">
              {t("Endereço em que o navegador parou")}
            </Label>
            <Input
              id="codex-codigo"
              value={codigo}
              onChange={(e) => setCodigo(e.target.value)}
              disabled={pendente}
              autoComplete="off"
              spellCheck={false}
            />
          </div>
          <Button onClick={conectar} disabled={pendente || tentativaUsada || codigo.trim() === ""}>
            {t("Adicionar conta")}
          </Button>
        </div>

        <div
          className="space-y-2 rounded-lg border border-warning/40 bg-warning-bg p-4 text-sm text-text"
          data-testid="aviso-login-codex"
        >
          <p className="font-medium text-warning-fg">{t("Antes de ligar")}</p>
          <ul className="list-disc space-y-1 pl-5">
            <li>
              {t(
                "A autorização usa Sign in with ChatGPT para apps auto-hospedados. O acesso depende dos termos e limites de uso da assinatura e pode mudar conforme as regras da OpenAI.",
              )}
            </li>
            <li>
              {t(
                "Este recurso vem desligado por padrão; só quem administra a instalação pode ligá-lo, em Recursos opcionais. Ligado, cada empresa conecta a própria conta aqui.",
              )}
            </li>
            <li>
              {t(
                "A assinatura tem limites de uso. Compartilhar exige permissão do plano e autorização por empresa. Isso não aumenta a cota.",
              )}
            </li>
            <li>
              {t(
                "Para atendimento de clientes em volume, prefira uma chave de API da própria organização. Se configurada, ela pode servir como reserva quando a assinatura atingir limites ou falhar.",
              )}
            </li>
          </ul>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border p-4 text-sm">
          <p data-testid="estado-login-codex">
            {jaConectado && !siwcAutorizado && !conectouAgora
              ? t("Há um login anterior salvo, mas ele ainda não autorizou o uso do plano ChatGPT. Conecte novamente por este link para listar modelos e usar a assinatura.")
              : jaConectado
              ? t(
                  "Conta conectada nesta empresa, guardada com cifra. O sistema renova o token antes de vencer — na janela de 8 dias, e também na hora em que o sistema acordar.",
                )
              : t("Nenhuma conta conectada nesta empresa ainda.")}
            {jaConectado && !validada && !conectouAgora
              ? ` ${t("Ainda sem validação registrada: gere o link de novo e conecte de novo.")}`
              : ""}
          </p>
          {jaConectado && (
            <Button variant="outline" onClick={desconectar} disabled={pendente}>
              {t("Desconectar todas as contas desta empresa")}
            </Button>
          )}
        </div>

        {conectouAgora && (
          <p className="text-sm text-muted-foreground" role="status">
            {t(
              "Login guardado com cifra nesta empresa. O agente pode usar a assinatura dentro dos limites dela; se houver falha elegível e uma reserva configurada, usa a chave de API desta organização.",
            )}
          </p>
        )}
        {erro && (
          <p className="text-sm text-destructive" role="alert">
            {erro}
          </p>
        )}
      </CardContent>
    </Card>
  );
}
