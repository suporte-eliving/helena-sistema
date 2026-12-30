import { createHmac, randomUUID } from "node:crypto";
import { describe, expect, it } from "vitest";
import { decodePlay, playSettings } from "./contract";

const secret = randomUUID(),
  now = Date.now(),
  time = new Date(now).toISOString();
const base = {
  eventType: "student.created",
  schemaVersion: "1.0",
  eventId: "evt_" + randomUUID(),
  occurredAt: new Date(now - 86400000).toISOString(),
  idempotencyKey: "eliving-play:student.created:qa",
  source: {
    platform: "eliving-play",
    platformVersion: "3.2.0",
    companyId: "play-hml",
    environment: "staging",
  },
  student: {
    id: "qa",
    email: "qa@example.invalid",
    name: "Teste",
    emailVerified: true,
    isMinor: false,
    profileVersion: 1,
    level: null,
    placementLevel: null,
    communicationConsent: {
      emailOptIn: false,
      whatsappOptIn: false,
      version: 0,
      email: null,
      whatsapp: null,
      consentedAt: null,
    },
  },
  course: null,
  module: null,
  lesson: null,
  progress: null,
  inactivity: null,
  certificate: null,
};
function signed(value: unknown = base, stamp = time, key = secret) {
  const body = Buffer.from(JSON.stringify(value));
  const mac = createHmac("sha256", key)
    .update(stamp + ".")
    .update(body)
    .digest("hex");
  return {
    body,
    headers: new Headers({
      "X-Eliving-Play-Platform": "eliving-play",
      "X-Eliving-Play-Event-Id": base.eventId,
      "X-Eliving-Play-Timestamp": stamp,
      "X-Eliving-Play-Signature": "sha256=" + mac,
      "X-Eliving-Play-Schema-Version": "1.0",
    }),
  };
}
describe("eLiving.Play • contrato da conexão de teste", () => {
  it.each([-301, -300, 0, 300, 301])("janela de entrega em %i s", (delta) => {
    const { headers, body } = signed(base, new Date(now + delta * 1000).toISOString());
    expect(decodePlay(headers, body, secret, now).status).toBe(Math.abs(delta) > 300 ? 401 : 200);
  });
  it.each(["Signature", "Timestamp", "Platform", "Event-Id", "Schema-Version"])(
    "cabeçalho obrigatório %s",
    (suffix) => {
      const { headers, body } = signed();
      headers.delete("X-Eliving-Play-" + suffix);
      expect(decodePlay(headers, body, secret, now).status).not.toBe(200);
    },
  );
  it("recusa outra chave, assinatura malformada, corpo alterado e cabeçalho legado", () => {
    const { headers, body } = signed();
    expect(decodePlay(headers, body, randomUUID(), now).status).toBe(401);
    expect(decodePlay(headers, Buffer.concat([body, Buffer.from(" ")]), secret, now).status).toBe(
      401,
    );
    headers.set("X-Palco-Platform", "palco-cursos");
    expect(decodePlay(headers, body, secret, now).status).toBe(401);
    headers.delete("X-Palco-Platform");
    headers.set("X-Eliving-Play-Signature", "sha256=0");
    expect(decodePlay(headers, body, secret, now).status).toBe(401);
  });
  it.each([
    { student: { ...base.student, isMinor: true } },
    { student: { ...base.student, emailVerified: false } },
    {
      student: {
        ...base.student,
        communicationConsent: { ...base.student.communicationConsent, emailOptIn: "false" },
      },
    },
    {
      student: {
        ...base.student,
        communicationConsent: { ...base.student.communicationConsent, emailOptIn: true },
      },
    },
    { source: { ...base.source, companyId: "eliving-cursos" } },
    { source: { ...base.source, environment: "production" } },
    { source: { ...base.source, platform: "palco-cursos" } },
    { schemaVersion: "1.1" },
    { eventId: "evt_" + randomUUID() },
    { progress: { percent: 100 } },
    { eventType: "student.inactive" },
    { student: null },
    { phone: "+550000000000" },
    { idempotencyKey: "eliving-play:course.started:q" },
  ])("recusa envelope incompatível %#", (change) => {
    const { headers, body } = signed({ ...base, ...change });
    expect(decodePlay(headers, body, secret, now).status).toBe(422);
  });
  it("não habilita receptor com configuração incompleta nem em produção", () => {
    expect(playSettings.safeParse({ ELIVING_PLAY_RECEIVER: "staging" }).success).toBe(false);
    expect(
      playSettings.safeParse({
        ELIVING_PLAY_RECEIVER: "production",
        ELIVING_PLAY_CONNECTION_ID: randomUUID(),
        ELIVING_PLAY_ORG_ID: randomUUID(),
        ELIVING_PLAY_WEBHOOK_SECRET: secret,
      }).success,
    ).toBe(false);
  });
});
