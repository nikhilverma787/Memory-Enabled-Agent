import { describe, it, expect } from "vitest";
import { hashPassword, verifyPassword } from "@/lib/auth/password";
import { signDevToken, verifyDevToken } from "@/lib/auth/require-user";

describe("Password Hashing & Verification", () => {
  it("should correctly hash and verify passwords", () => {
    const password = "mySecretPassword123!";
    const hashed = hashPassword(password);
    expect(hashed).toContain(":");
    expect(verifyPassword(password, hashed)).toBe(true);
    expect(verifyPassword("wrongPassword", hashed)).toBe(false);
  });
});

describe("Token Signing & Verification", () => {
  it("should create and verify valid tokens", () => {
    const payload = { id: "11111111-2222-3333-4444-555555555555", email: "user@example.com" };
    const token = signDevToken(payload);
    expect(token).toBeTruthy();

    const verified = verifyDevToken(token);
    expect(verified).not.toBeNull();
    expect(verified?.id).toBe(payload.id);
    expect(verified?.email).toBe(payload.email);
  });

  it("should reject tampered tokens", () => {
    const token = signDevToken({ id: "test", email: "test@example.com" });
    const parts = token.split(".");
    const tampered = `${parts[0]}.${parts[1]}.tamperedSignature`;
    expect(verifyDevToken(tampered)).toBeNull();
  });
});
