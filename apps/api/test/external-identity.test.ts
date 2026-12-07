import { createHash, createHmac, generateKeyPairSync, sign } from "node:crypto";
import { openDatabase, runMigrations } from "@cosmora/db";
import { describe, expect, it } from "vitest";
import { RegistrationStore } from "../src/registration-store.js";
import { MicrosoftIdentity, newMicrosoftTransaction } from "../src/microsoft-identity.js";
import { TelegramIdentity } from "../src/telegram-identity.js";

describe("Microsoft sign-in validation", () => {
  it("uses PKCE/state/nonce, verifies signature and rejects altered claims", async () => {
    const { privateKey, publicKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
    const key = { ...publicKey.export({ format: "jwk" }), kid: "fixture-key", use: "sig" };
    const transaction = newMicrosoftTransaction();
    const now = Date.now();
    const token = (override: Record<string, unknown> = {}) => {
      const header = Buffer.from(JSON.stringify({ alg: "RS256", kid: key.kid })).toString(
        "base64url"
      );
      const payload = Buffer.from(
        JSON.stringify({
          iss: "https://login.microsoftonline.com/common/v2.0",
          aud: "fixture-client-id",
          sub: "ms-sub-1234567890",
          email: "ms@example.com",
          email_verified: true,
          nonce: transaction.nonce,
          exp: Math.floor(now / 1000) + 600,
          iat: Math.floor(now / 1000),
          ...override
        })
      ).toString("base64url");
      const signature = sign(
        "RSA-SHA256",
        Buffer.from(`${header}.${payload}`),
        privateKey
      ).toString("base64url");
      return `${header}.${payload}.${signature}`;
    };
    const requested: string[] = [];
    const fakeFetch: typeof fetch = (input) => {
      const url = input instanceof Request ? input.url : input.toString();
      requested.push(url);
      if (url.includes("/keys")) return Promise.resolve(Response.json({ keys: [key] }));
      if (url.includes("/token")) return Promise.resolve(Response.json({ id_token: token() }));
      throw Error("Unexpected remote endpoint");
    };
    const ms = new MicrosoftIdentity(
      "fixture-client-id",
      "fixture-secret",
      "https://kosmora.example/auth/microsoft/callback",
      fakeFetch,
      () => now
    );
    const destination = new URL(ms.authorizationUrl(transaction));
    expect(destination.origin).toBe("https://login.microsoftonline.com");
    expect(destination.searchParams.get("response_type")).toBe("code");
    expect(destination.searchParams.get("state")).toBe(transaction.state);
    expect(destination.searchParams.get("nonce")).toBe(transaction.nonce);
    expect(destination.searchParams.get("code_challenge_method")).toBe("S256");
    expect(await ms.exchange("one-time-code", transaction)).toEqual({
      email: "ms@example.com",
      subject: "ms-sub-1234567890"
    });
    expect(requested).toEqual([
      "https://login.microsoftonline.com/common/oauth2/v2.0/token",
      "https://login.microsoftonline.com/common/discovery/v2.0/keys"
    ]);
    await expect(
      ms.verifyIdToken(token({ aud: "another-app" }), transaction.nonce)
    ).rejects.toThrow();
    await expect(
      ms.verifyIdToken(token({ email_verified: false }), transaction.nonce)
    ).rejects.toThrow();
    await expect(ms.verifyIdToken(token(), "wrong-nonce")).rejects.toThrow();
    await expect(
      ms.verifyIdToken(token({ iss: "https://evil.example/v2.0" }), transaction.nonce)
    ).rejects.toThrow();
  });
});

describe("Telegram login widget verification", () => {
  const token = "123456:fixture-bot-token";
  const signPayload = (fields: Record<string, string>, nowSec: number) => {
    const data: Record<string, string> = { ...fields, auth_date: String(nowSec) };
    const check = Object.keys(data)
      .sort()
      .map((key) => `${key}=${data[key]}`)
      .join("\n");
    // Telegram derives the secret as SHA256(token), so sign with that digest.
    const derived = createHash("sha256").update(token).digest();
    return {
      ...data,
      hash: createHmac("sha256", derived).update(check).digest("hex")
    };
  };

  it("accepts a correctly signed payload and returns the stable subject", () => {
    const telegram = new TelegramIdentity(token);
    const now = Date.now();
    const payload = signPayload({ id: "123456789", first_name: "Test" }, Math.floor(now / 1000));
    expect(telegram.verify(payload, now)).toBe("123456789");
  });

  it("rejects tampering, stale timestamps and bad hash", () => {
    const telegram = new TelegramIdentity(token);
    const now = Date.now();
    const valid = signPayload({ id: "123456789", first_name: "Test" }, Math.floor(now / 1000));
    expect(telegram.verify({ ...valid, first_name: "Tampered" }, now)).toBeNull();
    expect(telegram.verify(valid, now + 25 * 60 * 60 * 1000)).toBeNull();
    expect(telegram.verify({ ...valid, hash: "0".repeat(64) }, now)).toBeNull();
    expect(telegram.verify({ ...valid, id: "not-a-number" }, now)).toBeNull();
  });

  it("fails closed when the bot token is missing", () => {
    expect(() => new TelegramIdentity("")).toThrow();
  });
});

describe("external identity registration", () => {
  it("creates a verified owner from Microsoft/Telegram subjects without implicit email linking", async () => {
    const db = openDatabase(":memory:");
    await runMigrations(db);
    try {
      const store = new RegistrationStore(db.sqlite);
      const msOwner = store.authenticateExternal({
        provider: "microsoft",
        subject: "ms-sub-abc",
        email: "ms@example.com"
      });
      expect(msOwner).toBeTruthy();
      // A repeated provider subject returns the same owner, no duplicate.
      expect(
        store.authenticateExternal({
          provider: "microsoft",
          subject: "ms-sub-abc",
          email: "ms@example.com"
        })
      ).toBe(msOwner);
      const tgOwner = store.authenticateExternal({ provider: "telegram", subject: "123456789" });
      expect(tgOwner).toBeTruthy();
      expect(tgOwner).not.toBe(msOwner);
      // An existing email cannot be silently claimed by another provider.
      expect(
        store.authenticateExternal({
          provider: "microsoft",
          subject: "other-sub",
          email: "ms@example.com"
        })
      ).toBeNull();
      expect(store.methods(msOwner!)).toEqual({ email: false, google: false });
      expect(store.externalMethods(msOwner!)).toEqual({ microsoft: true, telegram: false });
      // A verified owner can explicitly link Telegram afterwards.
      expect(store.linkExternal(msOwner!, "telegram", "987654321")).toBe(true);
      expect(store.authenticateExternal({ provider: "telegram", subject: "987654321" })).toBe(
        msOwner
      );
      expect(store.externalMethods(msOwner!)).toEqual({ microsoft: true, telegram: true });
    } finally {
      db.close();
    }
  });
});
