import { createHash, createPublicKey, randomBytes, verify } from "node:crypto";

/** Sign in with Apple identity-token verification.
 *
 * Apple uses `response_mode=form_post` and returns a signed `id_token` directly
 * (no authorization-code exchange). The nonce in the token is SHA-256 of the
 * transaction nonce. Email arrives only on first authorization in the `user`
 * form field; later sign-ins reuse the stable `sub` subject. */
type AppleClaims = {
  iss?: string;
  aud?: string | string[];
  sub?: string;
  email?: string;
  email_verified?: boolean | string;
  exp?: number;
  iat?: number;
  nonce?: string;
  nonce_supported?: boolean;
};
type Jwk = JsonWebKey & { kid?: string; alg?: string; use?: string };

const AUTH_ENDPOINT = "https://appleid.apple.com/auth/authorize";
const KEYS_ENDPOINT = "https://appleid.apple.com/auth/keys";
const ISSUER = "https://appleid.apple.com";
const decode = (part: string): unknown =>
  JSON.parse(Buffer.from(part, "base64url").toString("utf8"));
const readJson = async (response: Response): Promise<unknown> => {
  if (!response.ok || !response.body) throw Error("APPLE_UNAVAILABLE");
  const reader = response.body.getReader();
  const parts: Uint8Array[] = [];
  let length = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    length += value.length;
    if (length > 100_000) {
      await reader.cancel();
      throw Error("APPLE_RESPONSE_TOO_LARGE");
    }
    parts.push(value);
  }
  return JSON.parse(Buffer.concat(parts).toString("utf8"));
};

export const newAppleTransaction = () => {
  const state = randomBytes(32).toString("base64url");
  const nonce = randomBytes(32).toString("base64url");
  return { state, nonce, at: Date.now() };
};
export type AppleTransaction = ReturnType<typeof newAppleTransaction>;

export type AppleProfile = { email: string | null; subject: string };

export class AppleIdentity {
  private keys: Jwk[] = [];
  private keysUntil = 0;

  constructor(
    private readonly clientId: string,
    private readonly redirectUri: string,
    private readonly request: typeof fetch = fetch,
    private readonly now: () => number = Date.now
  ) {
    if (!clientId || !redirectUri.startsWith("https://"))
      throw Error("Apple OAuth configuration is incomplete");
  }

  authorizationUrl(transaction: AppleTransaction): string {
    const url = new URL(AUTH_ENDPOINT);
    url.search = new URLSearchParams({
      client_id: this.clientId,
      redirect_uri: this.redirectUri,
      response_type: "code id_token",
      response_mode: "form_post",
      scope: "name email",
      state: transaction.state,
      nonce: transaction.nonce
    }).toString();
    return url.toString();
  }

  /** Verify the signed identity token and the transaction nonce. */
  async verifyIdToken(idToken: string, transaction: AppleTransaction): Promise<AppleProfile> {
    try {
      if (this.now() - transaction.at > 10 * 60 * 1000) throw Error("APPLE_AUTH_FAILED");
      const parts = idToken.split(".");
      if (parts.length !== 3 || parts.some((part) => !part || part.length > 12_000))
        throw Error("JWT_FORMAT");
      const header = decode(parts[0]!) as { alg?: string; kid?: string };
      const claims = decode(parts[1]!) as AppleClaims;
      if (header.alg !== "RS256" || !header.kid) throw Error("JWT_ALGORITHM");
      let key = this.keys.find((item) => item.kid === header.kid);
      if (!key || this.now() >= this.keysUntil) {
        const response = await this.request(KEYS_ENDPOINT, {
          signal: AbortSignal.timeout(5000)
        });
        const body = (await readJson(response)) as { keys?: Jwk[] };
        if (!Array.isArray(body.keys) || body.keys.length > 10) throw Error("JWKS_INVALID");
        this.keys = body.keys.filter((item) => item.kty === "RSA" && item.use === "sig");
        this.keysUntil = this.now() + 60 * 60 * 1000;
        key = this.keys.find((item) => item.kid === header.kid);
      }
      if (
        !key ||
        !verify(
          "RSA-SHA256",
          Buffer.from(`${parts[0]}.${parts[1]}`),
          createPublicKey({ key, format: "jwk" }),
          Buffer.from(parts[2]!, "base64url")
        )
      )
        throw Error("JWT_SIGNATURE");

      // Apple hashes the transaction nonce with SHA-256 before signing it.
      const expectedNonce = createHash("sha256").update(transaction.nonce).digest("base64url");
      const audience = Array.isArray(claims.aud) ? claims.aud : [claims.aud];
      const seconds = this.now() / 1000;
      const emailVerified = claims.email_verified === true || claims.email_verified === "true";
      if (
        claims.iss !== ISSUER ||
        !audience.includes(this.clientId) ||
        !Number.isFinite(claims.exp) ||
        claims.exp! <= seconds ||
        !Number.isFinite(claims.iat) ||
        claims.iat! > seconds + 60 ||
        claims.nonce !== expectedNonce ||
        typeof claims.sub !== "string" ||
        !claims.sub ||
        (claims.email !== undefined && (!emailVerified || typeof claims.email !== "string"))
      )
        throw Error("JWT_CLAIMS");
      return {
        subject: claims.sub,
        email: typeof claims.email === "string" ? claims.email.toLowerCase() : null
      };
    } catch {
      throw Error("APPLE_AUTH_FAILED");
    }
  }
}
