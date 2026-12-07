import { createHash, createHmac, timingSafeEqual } from "node:crypto";

/** Telegram Login Widget verification. The widget sends signed user fields;
 * the bot token secret key is derived as SHA256(bot_token). Verification is
 * HMAC-SHA256 over a lexicographically sorted `key=value` string. No bot API
 * call is made, no token is exposed to the browser, no email is implied. */
export type TelegramUser = {
  id: number;
  first_name: string;
  last_name?: string;
  username?: string;
  photo_url?: string;
  auth_date: number;
  hash: string;
};
const MAX_AGE_MS = 24 * 60 * 60 * 1000;
const safeEqual = (a: string, b: string): boolean => {
  const left = Buffer.from(a, "utf8");
  const right = Buffer.from(b, "utf8");
  return left.length === right.length && timingSafeEqual(left, right);
};

export class TelegramIdentity {
  private readonly secretKey: Buffer;
  constructor(private readonly botToken: string) {
    if (!botToken || botToken.length > 512 || !botToken.includes(":"))
      throw Error("Telegram bot token is not configured");
    this.secretKey = createHash("sha256").update(botToken).digest();
  }

  /** Verify one widget payload. Returns the stable numeric subject on success. */
  verify(input: Record<string, string>, now = Date.now()): string | null {
    const id = input.id;
    const hash = input.hash;
    const authDate = input.auth_date;
    if (
      !/^[0-9]{1,20}$/u.test(id ?? "") ||
      !/^[a-f0-9]{64}$/u.test(hash ?? "") ||
      !/^[0-9]{1,20}$/u.test(authDate ?? "")
    )
      return null;
    const timestamp = Number(authDate) * 1000;
    if (!Number.isFinite(timestamp) || now - timestamp > MAX_AGE_MS || timestamp > now + 60_000)
      return null;
    // Only the fields actually signed by the widget; `hash` itself is excluded.
    const dataCheck = Object.keys(input)
      .filter((key) => key !== "hash")
      .sort()
      .map((key) => `${key}=${input[key] ?? ""}`)
      .join("\n");
    const expected = createHmac("sha256", this.secretKey).update(dataCheck).digest("hex");
    if (!safeEqual(expected, hash!)) return null;
    return id!;
  }
}
