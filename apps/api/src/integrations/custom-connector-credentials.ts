import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";
import { connectorCredentialHeaders } from "./custom-connector-https.js";

type Credential = Parameters<typeof connectorCredentialHeaders>[0];
type SecretCredential = Exclude<Credential, { kind: "none" }>;
export type CustomCredentialScope = {
  ownerId: string;
  projectId: string;
  connectorId: string;
  revision: number;
  draftSha256: string;
  baseUrl: string;
  purpose?: string;
};

const aad = (scope: CustomCredentialScope) => {
  if (
    !scope.ownerId ||
    !scope.projectId ||
    !scope.connectorId ||
    !Number.isSafeInteger(scope.revision) ||
    scope.revision < 1 ||
    !/^[a-f0-9]{64}$/u.test(scope.draftSha256) ||
    !scope.baseUrl.startsWith("https://")
  )
    throw Error("CUSTOM_CREDENTIAL_SCOPE_INVALID");
  return Buffer.from(
    JSON.stringify([
      "kosmora-custom-credential-v1",
      scope.ownerId,
      scope.projectId,
      scope.connectorId,
      scope.revision,
      scope.draftSha256,
      scope.baseUrl,
      ...(scope.purpose ? [scope.purpose] : [])
    ])
  );
};

function checked(value: unknown): SecretCredential {
  if (!value || typeof value !== "object" || Array.isArray(value))
    throw Error("CUSTOM_CREDENTIAL_INVALID");
  const candidate = value as Record<string, unknown>;
  if (typeof candidate.value !== "string") throw Error("CUSTOM_CREDENTIAL_INVALID");
  let result: SecretCredential;
  if (candidate.kind === "bearer" && Object.keys(candidate).length === 2)
    result = { kind: "bearer", value: candidate.value };
  else if (
    candidate.kind === "api_key" &&
    typeof candidate.name === "string" &&
    Object.keys(candidate).length === 3
  )
    result = { kind: "api_key", name: candidate.name, value: candidate.value };
  else throw Error("CUSTOM_CREDENTIAL_INVALID");
  connectorCredentialHeaders(result);
  return result;
}

/** Internal encryption primitive. Credentials must never enter draft documents,
 * agent context, policy intent, export, or ordinary logs. No credential storage
 * route or OAuth exchange is enabled by this helper.
 */
export class CustomCredentialCipher {
  private readonly key: Buffer;
  constructor(key: Uint8Array) {
    if (key.byteLength !== 32) throw Error("CUSTOM_CREDENTIAL_KEY_REQUIRED");
    this.key = Buffer.from(key);
  }

  seal(scope: CustomCredentialScope, value: unknown) {
    const credential = checked(value);
    const nonce = randomBytes(12);
    const cipher = createCipheriv("aes-256-gcm", this.key, nonce);
    cipher.setAAD(aad(scope));
    const data = Buffer.concat([cipher.update(JSON.stringify(credential), "utf8"), cipher.final()]);
    return [
      "v1",
      nonce.toString("base64url"),
      data.toString("base64url"),
      cipher.getAuthTag().toString("base64url")
    ].join(".");
  }

  open(scope: CustomCredentialScope, envelope: string): SecretCredential {
    try {
      if (typeof envelope !== "string" || envelope.length > 32_768) throw Error();
      const [version, ...parts] = envelope.split(".");
      if (
        version !== "v1" ||
        parts.length !== 3 ||
        parts.some((value) => !/^[A-Za-z0-9_-]+$/u.test(value))
      )
        throw Error();
      const buffers = parts.map((value) => Buffer.from(value, "base64url"));
      if (buffers.some((value, i) => value.toString("base64url") !== parts[i])) throw Error();
      const [nonce, data, tag] = buffers;
      if (!nonce || nonce.length !== 12 || !tag || tag.length !== 16 || !data?.length)
        throw Error();
      const cipher = createDecipheriv("aes-256-gcm", this.key, nonce);
      cipher.setAAD(aad(scope));
      cipher.setAuthTag(tag);
      return checked(
        JSON.parse(Buffer.concat([cipher.update(data), cipher.final()]).toString("utf8")) as unknown
      );
    } catch {
      throw Error("CUSTOM_CREDENTIAL_UNREADABLE");
    }
  }
}
