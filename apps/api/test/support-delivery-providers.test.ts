import { expect, it } from "vitest";
import {
  configuredSupportDeliveryAdapters,
  createTelegramSupportAdapter
} from "../src/support-delivery-providers.js";
import type { SupportDeliveryRequest } from "../src/support-delivery-outbox.js";

const request: SupportDeliveryRequest = {
  channel: "telegram",
  recipient: "123456789",
  subject: "A support answer",
  message: "A safe plain-text response",
  idempotency_key: "00000000-0000-4000-8000-000000000001",
  attempt: 1
};
const token = "12345:" + "x".repeat(35);

it("sends Telegram messages as plain text and records the provider receipt", async () => {
  let capturedUrl = "";
  let capturedInit: RequestInit | undefined;
  const fetcher: typeof fetch = (input, init) => {
    capturedUrl = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    capturedInit = init;
    return Promise.resolve(
      new Response(JSON.stringify({ ok: true, result: { message_id: 42 } }), { status: 200 })
    );
  };
  const adapter = createTelegramSupportAdapter(token, fetcher);
  await expect(adapter.send(request)).resolves.toEqual({
    status: "sent",
    provider_message_id: "telegram:42"
  });
  expect(capturedUrl).toBe(`https://api.telegram.org/bot${token}/sendMessage`);
  expect(JSON.parse(capturedInit?.body as string)).toMatchObject({
    chat_id: request.recipient,
    text: `Ответ поддержки Kosmora: ${request.subject}\n\n${request.message}`
  });
  expect(capturedInit?.headers).toMatchObject({ "content-type": "application/json" });
});

it("retries only an explicit Telegram rate-limit response", async () => {
  const rateLimitedFetch: typeof fetch = () =>
    Promise.resolve(new Response(JSON.stringify({ ok: false }), { status: 429 }));
  const rateLimited = createTelegramSupportAdapter(token, rateLimitedFetch);
  await expect(rateLimited.send(request)).resolves.toEqual({
    status: "retryable",
    code: "TELEGRAM_RATE_LIMITED"
  });
  const serverErrorFetch: typeof fetch = () =>
    Promise.resolve(new Response("upstream error", { status: 502 }));
  const serverError = createTelegramSupportAdapter(token, serverErrorFetch);
  await expect(serverError.send(request)).resolves.toEqual({
    status: "uncertain",
    code: "TELEGRAM_SERVER_OUTCOME_UNKNOWN"
  });
  const networkErrorFetch: typeof fetch = () => Promise.reject(Error("connection reset"));
  const networkError = createTelegramSupportAdapter(token, networkErrorFetch);
  await expect(networkError.send(request)).resolves.toMatchObject({ status: "uncertain" });
});

it("keeps provider transports disabled unless an operator explicitly enables them", () => {
  expect(configuredSupportDeliveryAdapters({})).toEqual({});
  expect(() =>
    configuredSupportDeliveryAdapters({ KOSMORA_SUPPORT_EMAIL_DELIVERY_ENABLED: "true" })
  ).toThrow("SUPPORT_EMAIL_DELIVERY_MISCONFIGURED");
  expect(() =>
    configuredSupportDeliveryAdapters({ KOSMORA_SUPPORT_TELEGRAM_DELIVERY_ENABLED: "true" })
  ).toThrow("SUPPORT_TELEGRAM_DELIVERY_MISCONFIGURED");
  expect(() => createTelegramSupportAdapter("not-a-token")).toThrow(
    "SUPPORT_TELEGRAM_TOKEN_INVALID"
  );
});
