import { createHash, createPublicKey, randomBytes, verify } from "node:crypto";

/** Microsoft Entra ID (personal and work/school accounts) via OAuth2/OIDC.
 * Same strict model as GoogleIdentity: PKCE, nonce, short-lived transaction,
 * bounded response, signature verification against Microsoft JWKS. */
type MicrosoftClaims = {
  iss?: string;
  aud?: string | string[];
  sub?: string;
  email?: string;
  preferred_username?: string;
  email_verified?: boolean;
  exp?: number;
  iat?: number;
  nonce?: string;
};
type Jwk = JsonWebKey & { kid?: string; alg?: string; use?: string };
const AUTH_ENDPOINT = "https://login.microsoftonline.com/common/oauth2/v2.0/authorize";
const TOKEN_ENDPOINT = "https://login.microsoftonline.com/common/oauth2/v2.0/token";
const KEYS_ENDPOINT = "https://login.microsoftonline.com/common/discovery/v2.0/keys";
const decode = (part: string): unknown =>
  JSON.parse(Buffer.from(part, "base64url").toString("utf8"));
const readJson = async (response: Response): Promise<unknown> => {
  if (!response.ok || !response.body) throw Error("MICROSOFT_UNAVAILABLE");
  const reader = response.body.getReader();
  const parts: Uint8Array[] = [];
  let length = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    length += value.length;
    if (length > 100_000) {
      await reader.cancel();
      throw Error("MICROSOFT_RESPONSE_TOO_LARGE");
    }
    parts.push(value);
  }
  return JSON.parse(Buffer.concat(parts).toString("utf8"));
};

export const newMicrosoftTransaction = () => {
  const state = randomBytes(32).toString("base64url");
  const nonce = randomBytes(32).toString("base64url");
  const verifier = randomBytes(32).toString("base64url");
  return { state, nonce, verifier, at: Date.now() };
};
export type MicrosoftTransaction = ReturnType<typeof newMicrosoftTransaction>;

export class MicrosoftIdentity {
  private keys: Jwk[] = [];
  private keysUntil = 0;
  constructor(
    private readonly clientId: string,
    private readonly clientSecret: string,
    private readonly redirectUri: string,
    private readonly request: typeof fetch = fetch,
    private readonly now: () => number = Date.now
  ) {
    if (!clientId || !clientSecret || !redirectUri.startsWith("https://"))
      throw Error("Microsoft OAuth configuration is incomplete");
  }

  authorizationUrl(transaction: MicrosoftTransaction): string {
    const url = new URL(AUTH_ENDPOINT);
    url.search = new URLSearchParams({
      client_id: this.clientId,
      redirect_uri: this.redirectUri,
      response_type: "code",
      scope: "openid email profile",
      state: transaction.state,
      nonce: transaction.nonce,
      code_challenge: createHash("sha256").update(transaction.verifier).digest("base64url"),
      code_challenge_method: "S256"
    }).toString();
    return url.toString();
  }

  async exchange(
    code: string,
    transaction: MicrosoftTransaction
  ): Promise<{ email: string; subject: string }> {
    if (!code || code.length > 2048 || this.now() - transaction.at > 10 * 60 * 1000)
      throw Error("MICROSOFT_AUTH_FAILED");
    const response = await this.request(TOKEN_ENDPOINT, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        code,
        client_id: this.clientId,
        client_secret: this.clientSecret,
        redirect_uri: this.redirectUri,
        grant_type: "authorization_code",
        code_verifier: transaction.verifier
      }),
      signal: AbortSignal.timeout(5000)
    });
    const token = (await readJson(response)) as { id_token?: unknown };
    if (typeof token.id_token !== "string" || token.id_token.length > 16_000)
      throw Error("MICROSOFT_AUTH_FAILED");
    return this.verifyIdToken(token.id_token, transaction.nonce);
  }

  private async jwks(): Promise<Jwk[]> {
    if (this.keys.length && this.now() < this.keysUntil) return this.keys;
    const response = await this.request(KEYS_ENDPOINT, { signal: AbortSignal.timeout(5000) });
    const data = (await readJson(response)) as { keys?: unknown };
    if (!Array.isArray(data.keys)) throw Error("MICROSOFT_KEYS_INVALID");
    this.keys = data.keys.filter((key): key is Jwk => typeof key === "object" && key !== null);
    this.keysUntil = this.now() + 60 * 60 * 1000;
    return this.keys;
  }

  async verifyIdToken(idToken: string, nonce: string): Promise<{ email: string; subject: string }> {
    try {
      const parts = idToken.split(".");
      if (parts.length !== 3) throw Error("MICROSOFT_TOKEN_INVALID");
      const header = decode(parts[0]!) as { kid?: string; alg?: string };
      const claims = decode(parts[1]!) as MicrosoftClaims;
      if (
        !claims.iss ||
        !claims.sub ||
        !claims.aud ||
        (Array.isArray(claims.aud)
          ? !claims.aud.includes(this.clientId)
          : claims.aud !== this.clientId) ||
        claims.nonce !== nonce ||
        typeof claims.exp !== "number" ||
        claims.exp * 1000 <= this.now() ||
        claims.email_verified !== true
      )
        throw Error("MICROSOFT_TOKEN_INVALID");
      // Common endpoint accepts personal + work accounts; restrict known issuers.
      const issuer = claims.iss.replace(/\{tenantid\}/u, "common");
      if (!issuer.includes("login.microsoftonline.com") && !issuer.includes("sts.windows.net"))
        throw Error("MICROSOFT_ISSUER_INVALID");
      const key = (await this.jwks()).find((entry) => entry.kid === header.kid);
      if (!key?.n || !key.e || key.use === "enc") throw Error("MICROSOFT_KEY_MISSING");
      const publicKey = createPublicKey({
        key: { kty: "RSA", n: key.n, e: key.e },
        format: "jwk"
      });
      if (
        !verify(
          header.alg === "RS256" ? "sha256" : "sha512",
          Buffer.from(`${parts[0]}.${parts[1]}`),
          publicKey,
          Buffer.from(parts[2]!, "base64url")
        )
      )
        throw Error("MICROSOFT_SIGNATURE_INVALID");
      const email = claims.email ?? claims.preferred_username;
      if (!email || typeof email !== "string") throw Error("MICROSOFT_EMAIL_MISSING");
      return { email, subject: claims.sub };
    } catch (cause) {
      throw cause instanceof Error && cause.message.startsWith("MICROSOFT_")
        ? cause
        : Error("MICROSOFT_TOKEN_INVALID");
    }
  }
}
