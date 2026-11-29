import { expect, it } from "vitest";
import { serviceSourceForModel } from "../src/integrations/model-source.js";
const encoded = (text: string) => Buffer.from(text).toString("base64url");
const text = (value: string, mime = "text/plain") => ({
  mimeType: mime,
  body: { data: encoded(value) }
});
const message = (payload: unknown) => ({
  service: "gmail",
  operation: "read",
  observed_at: "2026-11-29T00:00:00.000Z",
  data: { id: "mail-17", payload }
});
it("decodes Gmail MIME text, preserves source identity and lists attachments without downloading", () => {
  const input = message({
    mimeType: "multipart/mixed",
    headers: [{ name: "Subject", value: "План 00123" }],
    parts: [
      {
        mimeType: "multipart/alternative",
        parts: [text("Бюджет 17 350,25 ₽"), text("<b>Бюджет 17 350,25 ₽</b>", "text/html")]
      },
      {
        mimeType: "application/pdf",
        filename: "договор.pdf",
        body: { attachmentId: "not-downloaded" }
      }
    ]
  });
  expect(serviceSourceForModel("gmail", "read", input)).toMatchObject({
    source_id: "mail-17",
    headers: [{ name: "subject", value: "План 00123" }],
    content_status: "available",
    body_parts: [{ mime_type: "text/plain", text: "Бюджет 17 350,25 ₽" }],
    attachments: [{ name: "договор.pdf", mime_type: "application/pdf" }],
    attachments_downloaded: false
  });
  expect(JSON.stringify(input)).toContain(encoded("Бюджет 17 350,25 ₽"));
});
it("keeps HTML as labelled untrusted source text rather than executing or pretending it is plain text", () => {
  const markup = "<p>Заметка</p><script>doNotExecute()</script>";
  expect(serviceSourceForModel("gmail", "read", message(text(markup, "text/html")))).toMatchObject({
    content_status: "available",
    body_parts: [{ mime_type: "text/html", text: markup }]
  });
});
it("preserves supplementary HTML sections and separate alternative groups", () => {
  const input = message({
    mimeType: "multipart/mixed",
    parts: [
      {
        mimeType: "multipart/alternative",
        parts: [text("Primary text"), text("<p>Primary text</p>", "text/html")]
      },
      text("<p>Additional terms</p>", "text/html"),
      { mimeType: "multipart/alternative", parts: [text("<p>HTML only note</p>", "text/html")] }
    ]
  });
  expect(serviceSourceForModel("gmail", "read", input)).toMatchObject({
    content_status: "available",
    body_parts: [
      { text: "Primary text" },
      { text: "<p>Additional terms</p>" },
      { text: "<p>HTML only note</p>" }
    ]
  });
});
it.each(["not base64!", encoded("x").slice(0, -1)])(
  "rejects malformed or non-canonical Gmail encoding %s",
  (data) => {
    expect(
      serviceSourceForModel("gmail", "read", message({ mimeType: "text/plain", body: { data } }))
    ).toMatchObject({ content_status: "unsupported" });
  }
);
it("honours the declared charset and rejects unsupported encodings", () => {
  const part = {
    mimeType: "text/plain",
    headers: [{ name: "Content-Type", value: 'text/plain; charset="windows-1251"' }],
    body: { data: Buffer.from([0xcf, 0xf0, 0xe8, 0xe2, 0xe5, 0xf2]).toString("base64url") }
  };
  expect(serviceSourceForModel("gmail", "read", message(part))).toMatchObject({
    body_parts: [{ text: "Привет" }]
  });
  part.headers[0]!.value = "text/plain; charset=unsupported-charset";
  expect(serviceSourceForModel("gmail", "read", message(part))).toMatchObject({
    content_status: "unsupported"
  });
});
it("never silently truncates an oversized message and marks missing external bodies", () => {
  const result = serviceSourceForModel("gmail", "read", message(text("x".repeat(32769))));
  expect(result).toMatchObject({ content_status: "too_large" });
  expect(result).not.toHaveProperty("body_parts");
  expect(
    serviceSourceForModel(
      "gmail",
      "read",
      message({ mimeType: "text/plain", body: { attachmentId: "external", size: 10 } })
    )
  ).toMatchObject({ content_status: "partial", body_parts: [] });
});
it("does not rewrite other native services or Gmail search receipts", () => {
  const value = { data: { messages: [{ id: "source" }] } };
  expect(serviceSourceForModel("gmail", "search", value)).toBe(value);
  expect(serviceSourceForModel("outlook-mail", "read", value)).toBe(value);
});
