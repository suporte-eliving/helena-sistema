import { createHmac, timingSafeEqual } from "node:crypto";
import { z } from "zod";

export const events = [
  "student.created",
  "student.updated",
  "course.started",
  "lesson.completed",
  "module.completed",
  "course.progress_updated",
  "course.completed",
  "certificate.issued",
  "student.inactive",
] as const;
const utc = z.iso.datetime({ precision: 3 });
const text = z
  .string()
  .min(1)
  .max(250)
  .refine((s) => s.trim().length > 0 && !s.includes("\0"));
const opaque = z.string().regex(/^[A-Za-z0-9._:-]{1,180}$/);
const count = z.int().min(0).max(2147483647);
const positive = count.min(1);
const proof = z
  .strictObject({
    granted: z.boolean(),
    changedAt: utc,
    source: text,
    purpose: text,
    proofId: opaque,
  })
  .nullable();
const consent = z
  .strictObject({
    version: count,
    emailOptIn: z.boolean(),
    whatsappOptIn: z.boolean(),
    consentedAt: utc.nullable(),
    email: proof,
    whatsapp: proof,
  })
  .refine(
    (c) =>
      c.emailOptIn === (c.email?.granted ?? false) &&
      c.whatsappOptIn === (c.whatsapp?.granted ?? false) &&
      (!(c.email || c.whatsapp) || c.version > 0) &&
      c.consentedAt ===
        ([c.email, c.whatsapp]
          .filter((p) => p?.granted)
          .map((p) => p!.changedAt)
          .sort()
          .at(-1) ?? null),
  );
export const envelope = z
  .strictObject({
    eventId: z
      .string()
      .regex(/^evt_[a-f\d]{8}-[a-f\d]{4}-4[a-f\d]{3}-[89ab][a-f\d]{3}-[a-f\d]{12}$/i),
    schemaVersion: z.literal("1.0"),
    eventType: z.enum(events),
    occurredAt: utc,
    idempotencyKey: z
      .string()
      .max(350)
      .regex(/^eliving-play:[a-z._]+:[A-Za-z0-9._:-]+$/),
    source: z.strictObject({
      platform: z.literal("eliving-play"),
      companyId: z.literal("play-hml"),
      environment: z.literal("staging"),
      platformVersion: text,
    }),
    student: z.strictObject({
      id: opaque,
      profileVersion: positive,
      emailVerified: z.literal(true),
      isMinor: z.literal(false),
      name: text.nullable(),
      email: z.email().max(254).nullable(),
      level: text.nullable(),
      placementLevel: text.nullable(),
      communicationConsent: consent,
    }),
    course: z
      .strictObject({
        id: z.literal("curso-eliving-play-ingles-musical"),
        code: z.literal("ELIVING_PLAY_T01"),
        category: text,
        title: text,
        cefrLevel: text,
        curriculumVersion: positive,
        requiredLessons: positive,
      })
      .nullable(),
    module: z.strictObject({ id: opaque, actNumber: count, title: text }).nullable(),
    lesson: z
      .strictObject({ id: opaque, code: text, number: z.union([text, count]), title: text })
      .nullable(),
    progress: z
      .strictObject({
        percent: count.max(100),
        completedLessons: count,
        totalLessons: positive,
        revision: positive,
        quizScore: z.null(),
        quizTotal: z.null(),
      })
      .nullable(),
    certificate: z
      .strictObject({
        id: opaque,
        verificationCode: z.string().regex(/^ELIVING-(PRE-?A1|[ABC][12])-[A-Z0-9]{6}$/),
        actTitle: text,
        cefrLevel: z.string().regex(/^(PRE-?A1|[ABC][12])$/),
        hoursCompleted: z.number().positive(),
        issuedAt: utc,
      })
      .nullable(),
    inactivity: z.strictObject({ daysInactive: count.min(14), lastActiveAt: utc }).nullable(),
  })
  .refine((e) => {
    const t = e.eventType,
      p = e.progress,
      academic = !t.startsWith("student.");
    const profile = t === "student.created" || t === "student.updated";
    const moduleEvent = t === "lesson.completed" || t === "module.completed";
    const c = e.student.communicationConsent;
    if (
      !e.idempotencyKey.startsWith("eliving-play:" + t + ":") ||
      !!e.student.email !== profile ||
      !!e.student.name !== profile ||
      !!e.course !== academic ||
      !!e.module !== moduleEvent ||
      !!e.lesson !== (t === "lesson.completed") ||
      !!e.certificate !== (t === "certificate.issued") ||
      !!e.inactivity !== (t === "student.inactive")
    )
      return false;
    if ([c.email, c.whatsapp].some((x) => x && x.changedAt > e.occurredAt)) return false;
    if (
      e.certificate &&
      (!e.certificate.verificationCode.startsWith("ELIVING-" + e.certificate.cefrLevel + "-") ||
        e.certificate.issuedAt > e.occurredAt)
    )
      return false;
    if (
      e.inactivity &&
      (!(c.emailOptIn || c.whatsappOptIn) ||
        Math.floor(
          (Date.parse(e.occurredAt) - Date.parse(e.inactivity.lastActiveAt)) / 86400000,
        ) !== e.inactivity.daysInactive)
    )
      return false;
    if (!p) return !(moduleEvent || t === "course.completed" || t === "course.progress_updated");
    return (
      p.totalLessons === e.course?.requiredLessons &&
      p.completedLessons <= p.totalLessons &&
      p.percent === Math.round((p.completedLessons / p.totalLessons) * 100) &&
      (!moduleEvent || p.completedLessons > 0) &&
      (t !== "course.completed" || p.completedLessons === p.totalLessons)
    );
  });
export type PlayEvent = z.infer<typeof envelope>;

// Autenticar os bytes recebidos. A hora da entrega muda em cada tentativa.
export function decodePlay(headers: Headers, raw: Uint8Array, secret: string, now = Date.now()) {
  const header = (suffix: string) => headers.get("X-Eliving-Play-" + suffix);
  const timestamp = header("Timestamp");
  const signature = header("Signature");
  if (
    secret.trim().length < 32 ||
    !timestamp ||
    !utc.safeParse(timestamp).success ||
    Math.abs(now - Date.parse(timestamp)) > 300000 ||
    !signature ||
    !/^sha256=[a-f0-9]{64}$/.test(signature) ||
    Array.from(headers.keys()).some((k) => k.startsWith("x-palco-"))
  )
    return { status: 401 } as const;
  const digest = createHmac("sha256", secret)
    .update(timestamp + ".")
    .update(raw)
    .digest();
  if (!timingSafeEqual(digest, Buffer.from(signature.slice(7), "hex")))
    return { status: 401 } as const;
  try {
    const result = envelope.safeParse(
      JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(raw)),
    );
    if (
      result.success &&
      Date.parse(result.data.occurredAt) <= now + 300000 &&
      header("Event-Id") === result.data.eventId &&
      header("Platform") === result.data.source.platform &&
      header("Schema-Version") === result.data.schemaVersion
    )
      return { status: 200, event: result.data } as const;
  } catch {
    /* Nunca propagar o corpo nem mensagens do parser. */
  }
  return { status: 422 } as const;
}

export const playSettings = z.object({
  ELIVING_PLAY_RECEIVER: z.literal("staging"),
  ELIVING_PLAY_CONNECTION_ID: z.uuidv4(),
  ELIVING_PLAY_ORG_ID: z.uuid(),
  ELIVING_PLAY_WEBHOOK_SECRET: z.string().min(32),
});
