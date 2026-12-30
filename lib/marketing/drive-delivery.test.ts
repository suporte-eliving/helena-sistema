import { describe, it, expect } from "vitest";
import { signDriveDeliveryToken, verifyDriveDeliveryToken } from "./drive-delivery";

const input = { org: "685b4119-eb44-4f2c-b901-41845cd845cf", asset: "3945badb-105b-44a0-b256-e69436147f84", version: "revision-1" };
describe("private Drive delivery capabilities", () => {
  it("binds the tenant, asset and approved version, with an expiry", () => {
    const token = signDriveDeliveryToken(input, "test-secret", 1000000);
    expect(verifyDriveDeliveryToken(token, "test-secret", 1000000)).toMatchObject(input);
    expect(verifyDriveDeliveryToken(token, "other-secret", 1000000)).toBeNull();
    expect(verifyDriveDeliveryToken(token, "test-secret", 1000000 + 86400000)).toBeNull();
  });
  it("rejects payload tampering and malformed or unsigned credentials", () => {
    const token = signDriveDeliveryToken(input, "test-secret", 1000000);
    const [payload, signature] = token.split(".");
    if (!payload || !signature) throw new Error("Fixture de token inválida.");
    const modified = JSON.parse(Buffer.from(payload, "base64url").toString());
    modified.org = "00000000-0000-4000-8000-000000000001";
    expect(verifyDriveDeliveryToken(`${Buffer.from(JSON.stringify(modified)).toString("base64url")}.${signature}`, "test-secret", 1000000)).toBeNull();
    for (const value of ["", "abc.def", token + ".extra", "x".repeat(1700)]) expect(verifyDriveDeliveryToken(value, "test-secret", 1000000)).toBeNull();
    expect(verifyDriveDeliveryToken(token, "", 1000000)).toBeNull();
    expect(() => signDriveDeliveryToken(input, "")).toThrow();
  });
});
