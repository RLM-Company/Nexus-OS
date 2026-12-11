import {
  createCipheriv,
  createDecipheriv,
  createHash,
  createHmac,
  randomBytes,
  timingSafeEqual
} from "node:crypto";
import type { DatabaseSync } from "node:sqlite";

const digest = (value: string) => createHash("sha256").update(value).digest("hex");
const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
export function base32(bytes: Buffer): string {
  let bits = 0;
  let value = 0;
  let out = "";
  for (const byte of bytes) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      bits -= 5;
      out += alphabet[(value >>> bits) & 31];
    }
  }
  if (bits) out += alphabet[(value << (5 - bits)) & 31];
  return out;
}
export function totp(secret: Buffer, step: number): string {
  const count = Buffer.alloc(8);
  count.writeBigUInt64BE(BigInt(step));
  const hash = createHmac("sha1", secret).update(count).digest();
  const offset = hash[hash.length - 1]! & 15;
  return String((hash.readUInt32BE(offset) & 0x7fffffff) % 1_000_000).padStart(6, "0");
}

export class AuthMfaStore {
  private readonly key: Buffer | null;
  constructor(
    private readonly db: DatabaseSync,
    private readonly now = Date.now,
    rawKey?: string
  ) {
    if (rawKey !== undefined && !/^[a-fA-F0-9]{64}$/u.test(rawKey)) throw Error("INVALID_MFA_KEY");
    this.key = rawKey === undefined ? null : Buffer.from(rawKey, "hex");
  }
  get configured() {
    return this.key !== null;
  }
  enabled(owner: string): boolean {
    return Boolean(this.db.prepare("SELECT 1 FROM auth_mfa_factors WHERE owner_id=?").get(owner));
  }
  private seal(owner: string, secret: Buffer): string {
    if (!this.key) throw Error("MFA_UNAVAILABLE");
    const iv = randomBytes(12);
    const cipher = createCipheriv("aes-256-gcm", this.key, iv);
    cipher.setAAD(Buffer.from("kosmora-mfa-v1:" + owner));
    const data = Buffer.concat([cipher.update(secret), cipher.final()]);
    return Buffer.concat([iv, cipher.getAuthTag(), data]).toString("base64url");
  }
  private open(owner: string, value: string): Buffer {
    if (!this.key) throw Error("MFA_UNAVAILABLE");
    const bytes = Buffer.from(value, "base64url");
    if (bytes.length !== 48) throw Error("MFA_INVALID_CIPHERTEXT");
    const decipher = createDecipheriv("aes-256-gcm", this.key, bytes.subarray(0, 12));
    decipher.setAAD(Buffer.from("kosmora-mfa-v1:" + owner));
    decipher.setAuthTag(bytes.subarray(12, 28));
    return Buffer.concat([decipher.update(bytes.subarray(28)), decipher.final()]);
  }
  /**
   * Offline maintenance only: all API writers must be stopped before rotation.
   * Re-encrypt every enrolled secret atomically; invalidate pending proofs and
   * revoke existing sessions. Never expose the plaintext or new key in receipts.
   * Caller must install the new key before restarting any server.
   */
  rotateOffline(nextKey: string, revokeOwner: (owner: string) => void): number {
    if (!this.key) throw Error("MFA_UNAVAILABLE");
    const next = new AuthMfaStore(this.db, this.now, nextKey);
    if (!next.key || timingSafeEqual(this.key, next.key)) throw Error("INVALID_MFA_ROTATION");
    this.db.exec("BEGIN IMMEDIATE");
    try {
      const rows = this.db
        .prepare("SELECT owner_id,encrypted_secret FROM auth_mfa_factors ORDER BY owner_id")
        .all();
      const update = this.db.prepare(
        "UPDATE auth_mfa_factors SET encrypted_secret=? WHERE owner_id=?"
      );
      for (const row of rows) {
        const owner = String(row.owner_id);
        const secret = this.open(owner, String(row.encrypted_secret));
        try {
          update.run(next.seal(owner, secret), owner);
        } finally {
          secret.fill(0);
        }
        revokeOwner(owner);
      }
      this.db.prepare("DELETE FROM auth_mfa_logins").run();
      this.db.prepare("DELETE FROM auth_mfa_enrollments").run();
      this.db.exec("COMMIT");
      return rows.length;
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }
  }

  private matchingStep(
    owner: string,
    encrypted: string,
    code: string,
    last: number
  ): number | null {
    if (!/^[0-9]{6}$/u.test(code)) return null;
    const secret = this.open(owner, encrypted);
    const current = Math.floor(this.now() / 30000);
    for (const step of [current, current - 1, current + 1]) {
      if (
        step > last &&
        step >= 0 &&
        timingSafeEqual(Buffer.from(totp(secret, step)), Buffer.from(code))
      )
        return step;
    }
    return null;
  }
  private active(owner: string) {
    return Boolean(
      this.db
        .prepare(
          "SELECT 1 FROM identity_actors WHERE owner_id=? AND actor_id=? AND kind='owner' AND status='active'"
        )
        .get(owner, owner)
    );
  }
  beginEnrollment(owner: string, session: string): string | null {
    if (!this.key || !this.active(owner) || this.enabled(owner)) return null;
    if (
      this.db
        .prepare("SELECT 1 FROM kosmora_owner_data_lifecycle WHERE owner_id=? AND state<>'active'")
        .get(owner)
    )
      return null;
    const secret = randomBytes(20);
    this.db
      .prepare(
        "INSERT INTO auth_mfa_enrollments(owner_id,session_id,encrypted_secret,expires_ms) VALUES(?,?,?,?) ON CONFLICT(owner_id) DO UPDATE SET session_id=excluded.session_id,encrypted_secret=excluded.encrypted_secret,expires_ms=excluded.expires_ms"
      )
      .run(owner, session, this.seal(owner, secret), this.now() + 600000);
    return base32(secret);
  }
  confirmEnrollment(
    owner: string,
    session: string,
    code: string,
    revoke: () => void
  ): string[] | null {
    if (!this.key) return null;
    this.db.exec("BEGIN IMMEDIATE");
    try {
      const row = this.db
        .prepare(
          "SELECT encrypted_secret FROM auth_mfa_enrollments WHERE owner_id=? AND session_id=? AND expires_ms>?"
        )
        .get(owner, session, this.now());
      const step = row ? this.matchingStep(owner, String(row.encrypted_secret), code, -1) : null;
      if (
        !row ||
        step === null ||
        this.enabled(owner) ||
        !this.active(owner) ||
        !this.db
          .prepare(
            "SELECT 1 FROM identity_sessions WHERE session_id=? AND owner_id=? AND actor_id=? AND status='active' AND expires_at>?"
          )
          .get(session, owner, owner, new Date(this.now()).toISOString()) ||
        this.db
          .prepare(
            "SELECT 1 FROM kosmora_owner_data_lifecycle WHERE owner_id=? AND state<>'active'"
          )
          .get(owner)
      ) {
        this.db.exec("ROLLBACK");
        return null;
      }
      this.db
        .prepare(
          "INSERT INTO auth_mfa_factors(owner_id,encrypted_secret,last_step,created_at) VALUES(?,?,?,?)"
        )
        .run(owner, String(row.encrypted_secret), step, new Date(this.now()).toISOString());
      const codes = Array.from({ length: 10 }, () => randomBytes(16).toString("hex"));
      const insert = this.db.prepare(
        "INSERT INTO auth_mfa_recovery(owner_id,code_hash) VALUES(?,?)"
      );
      for (const value of codes) insert.run(owner, digest(value));
      this.db.prepare("DELETE FROM auth_mfa_enrollments WHERE owner_id=?").run(owner);
      revoke();
      this.db.exec("COMMIT");
      return codes;
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }
  }
  beginLogin(owner: string): string | null {
    if (!this.key || !this.active(owner) || !this.enabled(owner)) return null;
    const token = randomBytes(32).toString("base64url");
    this.db
      .prepare(
        "INSERT INTO auth_mfa_logins(token_hash,owner_id,expires_ms) VALUES(?,?,?) ON CONFLICT(owner_id) DO UPDATE SET token_hash=excluded.token_hash,expires_ms=excluded.expires_ms"
      )
      .run(digest(token), owner, this.now() + 300000);
    return token;
  }
  challengeOwner(token: string): string | null {
    if (!/^[A-Za-z0-9_-]{43}$/u.test(token)) return null;
    const row = this.db
      .prepare("SELECT owner_id FROM auth_mfa_logins WHERE token_hash=? AND expires_ms>?")
      .get(digest(token), this.now());
    return row ? String(row.owner_id) : null;
  }
  cancelLogin(token: string): void {
    if (/^[A-Za-z0-9_-]{43}$/u.test(token))
      this.db.prepare("DELETE FROM auth_mfa_logins WHERE token_hash=?").run(digest(token));
  }
  finishLogin<T>(token: string, code: string, issue: (owner: string) => T): T | null {
    if (!this.key) return null;
    this.db.exec("BEGIN IMMEDIATE");
    try {
      const owner = this.challengeOwner(token);
      const row = owner
        ? this.db
            .prepare("SELECT encrypted_secret,last_step FROM auth_mfa_factors WHERE owner_id=?")
            .get(owner)
        : undefined;
      if (!owner || !row || !this.active(owner)) {
        this.db.exec("ROLLBACK");
        return null;
      }
      const step = this.matchingStep(
        owner,
        String(row.encrypted_secret),
        code,
        Number(row.last_step)
      );
      const recovery =
        /^[a-f0-9]{32}$/u.test(code) &&
        this.db
          .prepare("DELETE FROM auth_mfa_recovery WHERE owner_id=? AND code_hash=?")
          .run(owner, digest(code)).changes === 1;
      if (step === null && !recovery) {
        this.db.exec("ROLLBACK");
        return null;
      }
      if (step !== null)
        this.db
          .prepare("UPDATE auth_mfa_factors SET last_step=? WHERE owner_id=?")
          .run(step, owner);
      this.cancelLogin(token);
      const issued = issue(owner);
      this.db.exec("COMMIT");
      return issued;
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }
  }
}
