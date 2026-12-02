import { createHmac } from "node:crypto";
import type { DeveloperApiStore, DeveloperWebhookClaim } from "@cosmora/db";
import { requestPinnedPublicHttps } from "../mcp-transport.js";
import { validatePublicHost } from "../research/page-reader.js";

export type DeveloperWebhookTransport = (
  url: URL,
  input: RequestInit,
  assertActive: () => void
) => Promise<Response>;

export function developerWebhookUrl(value: string) {
  const url = new URL(value);
  if (url.protocol !== "https:" || url.port || url.username || url.password || url.hash)
    throw Error("WEBHOOK_NETWORK_DENIED");
  validatePublicHost(url.hostname);
  return url;
}

export class DeveloperWebhookRuntime {
  private timer?: ReturnType<typeof setInterval> | undefined;
  private running?: Promise<void> | undefined;
  private readonly shutdown = new AbortController();
  constructor(
    private readonly store: DeveloperApiStore,
    private readonly transport: DeveloperWebhookTransport = requestPinnedPublicHttps,
    private readonly now = () => new Date()
  ) {}

  start() {
    this.timer = setInterval(() => {
      void this.tick().catch(() => undefined);
    }, 250);
    this.timer.unref();
  }

  async stop() {
    clearInterval(this.timer);
    this.shutdown.abort();
    await this.running?.catch(() => undefined);
  }

  tick(): Promise<void> {
    if (this.running) return this.running;
    if (this.shutdown.signal.aborted) return Promise.resolve();
    this.running = this.deliverNext().finally(() => {
      this.running = undefined;
    });
    return this.running;
  }

  private async deliverNext() {
    const claim = this.store.claimWebhook(this.now());
    if (!claim) return;
    const result = await this.deliver(claim);
    this.store.finishWebhook(claim, result, this.now());
  }

  private async deliver(claim: DeveloperWebhookClaim) {
    const grantLost = { status: null, error: "GRANT_UNAVAILABLE", retry: false };
    const target = this.store.webhookTarget(claim, this.now());
    if (!target) return grantLost;
    let url: URL;
    try {
      url = developerWebhookUrl(target.url);
    } catch {
      return { status: null, error: "NETWORK_DENIED", retry: false };
    }
    const timestamp = Math.floor(this.now().getTime() / 1000).toString();
    const signature = createHmac("sha256", target.key)
      .update(timestamp + ".")
      .update(claim.payload_json)
      .digest("hex");
    try {
      const response = await this.transport(
        url,
        {
          method: "POST",
          redirect: "error",
          signal: AbortSignal.any([this.shutdown.signal, AbortSignal.timeout(10_000)]),
          headers: {
            "content-type": "application/json",
            "x-kosmora-timestamp": timestamp,
            "x-kosmora-signature": signature,
            "x-kosmora-delivery-id": claim.delivery_id,
            "x-kosmora-delivery-attempt": String(claim.attempt)
          },
          body: claim.payload_json
        },
        () => {
          if (!this.store.webhookTarget(claim, this.now())) throw Error("GRANT_UNAVAILABLE");
        }
      );
      // The endpoint's response body is unrelated to task evidence and is never retained.
      void response.body?.cancel().catch(() => undefined);
      if (response.ok && !response.redirected)
        return { status: response.status, error: null, retry: false };
      return {
        status: response.status,
        error: "HTTP_REFUSED",
        retry:
          !response.redirected &&
          (response.status === 408 || response.status === 429 || response.status >= 500)
      };
    } catch (error) {
      if (error instanceof Error && error.message === "GRANT_UNAVAILABLE") return grantLost;
      if (
        error instanceof Error &&
        (error.message === "WEBHOOK_NETWORK_DENIED" || error.message === "NETWORK_DENIED")
      )
        return { status: null, error: "NETWORK_DENIED", retry: false };
      return { status: null, error: "TRANSPORT_UNAVAILABLE", retry: true };
    }
  }
}
