import { createHash, randomBytes, randomUUID, scryptSync, timingSafeEqual } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { AuthMfaStore } from "./auth-mfa-store.js";

const SCRYPT = { N: 32768, r: 8, p: 1, maxmem: 64 * 1024 * 1024 };
const VERIFY_TTL = 30 * 60 * 1000;
const RECOVERY_TTL = 30 * 60 * 1000;
const EMAIL_CHANGE_TTL = 30 * 60 * 1000;
type Row = Record<string, unknown>;

export const normalizedEmail = (value: string): string | null => {
  const email = value.trim().toLowerCase();
  return email.length <= 254 && /^[^\s@]+@[^\s@]+\.[^\s@]+$/u.test(email) ? email : null;
};

export const normalizedDisplayName = (value: string): string | null => {
  const name = value.trim();
  return name.length > 0 && name.length <= 80 && !/[\r\n\t]/u.test(name) ? name : null;
};
export const hashPassword = (password: string): string => {
  if (password.length < 12 || password.length > 512) throw Error("INVALID_PASSWORD");
  const salt = randomBytes(16).toString("hex");
  return `scrypt:${salt}:${scryptSync(password, salt, 32, SCRYPT).toString("hex")}`;
};

const DUMMY_HASH = "scrypt:00000000000000000000000000000000:" + "0".repeat(64);
export const verifyPassword = (password: string, hash: string | null): boolean => {
  const value = hash && /^scrypt:[a-f0-9]{32}:[a-f0-9]{64}$/u.test(hash) ? hash : DUMMY_HASH;
  const [, salt, digest] = value.split(":");
  const candidate = scryptSync(password.slice(0, 512), salt!, 32, SCRYPT);
  return (
    timingSafeEqual(candidate, Buffer.from(digest!, "hex")) &&
    value !== DUMMY_HASH &&
    password.length >= 12 &&
    password.length <= 512
  );
};
const tokenHash = (token: string) => createHash("sha256").update(token).digest("hex");

export class RegistrationStore {
  readonly mfa: AuthMfaStore;
  constructor(
    private readonly db: DatabaseSync,
    private readonly now: () => number = Date.now,
    mfaKey?: string
  ) {
    this.mfa = new AuthMfaStore(db, now, mfaKey);
  }

  /** Durable bounded fixed-window admission. Keys are hashes, not email or IP strings. */
  admitAuthAttempt(scope: string, subject: string, limit: number): boolean {
    const key = tokenHash(JSON.stringify([scope, subject]));
    const at = this.now();
    const until = at + 15 * 60_000;
    this.db.exec("BEGIN IMMEDIATE");
    try {
      this.db.prepare("DELETE FROM auth_rate_buckets WHERE expires_ms<=?").run(at);
      const prior = this.db.prepare("SELECT count FROM auth_rate_buckets WHERE key=?").get(key);
      const count = Number(prior?.count ?? 0);
      if (
        count >= limit ||
        (!prior &&
          Number(this.db.prepare("SELECT COUNT(*) n FROM auth_rate_buckets").get()?.n) >= 8192)
      ) {
        this.db.exec("COMMIT");
        return false;
      }
      this.db
        .prepare(
          "INSERT INTO auth_rate_buckets(key,count,expires_ms) VALUES(?,1,?) ON CONFLICT(key) DO UPDATE SET count=count+1"
        )
        .run(key, until);
      this.db.exec("COMMIT");
      return true;
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }
  }

  verifyOwnerPassword(ownerId: string, password: string): boolean {
    const row = this.db
      .prepare(
        "SELECT password_hash FROM auth_accounts WHERE owner_id=? AND verified_at IS NOT NULL"
      )
      .get(ownerId);
    return verifyPassword(
      password,
      typeof row?.password_hash === "string" ? row.password_hash : null
    );
  }

  requestEmailVerification(
    email: string,
    password: string,
    existingOnly = false,
    displayName: string | null = null
  ): string | null {
    const normalized = normalizedEmail(email);
    if (!normalized) throw Error("INVALID_EMAIL");
    if (displayName !== null && !normalizedDisplayName(displayName)) throw Error("INVALID_NAME");
    const passwordHash = hashPassword(password);
    const existing = this.db
      .prepare("SELECT owner_id, password_hash, verified_at FROM auth_accounts WHERE email = ?")
      .get(normalized) as Row | undefined;
    if (existingOnly && !existing) return null;
    if (existing?.verified_at) return null;
    if (
      existing &&
      !verifyPassword(
        password,
        typeof existing.password_hash === "string" ? existing.password_hash : ""
      )
    )
      return null;
    const ownerId = existing ? String(existing.owner_id) : randomUUID();
    const token = randomBytes(32).toString("base64url");
    const at = new Date(this.now()).toISOString();
    this.db.exec("BEGIN IMMEDIATE");
    try {
      if (!existing) {
        this.db
          .prepare(
            "INSERT INTO auth_accounts (owner_id,email,password_hash,google_sub,verified_at,created_at,updated_at) VALUES (?,?,?,NULL,NULL,?,?)"
          )
          .run(ownerId, normalized, passwordHash, at, at);
      }
      this.db.prepare("DELETE FROM auth_email_verifications WHERE owner_id = ?").run(ownerId);
      this.db
        .prepare(
          "INSERT INTO auth_email_verifications (token_hash,owner_id,expires_at,created_at,display_name) VALUES (?,?,?,?,?)"
        )
        .run(
          tokenHash(token),
          ownerId,
          new Date(this.now() + VERIFY_TTL).toISOString(),
          at,
          displayName
        );
      this.db.exec("COMMIT");
      return token;
    } catch (cause) {
      this.db.exec("ROLLBACK");
      throw cause;
    }
  }

  confirmEmail(
    token: string,
    onConfirmed?: (ownerId: string, displayName: string | null) => void
  ): string | null {
    if (!/^[A-Za-z0-9_-]{43}$/u.test(token)) return null;
    this.db.exec("BEGIN IMMEDIATE");
    try {
      const row = this.db
        .prepare(
          "SELECT owner_id, display_name FROM auth_email_verifications WHERE token_hash=? AND consumed_at IS NULL AND expires_at>?"
        )
        .get(tokenHash(token), new Date(this.now()).toISOString()) as Row | undefined;
      if (!row) {
        this.db.exec("ROLLBACK");
        return null;
      }
      const ownerId = String(row.owner_id);
      const at = new Date(this.now()).toISOString();
      this.db
        .prepare("UPDATE auth_email_verifications SET consumed_at=? WHERE token_hash=?")
        .run(at, tokenHash(token));
      this.db
        .prepare("UPDATE auth_accounts SET verified_at=?,updated_at=? WHERE owner_id=?")
        .run(at, at, ownerId);
      this.db
        .prepare(
          "INSERT INTO identity_actors (actor_id,owner_id,kind,status,created_at,updated_at) VALUES (?,?,'owner','active',?,?)"
        )
        .run(ownerId, ownerId, at, at);
      this.db.exec("COMMIT");
      // Optional profile initialization cannot roll back an already committed identity.
      try {
        onConfirmed?.(ownerId, typeof row.display_name === "string" ? row.display_name : null);
      } catch {
        // Authentication is independent of the display-name preference.
      }
      return ownerId;
    } catch (cause) {
      this.db.exec("ROLLBACK");
      throw cause;
    }
  }

  authenticateEmail(
    email: string,
    password: string,
    onFailedVerified?: (ownerId: string) => void
  ): string | null {
    const normalized = normalizedEmail(email);
    const row = normalized
      ? (this.db
          .prepare("SELECT owner_id,password_hash,verified_at FROM auth_accounts WHERE email=?")
          .get(normalized) as Row | undefined)
      : undefined;
    const matches = verifyPassword(
      password,
      typeof row?.password_hash === "string" ? row.password_hash : null
    );
    if (matches && row?.verified_at) return String(row.owner_id);
    if (row?.verified_at && typeof row.owner_id === "string") onFailedVerified?.(row.owner_id);
    return null;
  }

  /** Legacy shape kept for existing account UI/tests; external methods are
   * exposed separately so old consumers see the exact two-field object. */
  methods(ownerId: string): { email: boolean; google: boolean } | null {
    const row = this.db
      .prepare("SELECT password_hash,google_sub FROM auth_accounts WHERE owner_id=?")
      .get(ownerId) as Row | undefined;
    return row ? { email: Boolean(row.password_hash), google: Boolean(row.google_sub) } : null;
  }

  externalMethods(ownerId: string): { microsoft: boolean; telegram: boolean } | null {
    const row = this.db
      .prepare("SELECT microsoft_sub,telegram_id FROM auth_accounts WHERE owner_id=?")
      .get(ownerId) as Row | undefined;
    return row
      ? { microsoft: Boolean(row.microsoft_sub), telegram: Boolean(row.telegram_id) }
      : null;
  }

  requestEmailChange(
    ownerId: string,
    currentPassword: string,
    desiredEmail: string
  ): string | null {
    const newEmail = normalizedEmail(desiredEmail);
    if (!newEmail) throw Error("INVALID_EMAIL");
    this.db.exec("BEGIN IMMEDIATE");
    try {
      if (
        this.db
          .prepare(
            "SELECT 1 FROM kosmora_owner_data_lifecycle WHERE owner_id=? AND state<>'active'"
          )
          .get(ownerId)
      )
        throw Error("OWNER_DATA_FENCED");
      const current = this.db
        .prepare(
          "SELECT email,password_hash FROM auth_accounts WHERE owner_id=? AND verified_at IS NOT NULL"
        )
        .get(ownerId) as Row | undefined;
      if (
        typeof current?.password_hash !== "string" ||
        !verifyPassword(currentPassword, current.password_hash) ||
        current.email === newEmail ||
        this.db.prepare("SELECT 1 FROM auth_accounts WHERE email=?").get(newEmail)
      ) {
        this.db.exec("ROLLBACK");
        return null;
      }
      const token = randomBytes(32).toString("base64url");
      const at = new Date(this.now()).toISOString();
      this.db.prepare("DELETE FROM auth_email_changes WHERE owner_id=?").run(ownerId);
      this.db
        .prepare(
          "INSERT INTO auth_email_changes(token_hash,owner_id,new_email,expires_at,created_at) VALUES(?,?,?,?,?)"
        )
        .run(
          tokenHash(token),
          ownerId,
          newEmail,
          new Date(this.now() + EMAIL_CHANGE_TTL).toISOString(),
          at
        );
      this.db.exec("COMMIT");
      return token;
    } catch (cause) {
      this.db.exec("ROLLBACK");
      throw cause;
    }
  }

  confirmEmailChange(token: string, revoke: (ownerId: string) => void): boolean {
    if (!/^[A-Za-z0-9_-]{43}$/u.test(token)) return false;
    this.db.exec("BEGIN IMMEDIATE");
    try {
      const row = this.db
        .prepare(
          "SELECT owner_id,new_email FROM auth_email_changes WHERE token_hash=? AND expires_at>?"
        )
        .get(tokenHash(token), new Date(this.now()).toISOString()) as Row | undefined;
      if (!row) {
        this.db.exec("ROLLBACK");
        return false;
      }
      const ownerId = String(row.owner_id),
        email = String(row.new_email);
      if (
        this.db
          .prepare(
            "SELECT 1 FROM kosmora_owner_data_lifecycle WHERE owner_id=? AND state<>'active'"
          )
          .get(ownerId) ||
        this.db.prepare("SELECT 1 FROM auth_accounts WHERE email=?").get(email)
      ) {
        this.db.exec("ROLLBACK");
        return false;
      }
      const at = new Date(this.now()).toISOString();
      const updated = this.db
        .prepare(
          "UPDATE auth_accounts SET email=?,updated_at=? WHERE owner_id=? AND verified_at IS NOT NULL AND password_hash IS NOT NULL"
        )
        .run(email, at, ownerId);
      if (updated.changes !== 1) {
        this.db.exec("ROLLBACK");
        return false;
      }
      this.invalidateAccountLinks(ownerId);
      revoke(ownerId);
      this.db.exec("COMMIT");
      return true;
    } catch (cause) {
      this.db.exec("ROLLBACK");
      throw cause;
    }
  }

  authenticateGoogle(email: string, subject: string): string | null {
    const normalized = normalizedEmail(email);
    if (!normalized || !/^[A-Za-z0-9_-]{1,255}$/u.test(subject)) return null;
    const bySubject = this.db
      .prepare("SELECT owner_id FROM auth_accounts WHERE google_sub=?")
      .get(subject) as Row | undefined;
    if (bySubject) return String(bySubject.owner_id);
    // An email match does not authorize implicit linking of a second login method.
    if (this.db.prepare("SELECT 1 FROM auth_accounts WHERE email=?").get(normalized)) return null;
    const ownerId = randomUUID();
    const at = new Date(this.now()).toISOString();
    this.db.exec("BEGIN IMMEDIATE");
    try {
      this.db
        .prepare(
          "INSERT INTO auth_accounts (owner_id,email,password_hash,google_sub,verified_at,created_at,updated_at) VALUES (?,?,NULL,?,?,?,?)"
        )
        .run(ownerId, normalized, subject, at, at, at);
      this.db
        .prepare(
          "INSERT INTO identity_actors (actor_id,owner_id,kind,status,created_at,updated_at) VALUES (?,?,'owner','active',?,?)"
        )
        .run(ownerId, ownerId, at, at);
      this.db.exec("COMMIT");
      return ownerId;
    } catch (cause) {
      this.db.exec("ROLLBACK");
      throw cause;
    }
  }

  linkGoogle(ownerId: string, subject: string): boolean {
    if (!/^[A-Za-z0-9_-]{1,255}$/u.test(subject)) return false;
    try {
      const result = this.db
        .prepare(
          "UPDATE auth_accounts SET google_sub=?,updated_at=? WHERE owner_id=? AND verified_at IS NOT NULL AND google_sub IS NULL"
        )
        .run(subject, new Date(this.now()).toISOString(), ownerId);
      return result.changes === 1;
    } catch {
      return false;
    }
  }

  /** External identity providers (Microsoft/Telegram) follow the same rules as
   * Google: a provider subject is authoritative, an email match never links
   * silently, and registration requires a verified external identity. */
  authenticateExternal(input: {
    provider: "microsoft" | "telegram";
    subject: string;
    email?: string | null;
  }): string | null {
    const column = input.provider === "microsoft" ? "microsoft_sub" : "telegram_id";
    // Telegram IDs are numeric; Microsoft `sub` is opaque. Bound both.
    const subjectPattern =
      input.provider === "telegram" ? /^[0-9]{1,20}$/u : /^[A-Za-z0-9_-]{1,255}$/u;
    if (!subjectPattern.test(input.subject)) return null;
    const normalized = input.email ? normalizedEmail(input.email) : null;
    if (input.provider === "microsoft" && !normalized) return null;
    const bySubject = this.db
      .prepare(`SELECT owner_id FROM auth_accounts WHERE ${column}=?`)
      .get(input.subject) as Row | undefined;
    if (bySubject) return String(bySubject.owner_id);
    if (normalized && this.db.prepare("SELECT 1 FROM auth_accounts WHERE email=?").get(normalized))
      return null;
    const ownerId = randomUUID();
    const at = new Date(this.now()).toISOString();
    this.db.exec("BEGIN IMMEDIATE");
    try {
      this.db
        .prepare(
          `INSERT INTO auth_accounts (owner_id,email,password_hash,${column},verified_at,created_at,updated_at) VALUES (?,?,NULL,?,?,?,?)`
        )
        .run(ownerId, normalized ?? `telegram:${input.subject}`, input.subject, at, at, at);
      this.db
        .prepare(
          "INSERT INTO identity_actors (actor_id,owner_id,kind,status,created_at,updated_at) VALUES (?,?,'owner','active',?,?)"
        )
        .run(ownerId, ownerId, at, at);
      this.db.exec("COMMIT");
      return ownerId;
    } catch (cause) {
      this.db.exec("ROLLBACK");
      throw cause;
    }
  }

  linkExternal(ownerId: string, provider: "microsoft" | "telegram", subject: string): boolean {
    const column = provider === "microsoft" ? "microsoft_sub" : "telegram_id";
    const subjectPattern = provider === "telegram" ? /^[0-9]{1,20}$/u : /^[A-Za-z0-9_-]{1,255}$/u;
    if (!subjectPattern.test(subject)) return false;
    try {
      const result = this.db
        .prepare(
          `UPDATE auth_accounts SET ${column}=?,updated_at=? WHERE owner_id=? AND verified_at IS NOT NULL AND ${column} IS NULL`
        )
        .run(subject, new Date(this.now()).toISOString(), ownerId);
      return result.changes === 1;
    } catch {
      return false;
    }
  }

  // A change of credentials invalidates proofs issued before it. Keep this
  // inside the same transaction so a failed update leaves valid links alone.
  private invalidateAccountLinks(ownerId: string) {
    this.db.prepare("DELETE FROM auth_email_changes WHERE owner_id=?").run(ownerId);
    this.db.prepare("DELETE FROM auth_password_resets WHERE owner_id=?").run(ownerId);
  }

  addPassword(ownerId: string, password: string): boolean {
    const passwordHash = hashPassword(password);
    this.db.exec("BEGIN IMMEDIATE");
    try {
      const result = this.db
        .prepare(
          "UPDATE auth_accounts SET password_hash=?,updated_at=? WHERE owner_id=? AND verified_at IS NOT NULL AND password_hash IS NULL"
        )
        .run(passwordHash, new Date(this.now()).toISOString(), ownerId);
      if (result.changes === 1) this.invalidateAccountLinks(ownerId);
      this.db.exec("COMMIT");
      return result.changes === 1;
    } catch (cause) {
      this.db.exec("ROLLBACK");
      throw cause;
    }
  }

  requestPasswordReset(email: string): string | null {
    const normalized = normalizedEmail(email);
    if (!normalized) return null;
    this.db.exec("BEGIN IMMEDIATE");
    try {
      const account = this.db
        .prepare("SELECT owner_id FROM auth_accounts WHERE email=? AND verified_at IS NOT NULL")
        .get(normalized) as Row | undefined;
      if (!account) {
        this.db.exec("ROLLBACK");
        return null;
      }
      const ownerId = String(account.owner_id);
      const token = randomBytes(32).toString("base64url");
      const at = new Date(this.now()).toISOString();
      this.db.prepare("DELETE FROM auth_password_resets WHERE owner_id=?").run(ownerId);
      this.db
        .prepare(
          "INSERT INTO auth_password_resets (token_hash,owner_id,expires_at,created_at) VALUES (?,?,?,?)"
        )
        .run(tokenHash(token), ownerId, new Date(this.now() + RECOVERY_TTL).toISOString(), at);
      this.db.exec("COMMIT");
      return token;
    } catch (cause) {
      this.db.exec("ROLLBACK");
      throw cause;
    }
  }

  resetPassword(token: string, password: string, revoke: (ownerId: string) => void): boolean {
    if (!/^[A-Za-z0-9_-]{43}$/u.test(token)) return false;
    if (password.length < 12 || password.length > 512) throw Error("INVALID_PASSWORD");
    // Reject invalid tokens before expensive password hashing, then recheck in the transaction.
    if (
      !this.db
        .prepare(
          "SELECT 1 FROM auth_password_resets WHERE token_hash=? AND consumed_at IS NULL AND expires_at>?"
        )
        .get(tokenHash(token), new Date(this.now()).toISOString())
    )
      return false;
    const passwordHash = hashPassword(password);
    this.db.exec("BEGIN IMMEDIATE");
    try {
      const row = this.db
        .prepare(
          "SELECT owner_id FROM auth_password_resets WHERE token_hash=? AND consumed_at IS NULL AND expires_at>?"
        )
        .get(tokenHash(token), new Date(this.now()).toISOString()) as Row | undefined;
      if (!row) {
        this.db.exec("ROLLBACK");
        return false;
      }
      const ownerId = String(row.owner_id);
      const at = new Date(this.now()).toISOString();
      this.db
        .prepare(
          "UPDATE auth_accounts SET password_hash=?,updated_at=? WHERE owner_id=? AND verified_at IS NOT NULL"
        )
        .run(passwordHash, at, ownerId);
      this.db
        .prepare("UPDATE auth_password_resets SET consumed_at=? WHERE token_hash=?")
        .run(at, tokenHash(token));
      this.db.prepare("DELETE FROM auth_email_changes WHERE owner_id=?").run(ownerId);
      revoke(ownerId);
      this.db.exec("COMMIT");
      return true;
    } catch (cause) {
      this.db.exec("ROLLBACK");
      throw cause;
    }
  }

  changePassword(
    ownerId: string,
    currentPassword: string,
    newPassword: string,
    revoke: (ownerId: string) => void
  ): boolean {
    const passwordHash = hashPassword(newPassword);
    this.db.exec("BEGIN IMMEDIATE");
    try {
      const row = this.db
        .prepare(
          "SELECT password_hash FROM auth_accounts WHERE owner_id=? AND verified_at IS NOT NULL"
        )
        .get(ownerId) as Row | undefined;
      if (
        typeof row?.password_hash !== "string" ||
        !verifyPassword(currentPassword, row.password_hash)
      ) {
        this.db.exec("ROLLBACK");
        return false;
      }
      this.db
        .prepare("UPDATE auth_accounts SET password_hash=?,updated_at=? WHERE owner_id=?")
        .run(passwordHash, new Date(this.now()).toISOString(), ownerId);
      this.invalidateAccountLinks(ownerId);
      revoke(ownerId);
      this.db.exec("COMMIT");
      return true;
    } catch (cause) {
      this.db.exec("ROLLBACK");
      throw cause;
    }
  }

  removeMethod(
    ownerId: string,
    method: "email" | "google",
    password: string,
    revoke: (ownerId: string) => void
  ): boolean {
    this.db.exec("BEGIN IMMEDIATE");
    try {
      const row = this.db
        .prepare(
          "SELECT password_hash,google_sub FROM auth_accounts WHERE owner_id=? AND verified_at IS NOT NULL"
        )
        .get(ownerId) as Row | undefined;
      if (
        typeof row?.password_hash !== "string" ||
        !row.google_sub ||
        !verifyPassword(password, row.password_hash)
      ) {
        this.db.exec("ROLLBACK");
        return false;
      }
      const column = method === "email" ? "password_hash" : "google_sub";
      this.db
        .prepare(`UPDATE auth_accounts SET ${column}=NULL,updated_at=? WHERE owner_id=?`)
        .run(new Date(this.now()).toISOString(), ownerId);
      this.invalidateAccountLinks(ownerId);
      revoke(ownerId);
      this.db.exec("COMMIT");
      return true;
    } catch (cause) {
      this.db.exec("ROLLBACK");
      throw cause;
    }
  }
}
