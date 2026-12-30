import Link from "next/link";
import { z } from "zod";
import { events } from "@/lib/eliving-play/contract";

const n = z.int().nonnegative();
const states = {
  pending: "Recebido",
  waiting: "Aguardando cadastro",
  applied: "Processado",
  review: "Revisão",
  erased: "Dados apagados",
};
const labels: Record<(typeof events)[number], string> = {
  "student.created": "Cadastro",
  "student.updated": "Preferências e perfil",
  "student.inactive": "Inatividade",
  "course.started": "Início de curso",
  "lesson.completed": "Aula concluída",
  "module.completed": "Módulo concluído",
  "course.progress_updated": "Progresso",
  "course.completed": "Curso concluído",
  "certificate.issued": "Certificado emitido",
};
export const summary = z.strictObject({
  students: n,
  privacy_open: n.optional(),
  privacy_cases: z.array(z.strictObject({
    contact_id: z.uuid(),
    withdrawn_at: z.iso.datetime({ offset: true }),
  })).optional(),
  active: n,
  inactive: n,
  started: n,
  completed: n,
  certificates: n,
  progress: n.max(100),
  email: n,
  whatsapp: n,
  received: n,
  applied: n,
  waiting: n,
  review: n,
  erased: n,
  recent: z.array(
    z.strictObject({
      id: z.uuid(),
      event_type: z.enum(events),
      state: z.enum(["pending", "waiting", "applied", "review", "erased"]),
      received_at: z.iso.datetime({ offset: true }),
    }),
  ),
});
export function PlayPanel({ stats: s, registrations = false }: { stats: z.infer<typeof summary>, registrations?: boolean }) {
  const date = new Intl.DateTimeFormat("pt-BR", {
    dateStyle: "short",
    timeStyle: "short",
    timeZone: "America/Sao_Paulo",
  });
  const metrics = registrations ? [
    ["Alunos vinculados", s.students],
    ["Recebidos", s.received],
    ["Pendentes", s.waiting],
    ["Aguardando revisão", s.review],
  ] as const : [
    ["Alunos vinculados", s.students],
    ["Ativos em 7 dias", s.active],
    ["Inativos", s.inactive],
    ["Progresso médio", s.progress + "%"],
    ["Cursos iniciados", s.started],
    ["Cursos concluídos", s.completed],
    ["Certificados", s.certificates],
    ["Aguardando revisão", s.review],
  ] as const;
  return (
    <section className="space-y-5">
      <header className="space-y-2">
        <p className="text-xs font-medium tracking-wide text-muted-foreground uppercase">
          Educação / {registrations ? "Cadastros opcionais" : "Homologação"}
        </p>
        <h1 className="text-2xl font-semibold">eLiving.Play</h1>
        <p className="text-sm text-muted-foreground">
          Inglês em Cena Musical · Acesso gratuito · Mensagens e cobranças desativadas
        </p>
      </header>
      <dl className="grid grid-cols-4 gap-3">
        {metrics.map(([title, value]) => (
          <div
            key={title}
            className="space-y-2 rounded-lg border border-border bg-surface-elevated p-4"
          >
            <dt className="text-sm text-muted-foreground">{title}</dt>
            <dd className="text-2xl font-semibold tabular-nums">{value}</dd>
          </div>
        ))}
      </dl>
      {registrations && Boolean(s.privacy_open) && (
        <section className="space-y-2 rounded-lg border border-border p-4 text-sm">
          <h2 className="font-semibold">Retiradas para revisão LGPD ({s.privacy_open})</h2>
          <p>
            A Play criou estes contatos. Confira outros vínculos e eventual obrigação legal de retenção
            antes de usar o procedimento de anonimização. Os pedidos mais antigos aparecem primeiro.
          </p>
          <ul>
            {s.privacy_cases?.map((item) => (
              <li key={item.contact_id}>
                <Link href={"/app/contacts/" + item.contact_id} className="underline">
                  Revisar contato · {date.format(new Date(item.withdrawn_at))}
                </Link>
              </li>
            ))}
          </ul>
          <Link href="/app/lgpd/requests" className="underline">Consultar solicitações LGPD</Link>
        </section>
      )}
      <div className="space-y-1 rounded-lg border border-border p-4 text-sm">
        <h2 className="font-semibold">Preferências de comunicação</h2>
        <p>
          {s.email} por e-mail · {s.whatsapp} pelo WhatsApp
        </p>
        <p className="text-muted-foreground">
          {registrations
            ? "O cadastro é opcional e não autoriza mensagens, campanhas ou cobranças."
            : "As preferências valem para o curso. O WhatsApp ainda exige número e canal confirmados."}
        </p>
      </div>
      <div className="space-y-3">
        <h2 className="font-semibold">Recebimentos recentes</h2>
        <p className="text-sm text-muted-foreground">
          {s.received} recebidos · {s.applied} processados · {s.waiting} em espera · {s.review} em
          revisão · {s.erased} sem vínculo ativo
        </p>
        {s.review > 0 && (
          <p role="status" className="text-sm">
            {registrations
              ? "Confira os vínculos dos cadastros em revisão antes de tentar novamente."
              : "Confira a identidade e a versão do curso pelos recibos em revisão antes de tentar novamente."}
          </p>
        )}
        {!s.recent.length ? (
          <p className="text-sm">{registrations ? "Ainda não há solicitações de cadastro." : "Aguardando o primeiro evento de teste."}</p>
        ) : (
          <table className="w-full text-left text-sm">
            <thead>
              <tr>
                {["Recebido em Brasília", "Evento", "Situação", "Recibo"].map((k) => (
                  <th key={k} className="p-2 font-medium">
                    {k}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {s.recent.map((row) => (
                <tr key={row.id} className="border-t border-border">
                  <td className="p-2">{date.format(new Date(row.received_at))}</td>
                  <td className="p-2">{registrations && row.event_type === "student.updated" ? "Retirada de autorização" : labels[row.event_type]}</td>
                  <td className="p-2">{registrations && row.state === "erased" ? "Sem vínculo ativo" : states[row.state]}</td>
                  <td className="p-2 font-mono text-xs">{row.id}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
    </section>
  );
}
