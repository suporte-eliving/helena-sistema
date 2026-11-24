import { createHmac } from "node:crypto";
import fs from "node:fs";
import path from "node:path";

import { describe, expect, it } from "vitest";

import { verificationChallenge, verifyMetaSignature } from "./webhook";

const SECRET = "app-secret-hardening-test";

function sign(body: string): string {
  return `sha256=${createHmac("sha256", SECRET).update(body, "utf8").digest("hex")}`;
}

describe("lib/channels/meta/webhook — hardening de assinatura hex e timingSafeEqual no handshake", () => {
  const body = JSON.stringify({ object: "whatsapp_business_account", entry: [] });

  it("rejeita assinatura não-hex de 64 caracteres sem lançar RangeError", () => {
    const naoHex64 = `sha256=${"z".repeat(64)}`;
    const quaseHex64 = `sha256=${"a".repeat(63)}g`;

    expect(() => verifyMetaSignature(body, naoHex64, SECRET)).not.toThrow();
    expect(verifyMetaSignature(body, naoHex64, SECRET)).toBe(false);

    expect(() => verifyMetaSignature(body, quaseHex64, SECRET)).not.toThrow();
    expect(verifyMetaSignature(body, quaseHex64, SECRET)).toBe(false);
  });

  it("rejeita assinatura com sufixo '=' adicional mesmo quando os 64 primeiros hex batem", () => {
    expect(verifyMetaSignature(body, `${sign(body)}=extra`, SECRET)).toBe(false);
  });

  it("aceita assinatura hex válida (minúscula e maiúscula)", () => {
    const valid = sign(body);
    expect(verifyMetaSignature(body, valid, SECRET)).toBe(true);
    const upper = `sha256=${valid.slice("sha256=".length).toUpperCase()}`;
    expect(verifyMetaSignature(body, upper, SECRET)).toBe(true);
  });

  it("usa comparação em tempo constante (timingSafeEqual) para hub.verify_token no GET", () => {
    const fonte = fs.readFileSync(
      path.join(process.cwd(), "lib/channels/meta/webhook.ts"),
      "utf8",
    );
    const inicioFn = fonte.indexOf("export function verificationChallenge(");
    const blocoFn = fonte.slice(inicioFn, fonte.indexOf("export interface TemplateStatusEvent"));
    expect(blocoFn).not.toContain('params.get("hub.verify_token") !== expectedVerifyToken');
    expect(fonte).toContain("timingSafeEqual");

    expect(
      verificationChallenge(
        new URLSearchParams({
          "hub.mode": "subscribe",
          "hub.verify_token": "segredo-exato-123",
          "hub.challenge": "ch-ok",
        }),
        "segredo-exato-123",
      ),
    ).toBe("ch-ok");

    // Mesmo tamanho, 1 caractere diferente -> null
    expect(
      verificationChallenge(
        new URLSearchParams({
          "hub.mode": "subscribe",
          "hub.verify_token": "segredo-exato-124",
          "hub.challenge": "ch-ok",
        }),
        "segredo-exato-123",
      ),
    ).toBeNull();

    // Tamanho diferente -> null sem lançar RangeError
    expect(
      verificationChallenge(
        new URLSearchParams({
          "hub.mode": "subscribe",
          "hub.verify_token": "curto",
          "hub.challenge": "ch-ok",
        }),
        "segredo-exato-123",
      ),
    ).toBeNull();

    // Ausente -> null
    expect(
      verificationChallenge(
        new URLSearchParams({
          "hub.mode": "subscribe",
          "hub.challenge": "ch-ok",
        }),
        "segredo-exato-123",
      ),
    ).toBeNull();
  });
});
