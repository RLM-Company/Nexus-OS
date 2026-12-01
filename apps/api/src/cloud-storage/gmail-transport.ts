import { createHash } from "node:crypto";
import {
  GMAIL_API_ORIGIN,
  GoogleServiceError,
  readBoundedServiceBody,
  type GoogleMailCalendarGrant
} from "./google-mail-calendar-contract.js";

/** Bounded mail draft prepared for review. No tokens, no provider identifiers. */
export type PreparedMailDraft = {
  to: string;
  subject: string;
  body: string;
  /** RFC 5322 Message-ID generated locally; used for rfc822msgid recovery. */
  rfc822MessageId: string;
  /** sha256 over the canonical MIME bytes. */
  digest: string;
  raw: string;
};

const EMAIL = /^[^\s@]{1,64}@[^\s@]{1,255}\.[^\s@]{2,63}$/;

function base64Url(input: string): string {
  return Buffer.from(input, "utf8").toString("base64url");
}

/** Build a minimal text/plain RFC 5322 message. Bounded inputs; the recipient
 * allowlist is enforced by the caller (service layer) before this runs. */
export function prepareMailDraft(input: {
  to: string;
  subject: string;
  body: string;
  operationId: string;
}): PreparedMailDraft {
  const to = input.to.trim();
  const subject = input.subject.replace(/[\r\n]+/g, " ").trim();
  const body = input.body.replace(/\r\n/g, "\n");
  if (!EMAIL.test(to) || to.length > 254) throw new GoogleServiceError("SERVICE_INVALID_RECIPIENT");
  if (!subject || subject.length > 200) throw new GoogleServiceError("SERVICE_INVALID_SUBJECT");
  if (!body.trim() || body.length > 20_000) throw new GoogleServiceError("SERVICE_INVALID_BODY");
  const rfc822MessageId = `<${input.operationId}@kosmora.operations>`;
  const mime = [
    `To: ${to}`,
    "From: me",
    `Subject: ${subject}`,
    `Date: ${new Date().toUTCString().replace("GMT", "+0000")}`,
    `Message-ID: ${rfc822MessageId}`,
    "MIME-Version: 1.0",
    'Content-Type: text/plain; charset="UTF-8"',
    "Content-Transfer-Encoding: 8bit",
    "",
    body
  ].join("\r\n");
  return {
    to,
    subject,
    body,
    rfc822MessageId,
    digest: createSha256(mime),
    raw: base64Url(mime)
  };
}

function createSha256(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}

type CallContext = { grant: GoogleMailCalendarGrant };

/**
 * Real Gmail API v1 client. redirect:"error", 20s timeout, bounded reads,
 * typed error codes without provider bodies. Send recovery uses the locally
 * generated Message-ID so a lost response is reconciled, never duplicated.
 */
export class GmailTransport {
  readonly #request: typeof fetch;
  constructor(request: typeof fetch = fetch) {
    this.#request = request;
  }

  private async call(
    grant: CallContext["grant"],
    path: string,
    init?: { method?: string; body?: string }
  ): Promise<Record<string, unknown>> {
    let response: Response;
    try {
      response = await this.#request(`${GMAIL_API_ORIGIN}${path}`, {
        method: init?.method ?? "GET",
        redirect: "error",
        signal: AbortSignal.timeout(20_000),
        headers: {
          Authorization: `Bearer ${grant.accessToken}`,
          ...(init?.body ? { "Content-Type": "application/json" } : {})
        },
        ...(init?.body ? { body: init.body } : {})
      });
    } catch {
      throw new GoogleServiceError("SERVICE_TRANSPORT_UNCERTAIN");
    }
    if (response.status === 401) {
      await response.body?.cancel();
      throw new GoogleServiceError("SERVICE_TOKEN_EXPIRED");
    }
    if (response.status === 403) {
      await response.body?.cancel();
      throw new GoogleServiceError("SERVICE_ACCESS_DENIED");
    }
    if (!response.ok) {
      await response.body?.cancel();
      throw new GoogleServiceError("SERVICE_REMOTE_REJECTED");
    }
    const data: unknown = JSON.parse((await readBoundedServiceBody(response)).toString("utf8"));
    if (!data || typeof data !== "object" || Array.isArray(data))
      throw new GoogleServiceError("SERVICE_REMOTE_INVALID");
    return data as Record<string, unknown>;
  }

  /** Minimal access verification: profile identity without reading mail. */
  async profile(grant: CallContext["grant"]): Promise<{ emailAddress: string; historyId: string }> {
    const data = await this.call(grant, "/gmail/v1/users/me/profile");
    const emailAddress = data.emailAddress,
      historyId = data.historyId;
    if (
      typeof emailAddress !== "string" ||
      !EMAIL.test(emailAddress) ||
      typeof historyId !== "string" ||
      !historyId
    )
      throw new GoogleServiceError("SERVICE_REMOTE_INVALID");
    return { emailAddress, historyId };
  }

  async listMessages(
    grant: CallContext["grant"],
    maxResults = 10
  ): Promise<Array<{ id: string; threadId: string }>> {
    const data = await this.call(grant, `/gmail/v1/users/me/messages?maxResults=${maxResults}`);
    const messages = data.messages;
    if (messages === undefined) return [];
    if (!Array.isArray(messages) || messages.length > maxResults)
      throw new GoogleServiceError("SERVICE_REMOTE_INVALID");
    return messages.map((item) => {
      const record = item as { id?: unknown; threadId?: unknown };
      if (typeof record.id !== "string" || typeof record.threadId !== "string")
        throw new GoogleServiceError("SERVICE_REMOTE_INVALID");
      return { id: record.id, threadId: record.threadId };
    });
  }

  async getMessage(
    grant: CallContext["grant"],
    id: string
  ): Promise<{ id: string; snippet: string | null; subject: string | null }> {
    if (!/^[A-Za-z0-9_-]{1,200}$/.test(id)) throw new GoogleServiceError("SERVICE_INVALID_ID");
    const data = await this.call(
      grant,
      `/gmail/v1/users/me/messages/${id}?format=metadata&metadataHeaders=Subject`
    );
    if (typeof data.id !== "string") throw new GoogleServiceError("SERVICE_REMOTE_INVALID");
    const payload = data.payload as
      { headers?: Array<{ name?: unknown; value?: unknown }> } | undefined;
    const subject = payload?.headers?.find((header) => header.name === "Subject")?.value ?? null;
    return {
      id: data.id,
      snippet: typeof data.snippet === "string" ? data.snippet.slice(0, 200) : null,
      subject: typeof subject === "string" ? subject.slice(0, 200) : null
    };
  }

  /** Create the real draft (minimal, reversible mailbox change). */
  async createDraft(grant: CallContext["grant"], prepared: PreparedMailDraft): Promise<string> {
    const data = await this.call(grant, "/gmail/v1/users/me/drafts", {
      method: "POST",
      body: JSON.stringify({ message: { raw: prepared.raw } })
    });
    const draft = data.draft as { id?: unknown } | undefined;
    if (typeof draft?.id !== "string" || !/^[A-Za-z0-9_-]{1,200}$/.test(draft.id))
      throw new GoogleServiceError("SERVICE_REMOTE_INVALID");
    return draft.id;
  }

  async draftExists(grant: CallContext["grant"], draftId: string): Promise<boolean> {
    try {
      await this.call(grant, `/gmail/v1/users/me/drafts/${draftId}`);
      return true;
    } catch (error) {
      if (error instanceof GoogleServiceError && error.code === "SERVICE_REMOTE_REJECTED")
        return false;
      throw error;
    }
  }

  async sendDraft(grant: CallContext["grant"], draftId: string): Promise<string> {
    const data = await this.call(grant, "/gmail/v1/users/me/drafts/send", {
      method: "POST",
      body: JSON.stringify({ id: draftId })
    });
    if (typeof data.id !== "string" || !/^[A-Za-z0-9_-]{1,200}$/.test(data.id))
      throw new GoogleServiceError("SERVICE_REMOTE_INVALID");
    return data.id;
  }

  /** Lost-response reconciliation by locally generated Message-ID. */
  async findSentByMessageId(
    grant: CallContext["grant"],
    rfc822MessageId: string
  ): Promise<string | null> {
    const data = await this.call(
      grant,
      `/gmail/v1/users/me/messages?q=${encodeURIComponent(`rfc822msgid:${rfc822MessageId}`)}&maxResults=5`
    );
    const messages = data.messages;
    if (!Array.isArray(messages)) return null;
    const first = messages[0] as { id?: unknown } | undefined;
    return typeof first?.id === "string" ? first.id : null;
  }
}
