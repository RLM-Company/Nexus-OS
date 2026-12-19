import { spawn } from "node:child_process";
import { normalizedEmail } from "./registration-store.js";
import type {
  SupportDeliveryAdapters,
  SupportDeliveryRequest,
  SupportDeliveryOutcome
} from "./support-delivery-outbox.js";

type Fetcher = typeof fetch;
type Spawn = typeof spawn;

const validHeader = (value: string) =>
  value.length > 0 && value.length <= 160 && !/[\r\n\0]/u.test(value);
const validMailbox = (value: string) => {
  const email = normalizedEmail(value);
  return email && /^[a-z0-9.!#$%&'*+/=?^_`{|}~-]+@[a-z0-9.-]+\.[a-z0-9-]+$/iu.test(email)
    ? email
    : null;
};

/** Local MTA submission. A non-zero exit/timeout is uncertain, never retried
 * automatically: sendmail may have accepted the message before the error. */
export function createLocalMtaSupportAdapter(
  executable: string,
  from: string,
  spawnProcess: Spawn = spawn
) {
  const sender = validMailbox(from);
  if (!executable.startsWith("/") || !sender) throw Error("SUPPORT_EMAIL_TRANSPORT_INVALID");
  return {
    send(input: SupportDeliveryRequest): Promise<SupportDeliveryOutcome> {
      const recipient = validMailbox(input.recipient);
      if (!recipient || !validHeader(input.subject))
        return Promise.resolve({
          status: "failed",
          code: "INVALID_EMAIL_RECIPIENT_OR_SUBJECT"
        });
      return new Promise<SupportDeliveryOutcome>((resolve) => {
        let settled = false;
        const finish = (result: SupportDeliveryOutcome) => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          resolve(result);
        };
        const child = spawnProcess(executable, ["-t", "-i"], {
          stdio: ["pipe", "ignore", "ignore"]
        });
        const timer = setTimeout(() => {
          child.kill("SIGKILL");
          finish({ status: "uncertain", code: "LOCAL_MTA_TIMEOUT" });
        }, 10_000);
        child.stdin.on("error", () => undefined);
        child.once("error", () => finish({ status: "uncertain", code: "LOCAL_MTA_SPAWN_UNKNOWN" }));
        child.once("close", (code) => {
          if (code === 0)
            finish({
              status: "sent",
              provider_message_id: "local-mta:" + input.idempotency_key
            });
          else finish({ status: "uncertain", code: "LOCAL_MTA_SUBMISSION_UNKNOWN" });
        });
        child.stdin.end(
          `From: ${sender}\r\nTo: ${recipient}\r\nSubject: Re: ${input.subject}\r\nMessage-ID: <${input.idempotency_key}@localhost>\r\nContent-Type: text/plain; charset=UTF-8\r\nAuto-Submitted: auto-generated\r\n\r\n${input.message}\r\n`
        );
      });
    }
  };
}

/** Telegram Bot API. Only explicit 429 responses are retryable; network and
 * server errors are ambiguous because Telegram may already have accepted it. */
export function createTelegramSupportAdapter(token: string, fetcher: Fetcher = fetch) {
  if (!/^\d{5,15}:[A-Za-z0-9_-]{25,}$/u.test(token)) throw Error("SUPPORT_TELEGRAM_TOKEN_INVALID");
  return {
    async send(input: SupportDeliveryRequest): Promise<SupportDeliveryOutcome> {
      if (input.channel !== "telegram" || !/^\d{1,20}$/u.test(input.recipient))
        return { status: "failed", code: "INVALID_TELEGRAM_RECIPIENT" };
      const text = `Ответ поддержки Kosmora: ${input.subject}\n\n${input.message}`;
      if (text.length > 4096) return { status: "failed", code: "TELEGRAM_MESSAGE_TOO_LONG" };
      let response: Response;
      try {
        response = await fetcher(`https://api.telegram.org/bot${token}/sendMessage`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            chat_id: input.recipient,
            text,
            disable_web_page_preview: true
          }),
          signal: AbortSignal.timeout(10_000)
        });
      } catch {
        return { status: "uncertain", code: "TELEGRAM_TRANSPORT_OUTCOME_UNKNOWN" };
      }
      if (response.status === 429) return { status: "retryable", code: "TELEGRAM_RATE_LIMITED" };
      if (response.status >= 500)
        return { status: "uncertain", code: "TELEGRAM_SERVER_OUTCOME_UNKNOWN" };
      if (!response.ok) return { status: "failed", code: "TELEGRAM_REJECTED" };
      let payload: unknown;
      try {
        payload = await response.json();
      } catch {
        return { status: "uncertain", code: "TELEGRAM_RESPONSE_UNREADABLE" };
      }
      if (
        payload &&
        typeof payload === "object" &&
        "ok" in payload &&
        payload.ok === true &&
        "result" in payload &&
        payload.result &&
        typeof payload.result === "object" &&
        "message_id" in payload.result &&
        (typeof payload.result.message_id === "number" ||
          typeof payload.result.message_id === "string")
      )
        return {
          status: "sent",
          provider_message_id: "telegram:" + String(payload.result.message_id)
        };
      return { status: "uncertain", code: "TELEGRAM_RESPONSE_UNCONFIRMED" };
    }
  };
}

export function configuredSupportDeliveryAdapters(
  env: NodeJS.ProcessEnv = process.env
): SupportDeliveryAdapters {
  const adapters: SupportDeliveryAdapters = {};
  if (env.KOSMORA_SUPPORT_EMAIL_DELIVERY_ENABLED === "true") {
    if (!env.KOSMORA_SENDMAIL_PATH || !env.KOSMORA_EMAIL_FROM)
      throw Error("SUPPORT_EMAIL_DELIVERY_MISCONFIGURED");
    adapters.email = createLocalMtaSupportAdapter(
      env.KOSMORA_SENDMAIL_PATH,
      env.KOSMORA_EMAIL_FROM
    );
  }
  if (env.KOSMORA_SUPPORT_TELEGRAM_DELIVERY_ENABLED === "true") {
    if (!env.KOSMORA_TELEGRAM_BOT_TOKEN) throw Error("SUPPORT_TELEGRAM_DELIVERY_MISCONFIGURED");
    adapters.telegram = createTelegramSupportAdapter(env.KOSMORA_TELEGRAM_BOT_TOKEN);
  }
  return adapters;
}
