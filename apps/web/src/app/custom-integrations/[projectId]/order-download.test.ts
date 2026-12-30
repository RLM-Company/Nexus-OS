import { createHash } from "node:crypto";
import { it, expect } from "vitest";
import { verifiedOrder } from "./order-download";
const body = '{"order_id":"A1"}';
const sha256 = createHash("sha256").update(body).digest("hex");
const source = "https://shop.example.com/v1";
const file = { file_id: "f", feed_id: "feed", state: "ready", sha256, size_bytes: body.length };
const response = (text = body, headers: Record<string, string> = {}) =>
  new Response(text, {
    headers: {
      "content-type": "application/json",
      "x-kosmora-source": encodeURIComponent(source),
      "x-kosmora-feed-id": "feed",
      "x-kosmora-sha256": sha256,
      ...headers
    }
  });
it("returns the exact file only after independent verification", async () => {
  const blob = await verifiedOrder(response(), source, file);
  expect(blob.type).toBe("application/json");
  expect(await blob.text()).toBe(body);
});
it.each([
  { name: "truncated", content: body.slice(0, -1) },
  { name: "overrun", content: body + " " },
  { name: "corruption", content: body.replace("A1", "B1") },
  { name: "channel", headers: { "x-kosmora-feed-id": "another" } },
  { name: "foreign source", headers: { "x-kosmora-source": "another" } },
  { name: "type", headers: { "content-type": "text/html" } },
  { name: "receipt", headers: { "x-kosmora-sha256": "a".repeat(64) } },
  { name: "not complete", state: "receiving" },
  { name: "beyond file limit", size: 262145 }
])("refuses $name", async (test) => {
  await expect(
    verifiedOrder(response(test.content, test.headers), source, {
      ...file,
      state: test.state ?? file.state,
      size_bytes: test.size ?? file.size_bytes
    })
  ).rejects.toThrow("ORDER_DOWNLOAD");
});
