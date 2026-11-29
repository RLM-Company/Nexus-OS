import { isIP } from "node:net";
import type { DatabaseSync } from "node:sqlite";
import { DriveStorageError } from "./google-drive.js";
import { GoogleServiceGrantCipher } from "./google-service-grant-cipher.js";
import { GoogleServiceAuthorization } from "./google-mail-calendar-authorization.js";
import { GoogleServiceStore } from "./google-service-store.js";
import { GmailTransport } from "./gmail-transport.js";
import { CalendarTransport } from "./calendar-transport.js";
import { GoogleMailCalendarService } from "./google-mail-calendar-service.js";

/** Assemble the real Gmail/Calendar service runtime. Disabled unless
 * KOSMORA_GOOGLE_SERVICES_ENABLED === "1"; requires an https origin, dedicated
 * OAuth credentials and a 32-byte base64 encryption key. The designated test
 * recipient comes from KOSMORA_SERVICES_TEST_RECIPIENT; mail sends outside it
 * are refused by the service layer. */
export function configuredGoogleServices(
  db: DatabaseSync,
  origin: string,
  env: NodeJS.ProcessEnv = process.env,
  request: typeof fetch = fetch
): GoogleMailCalendarService | null {
  if (env.KOSMORA_GOOGLE_SERVICES_ENABLED !== "1") return null;
  let url: URL;
  try {
    url = new URL(origin);
  } catch {
    throw new DriveStorageError("SERVICE_OAUTH_CONFIGURATION_REQUIRED");
  }
  const key = env.KOSMORA_SERVICES_ENCRYPTION_KEY ?? "";
  const decoded = Buffer.from(key, "base64");
  const clientId = env.KOSMORA_GOOGLE_SERVICES_CLIENT_ID ?? env.KOSMORA_GOOGLE_CLIENT_ID ?? "";
  const clientSecret =
    env.KOSMORA_GOOGLE_SERVICES_CLIENT_SECRET ?? env.KOSMORA_GOOGLE_CLIENT_SECRET ?? "";
  if (
    url.protocol !== "https:" ||
    url.username ||
    url.password ||
    url.pathname !== "/" ||
    url.search ||
    url.hash ||
    isIP(url.hostname.replace(/^\[|\]$/g, "")) ||
    !clientId ||
    !clientSecret ||
    decoded.length !== 32 ||
    decoded.toString("base64") !== key
  )
    throw new DriveStorageError("SERVICE_OAUTH_CONFIGURATION_REQUIRED");
  const store = new GoogleServiceStore(db, new GoogleServiceGrantCipher(decoded));
  const authorization = new GoogleServiceAuthorization(
    {
      clientId,
      clientSecret,
      redirectUri: `${url.origin}/api/v1/integrations/google-services/callback`
    },
    request
  );
  return new GoogleMailCalendarService({
    store,
    authorization,
    cipher: new GoogleServiceGrantCipher(decoded),
    gmail: new GmailTransport(request),
    calendar: new CalendarTransport(request),
    testRecipient: env.KOSMORA_SERVICES_TEST_RECIPIENT ?? null,
    request
  });
}
