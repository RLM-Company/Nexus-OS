import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";
import { DriveStorageError } from "./google-drive.js";
import {
  validGoogleServiceGrant,
  type GoogleMailCalendarGrant
} from "./google-mail-calendar-contract.js";

/** At-rest protection, NOT end-to-end encryption. Same contract as
 * DriveGrantCipher: the master key belongs outside the application database
 * and its exports/backups, supplied by deployment secrets.
 */
export class GoogleServiceGrantCipher {
  readonly #key: Buffer;
  constructor(key: Uint8Array) {
    if (key.byteLength !== 32) throw new DriveStorageError("DRIVE_KEY_CONFIGURATION_REQUIRED");
    this.#key = Buffer.from(key);
  }
  private aad(ownerId: string, service: string) {
    if (!ownerId || ownerId.length > 128) throw new DriveStorageError("DRIVE_AUTH_REQUIRED");
    return Buffer.from(`kosmora-service-grant-v1\0${service}\0${ownerId}`);
  }
  seal(ownerId: string, grant: GoogleMailCalendarGrant): string {
    if (!validGoogleServiceGrant(grant)) throw new DriveStorageError("DRIVE_AUTH_INVALID_GRANT");
    const nonce = randomBytes(12);
    const cipher = createCipheriv("aes-256-gcm", this.#key, nonce);
    cipher.setAAD(this.aad(ownerId, grant.service));
    // Serialize only approved fields even when a caller supplies an extended object.
    const plain = JSON.stringify({
      accessToken: grant.accessToken,
      refreshToken: grant.refreshToken,
      expiresAt: grant.expiresAt,
      scope: grant.scope,
      service: grant.service
    });
    const encrypted = Buffer.concat([cipher.update(plain, "utf8"), cipher.final()]);
    return [
      "v1",
      nonce.toString("base64url"),
      encrypted.toString("base64url"),
      cipher.getAuthTag().toString("base64url")
    ].join(".");
  }
  open(ownerId: string, service: string, envelope: string): GoogleMailCalendarGrant {
    try {
      if (envelope.length > 24_000) throw Error();
      const [version, n, data, tag, extra] = envelope.split(".");
      if (
        version !== "v1" ||
        !n ||
        !data ||
        !tag ||
        extra !== undefined ||
        ![n, data, tag].every((s) => /^[A-Za-z0-9_-]+$/.test(s))
      )
        throw Error();
      const nonce = Buffer.from(n, "base64url"),
        ciphertext = Buffer.from(data, "base64url"),
        authTag = Buffer.from(tag, "base64url");
      if (
        nonce.length !== 12 ||
        authTag.length !== 16 ||
        nonce.toString("base64url") !== n ||
        ciphertext.toString("base64url") !== data ||
        authTag.toString("base64url") !== tag
      )
        throw Error();
      const decipher = createDecipheriv("aes-256-gcm", this.#key, nonce);
      decipher.setAAD(this.aad(ownerId, service));
      decipher.setAuthTag(authTag);
      const value: unknown = JSON.parse(
        Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString("utf8")
      );
      if (!validGoogleServiceGrant(value) || value.service !== service) throw Error();
      return value;
    } catch {
      throw new DriveStorageError("DRIVE_GRANT_UNREADABLE");
    }
  }
}
