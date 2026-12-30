"use client";
import { useRef, useState } from "react";
import { toast } from "sonner";
import { useT } from "@/hooks/i18n/useT";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Input } from "@/components/ui/input";
import { useAnonymizeContact } from "@/hooks/contacts/useAnonymizeContact";

interface Props {
  contactId: string;
  organizationId: string;
  retomada: boolean;
  open: boolean;
  onOpenChange: (v: boolean) => void;
}

const CONFIRM_TEXT = "ANONIMIZAR";

export function AnonymizeDialog({ contactId, organizationId, retomada, open, onOpenChange }: Props) {
  const t = useT();
  const anon = useAnonymizeContact();
  const [step, setStep] = useState<1 | 2>(1);
  const [justification, setJustification] = useState("");
  const [confirm, setConfirm] = useState("");
  const enviando = useRef(false);
  const justificativaValida = justification.trim().length >= 10 && justification.length <= 1000;

  function reset() {
    setStep(1);
    setJustification("");
    setConfirm("");
  }

  async function handleSubmit() {
    if (!open || step !== 2 || confirm !== CONFIRM_TEXT || !justificativaValida) return;
    if (enviando.current || anon.isPending) return;
    enviando.current = true;
    try {
      const res = await anon.mutateAsync({
        contact_id: contactId,
        expected_organization_id: organizationId,
        expected_anonymized: retomada,
        justification: justification.trim(),
      });
      const limite = {
        description: t("O sistema não informa se houve alterações nas interações do Instagram."),
      };
      if (res.data.contact_id !== contactId) {
        toast.error(t("Não foi possível confirmar o contato. Reabra a ficha."));
        return;
      }
      if (res.data.redaction_partial) {
        toast.warning(t("Algumas etapas falharam. Confira a ficha e retome a anonimização."), limite);
      } else if (res.data.action === "resumed") {
        toast.success(t("A retomada atualizou registros vinculados ao contato."), limite);
      } else if (res.data.action === "already_anonymized") {
        toast.info(t("O pedido foi reprocessado. A data original foi mantida."), limite);
      } else {
        toast.success(t("Contato anonimizado."), limite);
      }
      reset();
      onOpenChange(false);
    } catch {
      // hook handles toast
    } finally {
      enviando.current = false;
    }
  }

  function handleOpenChange(v: boolean) {
    if (enviando.current || anon.isPending) return;
    if (!v) reset();
    onOpenChange(v);
  }

  return (
    <Dialog open={open} onOpenChange={handleOpenChange}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle className="text-error-fg">
            {retomada ? t("Retomar anonimização (LGPD)") : t("Anonimizar contato (LGPD)")}
          </DialogTitle>
          <DialogDescription>
            {retomada
              ? t("Esta ação é irreversível. O pedido será reprocessado e a data original será preservada.")
              : t("Esta ação é irreversível. O nome será substituído por \"Cliente Anonimizado #N\", email, telefone e documento serão limpos, e atividades terão conteúdo redigido.")}
            {" "}
            {t("A revisão inclui interações do Instagram registradas aqui e ligadas a este contato, diretamente ou pela conversa. O sistema não informa quais interações foram alteradas.")}
          </DialogDescription>
        </DialogHeader>

        {step === 1 ? (
          <div className="space-y-4">
            <div className="space-y-2">
              <Label htmlFor="anon-justif">{t("Justificativa (mínimo 10 caracteres)")}</Label>
              <Textarea
                id="anon-justif"
                value={justification}
                onChange={(e) => setJustification(e.target.value)}
                placeholder={t("Ex.: Solicitação formal do titular via email em DD/MM/YYYY")}
                maxLength={1000}
                rows={4}
              />
              <p className="text-xs tabular-nums text-muted-foreground">
                {justification.trim().length}/10 {t("caracteres mínimos")}
              </p>
            </div>
            <DialogFooter className="gap-2">
              <Button variant="ghost" onClick={() => handleOpenChange(false)}>
                {t("Cancelar")}
              </Button>
              <Button
                variant="destructive"
                onClick={() => setStep(2)}
                disabled={!justificativaValida}
              >
                {t("Continuar")}
              </Button>
            </DialogFooter>
          </div>
        ) : (
          <div className="space-y-4">
            <div className="rounded-md border border-error-fg/30 bg-error-bg p-3 text-sm text-error-fg">
              {t("Para confirmar, digite")} <strong>{CONFIRM_TEXT}</strong> {t("abaixo.")}
            </div>
            <div className="space-y-2">
              <Label htmlFor="anon-confirm">{t("Confirmação")}</Label>
              <Input
                id="anon-confirm"
                value={confirm}
                onChange={(e) => setConfirm(e.target.value)}
                placeholder={CONFIRM_TEXT}
                autoComplete="off"
              />
            </div>
            <DialogFooter className="gap-2">
              <Button variant="ghost" onClick={() => setStep(1)} disabled={anon.isPending}>
                {t("Voltar")}
              </Button>
              <Button
                variant="destructive"
                onClick={handleSubmit}
                disabled={!justificativaValida || confirm !== CONFIRM_TEXT || anon.isPending}
              >
                {anon.isPending
                  ? t("Anonimizando…")
                  : retomada ? t("Confirmar retomada") : t("Anonimizar permanentemente")}
              </Button>
            </DialogFooter>
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}
