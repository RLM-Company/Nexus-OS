import { createHash, generateKeyPairSync, sign } from "node:crypto";
import { describe, expect, it } from "vitest";
import { AppleIdentity, newAppleTransaction } from "../src/apple-identity.js";

describe("Sign in with Apple validation", () => {
  const clientId = "com.kosmora.app";
  const now = Date.now();
  const { privateKey, publicKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
  const key = { ...publicKey.export({ format: "jwk" }), kid: "apple-fixture-key", use: "sig" };

  const makeToken = (
    transaction: ReturnType<typeof newAppleTransaction>,
    override: Record<string, unknown> = {}
  ) => {
    const header = Buffer.from(JSON.stringify({ alg: "RS256", kid: key.kid })).toString(
      "base64url"
    );
    const payload = Buffer.from(
      JSON.stringify({
        iss: "https://appleid.apple.com",
        aud: clientId,
        sub: "001234.apple.sub",
        email: "owner@example.com",
        email_verified: "true",
        // Apple signs a SHA-256 digest of the transaction nonce.
        nonce: createHash("sha256").update(transaction.nonce).digest("base64url"),
        exp: Math.floor(now / 1000) + 600,
        iat: Math.floor(now / 1000),
        ...override
      })
    ).toString("base64url");
    const signature = sign("RSA-SHA256", Buffer.from(`${header}.${payload}`), privateKey).toString(
      "base64url"
    );
    return `${header}.${payload}.${signature}`;
  };

  const fakeFetch: typeof fetch = (input) => {
    const url = input instanceof Request ? input.url : input.toString();
    if (url.endsWith("/auth/keys")) return Promise.resolve(Response.json({ keys: [key] }));
    throw Error("Unexpected remote endpoint");
  };

  it("uses form_post and state, verifies Apple's signature and the hashed nonce", async () => {
    const transaction = newAppleTransaction();
    const apple = new AppleIdentity(
      clientId,
      "https://kosmora.example/auth/apple/callback",
      fakeFetch,
      () => now
    );
    const destination = new URL(apple.authorizationUrl(transaction));
    expect(destination.origin).toBe("https://appleid.apple.com");
    expect(destination.searchParams.get("response_mode")).toBe("form_post");
    expect(destination.searchParams.get("response_type")).toBe("code id_token");
    expect(destination.searchParams.get("state")).toBe(transaction.state);
    expect(destination.searchParams.get("nonce")).toBe(transaction.nonce);

    const profile = await apple.verifyIdToken(makeToken(transaction), transaction);
    expect(profile).toEqual({ subject: "001234.apple.sub", email: "owner@example.com" });
  });

  it("accepts a repeat sign-in without email", async () => {
    const transaction = newAppleTransaction();
    const apple = new AppleIdentity(
      clientId,
      "https://kosmora.example/auth/apple/callback",
      fakeFetch,
      () => now
    );
    const token = makeToken(transaction, { email: undefined, email_verified: undefined });
    expect(await apple.verifyIdToken(token, transaction)).toEqual({
      subject: "001234.apple.sub",
      email: null
    });
  });

  it("rejects wrong issuer, audience, raw nonce, expired token and bad signature", async () => {
    const transaction = newAppleTransaction();
    const apple = new AppleIdentity(
      clientId,
      "https://kosmora.example/auth/apple/callback",
      fakeFetch,
      () => now
    );
    await expect(
      apple.verifyIdToken(makeToken(transaction, { iss: "https://evil.example" }), transaction)
    ).rejects.toThrow("APPLE_AUTH_FAILED");
    await expect(
      apple.verifyIdToken(makeToken(transaction, { aud: "another-app" }), transaction)
    ).rejects.toThrow("APPLE_AUTH_FAILED");
    // A token carrying the raw (unhashed) nonce must not pass.
    await expect(
      apple.verifyIdToken(makeToken(transaction, { nonce: transaction.nonce }), transaction)
    ).rejects.toThrow("APPLE_AUTH_FAILED");
    await expect(
      apple.verifyIdToken(makeToken(transaction, { exp: Math.floor(now / 1000) - 1 }), transaction)
    ).rejects.toThrow("APPLE_AUTH_FAILED");
    const tampered = makeToken(transaction).slice(0, -2) + "xx";
    await expect(apple.verifyIdToken(tampered, transaction)).rejects.toThrow("APPLE_AUTH_FAILED");
  });

  it("rejects an expired transaction", async () => {
    const transaction = { ...newAppleTransaction(), at: now - 11 * 60 * 1000 };
    const apple = new AppleIdentity(
      clientId,
      "https://kosmora.example/auth/apple/callback",
      fakeFetch,
      () => now
    );
    await expect(apple.verifyIdToken(makeToken(transaction), transaction)).rejects.toThrow(
      "APPLE_AUTH_FAILED"
    );
  });
});
