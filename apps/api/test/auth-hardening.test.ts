import { afterEach, expect, it } from "vitest";
import { randomBytes } from "node:crypto";
import { IdentityStore, openDatabase, runMigrations } from "@cosmora/db";
import { loadServerConfig } from "@cosmora/config";
import { RegistrationStore, hashPassword, verifyPassword } from "../src/registration-store.js";
import { AuthMfaStore, totp } from "../src/auth-mfa-store.js";
import { buildApp } from "../src/app.js";
import { BearerSessionIdentityResolver } from "../src/identity.js";

const origin = "https://kosmora.example";
const dbs: ReturnType<typeof openDatabase>[] = [];
const apps: ReturnType<typeof buildApp>[] = [];
afterEach(async () => {
  for (const app of apps.splice(0)) await app.close();
  for (const db of dbs.splice(0)) db.close();
});
const fixture = async () => {
  const db = openDatabase(":memory:");
  dbs.push(db);
  await runMigrations(db);
  let clock = Date.now();
  const now = () => clock;
  const key = randomBytes(32).toString("hex");
  const registration = new RegistrationStore(db.sqlite, now, key);
  const identity = new IdentityStore(db.sqlite, { now });
  const password = "fixture-password-123";
  const email = "fixture@example.com";
  const verification = registration.requestEmailVerification(email, password)!;
  const owner = registration.confirmEmail(verification)!;
  const createApp = (existingOnly = false) => {
    const app = buildApp({
      config: loadServerConfig({ NODE_ENV: "test" }),
      database: db,
      identityResolver: new BearerSessionIdentityResolver(identity),
      registration: { origin, store: registration, identity, existingOnly }
    });
    apps.push(app);
    return app;
  };
  return {
    db,
    registration,
    identity,
    password,
    email,
    owner,
    now,
    createApp,
    advance: (ms: number) => {
      clock += ms;
    }
  };
};
const cookie = (value: string | string[] | undefined, name: string) => {
  const values = Array.isArray(value) ? value : value ? [value] : [];
  return values.find((entry) => entry.startsWith(name + "="))?.split(";", 1)[0] ?? "";
};
const decodeBase32 = (value: string): Buffer => {
  let bits = 0;
  let buffer = 0;
  const bytes: number[] = [];
  for (const char of value) {
    buffer = (buffer << 5) | "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567".indexOf(char);
    bits += 5;
    if (bits >= 8) {
      bits -= 8;
      bytes.push((buffer >>> bits) & 255);
    }
  }
  return Buffer.from(bytes);
};

it("persists admission across store instances, expires windows and rejects password truncation", async () => {
  const { db, registration, now, advance } = await fixture();
  for (let n = 0; n < 3; n++)
    expect(registration.admitAuthAttempt("fixture", "subject", 3)).toBe(true);
  const reopened = new RegistrationStore(db.sqlite, now);
  expect(reopened.admitAuthAttempt("fixture", "subject", 3)).toBe(false);
  expect(reopened.admitAuthAttempt("fixture", "other", 3)).toBe(true);
  advance(900001);
  expect(reopened.admitAuthAttempt("fixture", "subject", 3)).toBe(true);
  const password = "a".repeat(512);
  const hash = hashPassword(password);
  expect(verifyPassword(password, hash)).toBe(true);
  expect(verifyPassword(password + "b", hash)).toBe(false);
});

it("requires a second factor after enrollment, rotates sessions and prevents replay", async () => {
  const { db, registration, identity, owner, email, password, now, advance, createApp } =
    await fixture();
  const app = createApp();
  const original = identity.issueSession({
    ownerId: owner,
    actorId: owner,
    assurance: "single_factor",
    ttlMs: 3600000
  });
  const originalCookie = "__Host-kosmora-session=" + original.token;
  const post = (url: string, values: Record<string, string>, sessionCookie = "") =>
    app.inject({
      method: "POST",
      url,
      headers: {
        origin,
        "content-type": "application/x-www-form-urlencoded",
        cookie: sessionCookie
      },
      payload: new URLSearchParams(values).toString()
    });
  const begin = await post("/auth/account/mfa/start", { password }, originalCookie);
  expect(begin.statusCode, begin.body).toBe(200);
  const secretText = /<code>([A-Z2-7]{32})<\/code>/u.exec(begin.body)?.[1];
  expect(secretText).toBeTruthy();
  const secret = decodeBase32(secretText!);
  const enrolled = await post(
    "/auth/account/mfa/confirm",
    {
      code: totp(secret, Math.floor(now() / 30000))
    },
    originalCookie
  );
  expect(enrolled.statusCode, enrolled.body).toBe(200);
  expect(enrolled.headers["cache-control"]).toBe("no-store");
  const codes = [...enrolled.body.matchAll(/<code>([a-f0-9]{32})<\/code>/gu)].map(
    (match) => match[1]!
  );
  expect(codes).toHaveLength(10);
  expect(identity.resolveSession(original.token)).toBeNull();
  expect(() =>
    identity.issueSession({
      ownerId: owner,
      actorId: owner,
      assurance: "single_factor",
      ttlMs: 3600000
    })
  ).toThrow("Second factor required");
  expect(JSON.stringify(db.sqlite.prepare("SELECT * FROM auth_mfa_factors").all())).not.toContain(
    secretText
  );
  expect(JSON.stringify(db.sqlite.prepare("SELECT * FROM auth_mfa_recovery").all())).not.toContain(
    codes[0]
  );
  const login = async () => {
    const response = await post("/auth/login", { email, password, remember: "on" });
    expect(response.statusCode).toBe(303);
    expect(response.headers.location).toBe("/auth/mfa");
    return cookie(response.headers["set-cookie"], "__Host-kosmora-mfa");
  };
  let pending = await login();
  expect(pending).not.toBe("");
  expect(
    (
      await app.inject({
        url: "/auth/verify",
        headers: { cookie: pending, "x-forwarded-uri": "/api/v1/identity/sessions" }
      })
    ).statusCode
  ).toBe(401);
  expect(
    (await post("/auth/mfa", { code: totp(secret, Math.floor(now() / 30000)) }, pending)).statusCode
  ).toBe(403);
  advance(30000);
  const code = totp(secret, Math.floor(now() / 30000));
  const complete = await post("/auth/mfa", { code }, pending);
  expect(complete.statusCode, complete.body).toBe(303);
  const full = cookie(complete.headers["set-cookie"], "__Host-kosmora-session");
  const token = full.slice("__Host-kosmora-session=".length);
  expect(identity.resolveSession(token)?.assurance).toBe("multi_factor");
  expect((await post("/auth/mfa", { code }, pending)).statusCode).toBe(403);
  pending = await login();
  expect((await post("/auth/mfa", { code: codes[0]! }, pending)).statusCode).toBe(303);
  expect(registration.mfa.challengeOwner(pending.split("=")[1]!)).toBeNull();
  pending = await login();
  expect(
    registration.mfa.finishLogin(pending.split("=")[1]!, codes[0]!, () => "unexpected")
  ).toBeNull();
  expect(db.sqlite.prepare("SELECT COUNT(*) n FROM auth_mfa_recovery").get()?.n).toBe(9);
});

it("recognizes the published TOTP algorithm test vector", () => {
  expect(totp(Buffer.from("12345678901234567890"), 1)).toBe("287082");
});

it("rotates encrypted MFA secrets atomically and invalidates outstanding sessions and proofs", async () => {
  const { db, registration, identity, owner, now, advance } = await fixture();
  const original = identity.issueSession({
    ownerId: owner,
    actorId: owner,
    assurance: "single_factor",
    ttlMs: 3600000
  });
  const secret = decodeBase32(
    registration.mfa.beginEnrollment(owner, original.session.session_id)!
  );
  const codes = registration.mfa.confirmEnrollment(
    owner,
    original.session.session_id,
    totp(secret, Math.floor(now() / 30000)),
    () => identity.revokeAllOwnerSessions(owner, owner, "fixture_mfa_enrolled")
  );
  expect(codes).toHaveLength(10);
  const pending = registration.mfa.beginLogin(owner)!;
  const full = identity.issueSession({
    ownerId: owner,
    actorId: owner,
    assurance: "multi_factor",
    ttlMs: 3600000
  });
  const ciphertext = () =>
    db.sqlite.prepare("SELECT encrypted_secret FROM auth_mfa_factors WHERE owner_id=?").get(owner)
      ?.encrypted_secret;
  const before = ciphertext();
  const nextKey = randomBytes(32).toString("hex");
  expect(() =>
    registration.mfa.rotateOffline(nextKey, () => {
      throw Error("synthetic rollback");
    })
  ).toThrow("synthetic rollback");
  expect(ciphertext()).toBe(before);
  expect(identity.resolveSession(full.token)?.assurance).toBe("multi_factor");
  expect(registration.mfa.challengeOwner(pending)).toBe(owner);
  expect(
    registration.mfa.rotateOffline(nextKey, (id) =>
      identity.revokeAllOwnerSessions(id, id, "fixture_key_rotation")
    )
  ).toBe(1);
  expect(ciphertext()).not.toBe(before);
  expect(identity.resolveSession(full.token)).toBeNull();
  const rotated = new AuthMfaStore(db.sqlite, now, nextKey);
  expect(rotated.challengeOwner(pending)).toBeNull();
  advance(30000);
  const next = rotated.beginLogin(owner)!;
  expect(rotated.finishLogin(next, totp(secret, Math.floor(now() / 30000)), (id) => id)).toBe(
    owner
  );
  expect(db.sqlite.prepare("SELECT COUNT(*) n FROM auth_mfa_recovery").get()?.n).toBe(10);
});

it("supports closed owner login and MFA without exposing registration or recovery", async () => {
  const { createApp, email, password } = await fixture();
  const app = createApp(true);
  const login = await app.inject({ url: "/login" });
  expect(login.statusCode).toBe(200);
  expect(login.headers["referrer-policy"]).toBe("strict-origin");
  for (const untrusted of ["null", "https://other.example"]) {
    const response = await app.inject({
      method: "POST",
      url: "/auth/login",
      headers: { origin: untrusted, "content-type": "application/x-www-form-urlencoded" },
      payload: formForLogin(password)
    });
    expect(response.statusCode).toBe(403);
  }
  expect(login.body).toContain('action="/auth/login"');
  expect(login.body).not.toMatch(/href="\/(register|forgot-password)"/);
  for (const url of ["/register", "/forgot-password", "/resend-verification"])
    expect((await app.inject({ url })).statusCode).toBe(404);
  const post = (url: string, pass: string) =>
    app.inject({
      method: "POST",
      url,
      headers: { origin, "content-type": "application/x-www-form-urlencoded" },
      payload: formForLogin(pass)
    });
  function formForLogin(pass: string) {
    return new URLSearchParams({ email, password: pass }).toString();
  }
  expect((await post("/auth/register", password)).statusCode).toBe(404);
  const bad = await post("/auth/login", "incorrect-secret");
  expect(bad.statusCode).toBe(401);
  expect(bad.headers["referrer-policy"]).toBe("strict-origin");
  expect(bad.body).toContain('action="/auth/login"');
  const result = await post("/auth/login", password);
  expect(result.statusCode).toBe(303);
  const sessionCookie = cookie(result.headers["set-cookie"], "__Host-kosmora-session");
  expect(sessionCookie).not.toBe("");
  const mfa = await app.inject({ url: "/auth/account/mfa", headers: { cookie: sessionCookie } });
  expect(mfa.statusCode).toBe(200);
  expect(mfa.body).toContain("/auth/account/mfa/start");
});
