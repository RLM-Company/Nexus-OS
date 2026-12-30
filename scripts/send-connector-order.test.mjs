import { test } from "node:test";
import assert from "node:assert/strict";
import { randomBytes, createHmac } from "node:crypto";
import { sendOrder } from "./send-connector-order.mjs";
const args = {
  receiver:
    "https://kosmora.example/api/v1/integrations/order-events/eb89022b-6148-430a-892a-22bdbec94709",
  source: "https://shop.example.com/v1",
  secret: randomBytes(32).toString("base64url"),
  filename: "order.json",
  bytes: Buffer.from(
    JSON.stringify({
      order_id: "A42",
      currency: "RUB",
      items: Array.from({ length: 850 }, (_, i) => ({
        sku: "part_" + i,
        quantity: 3,
        unit_price_kopecks: 591
      }))
    })
  )
};
test("manual restart resumes at the acknowledged offset, authenticates bytes and never automatically retries", async () => {
  const received = [],
    calls = [];
  let id;
  const transport = async (url, input) => {
    assert.equal(url, args.receiver);
    assert.equal(input.redirect, "error");
    const body = JSON.parse(input.body);
    assert.ok(!input.body.includes(args.secret));
    assert.equal(
      input.headers["x-kosmora-signature"],
      createHmac("sha256", args.secret)
        .update(input.headers["x-kosmora-timestamp"] + "." + input.body)
        .digest("hex")
    );
    id ??= body.delivery_id;
    assert.equal(body.delivery_id, id);
    calls.push(body.offset);
    const duplicate = body.offset < Buffer.concat(received).length;
    if (!duplicate) received.push(Buffer.from(body.data, "base64"));
    const length = Buffer.concat(received).length;
    if (calls.length === 2) throw Error("reply lost");
    return Response.json({
      state: length === args.bytes.length ? "ready" : "receiving",
      received: length,
      sha256: body.sha256,
      size_bytes: body.size_bytes,
      delivery_id: id,
      duplicate
    });
  };
  await assert.rejects(sendOrder(args, transport), /reply lost/);
  assert.equal(calls.length, 2);
  const result = await sendOrder(args, transport);
  assert.equal(result.received, args.bytes.length);
  assert.deepEqual(calls.slice(0, 4), [0, 16384, 0, 32768]);
  assert.deepEqual(Buffer.concat(received), args.bytes);
});
test("rejects mismatched receipts and refuses redirects or HTTP errors after one request", async () => {
  for (const bad of [
    Response.json({ received: 16384 }),
    new Response("", { status: 307 }),
    new Response("", { status: 503 })
  ]) {
    let count = 0;
    await assert.rejects(
      sendOrder(args, async () => {
        count++;
        return bad;
      })
    );
    assert.equal(count, 1);
  }
});
test("invalid files, missing keys and non-HTTPS targets never send", async () => {
  let calls = 0;
  for (const patch of [
    { filename: "bad.exe" },
    { bytes: Buffer.alloc(262145) },
    { bytes: Buffer.from("null") },
    { receiver: "http://example.test" },
    { receiver: args.receiver + "?extra=1" },
    { secret: "" },
    { bytes: Buffer.from(args.bytes.toString().replace("part_0", "../private")) },
    { bytes: Buffer.from(args.bytes.toString().replace("591", "-10")) }
  ])
    await assert.rejects(
      sendOrder({ ...args, ...patch }, async () => {
        calls++;
      })
    );
  assert.equal(calls, 0);
});
test("refuses oversized receipts", async () => {
  await assert.rejects(
    sendOrder(args, async () => Response.json({ text: "x".repeat(3000) })),
    /ORDER_RECEIPT/
  );
});
