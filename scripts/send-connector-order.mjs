import { createHash, createHmac } from "node:crypto";
import { open } from "node:fs/promises";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

const chunkSize = 16_384;
const hash = (raw) => createHash("sha256").update(raw).digest("hex");
const validId = (value) =>
  typeof value === "string" && /^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,63}$/u.test(value);

async function readReceipt(response) {
  if (!response.body) throw Error("ORDER_RECEIPT");
  const chunks = [];
  let length = 0;
  for await (const chunk of response.body) {
    length += chunk.byteLength;
    if (length > 2048) throw Error("ORDER_RECEIPT");
    chunks.push(chunk);
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString("utf8"));
  } catch {
    throw Error("ORDER_RECEIPT");
  }
}

// Sender runs on the shop side. A manual restart sends the first part again.
// The receiver returns a verified byte offset for the same delivery and file.
export async function sendOrder(
  { receiver, source, secret, filename, bytes, onProgress },
  transport = fetch
) {
  if (
    typeof receiver !== "string" ||
    !/^https:\/\/[a-z0-9.-]+\/api\/v1\/integrations\/order-events\/[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/u.test(
      receiver
    ) ||
    typeof secret !== "string" ||
    !/^[a-zA-Z0-9_-]{43}$/u.test(secret) ||
    typeof source !== "string" ||
    !/^https:\/\/[a-z0-9.-]+(?:\/[\w.-]+)*$/iu.test(source) ||
    new URL(source).href.replace(/\/$/u, "") !== source
  )
    throw Error("ORDER_CONFIG");
  if (
    typeof filename !== "string" ||
    !filename.endsWith(".json") ||
    !Buffer.isBuffer(bytes) ||
    bytes.length < 1 ||
    bytes.length > 262144
  )
    throw Error("ORDER_FILE");
  try {
    const value = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
    if (
      !value ||
      !validId(value.order_id) ||
      value.currency !== "RUB" ||
      !Array.isArray(value.items) ||
      !value.items.length ||
      value.items.length > 3000 ||
      Object.keys(value).length !== 3 ||
      value.items.some(
        (item) =>
          !item ||
          !validId(item.sku) ||
          !Number.isSafeInteger(item.quantity) ||
          item.quantity < 1 ||
          item.quantity > 1_000_000 ||
          !Number.isSafeInteger(item.unit_price_kopecks) ||
          item.unit_price_kopecks < 0 ||
          item.unit_price_kopecks > 1_000_000_000 ||
          Object.keys(item).length !== 3
      ) ||
      !Number.isSafeInteger(
        value.items.reduce((sum, item) => sum + item.quantity * item.unit_price_kopecks, 0)
      ) ||
      JSON.stringify(value) !== bytes.toString("utf8").replace(/[ \n\t\r]/gu, "")
    )
      throw Error();
  } catch {
    throw Error("ORDER_FILE");
  }
  const feed = receiver.split("/").at(-1);
  const sha256 = hash(bytes);
  const delivery = "dld_" + hash(feed + "." + sha256).slice(0, 24);
  let offset = 0;
  while (offset < bytes.length) {
    const payload = JSON.stringify({
      event: "order.json.v1",
      feed_id: feed,
      delivery_id: delivery,
      source,
      content_type: "application/json",
      size_bytes: bytes.length,
      sha256,
      offset,
      data: bytes.subarray(offset, offset + chunkSize).toString("base64")
    });
    const timestamp = String(Math.floor(Date.now() / 1000));
    const signature = createHmac("sha256", secret)
      .update(timestamp + ".")
      .update(payload)
      .digest("hex");
    const response = await transport(receiver, {
      method: "POST",
      body: payload,
      redirect: "error",
      signal: AbortSignal.timeout(15000),
      headers: {
        "content-type": "application/json",
        "x-kosmora-timestamp": timestamp,
        "x-kosmora-signature": signature,
        "x-kosmora-delivery-id": delivery
      }
    });
    if (
      !response.ok ||
      response.redirected ||
      response.status !== 200 ||
      response.headers.get("content-type")?.split(";")[0] !== "application/json"
    ) {
      await response.body?.cancel();
      throw Error("ORDER_REJECTED_" + response.status);
    }
    const receipt = await readReceipt(response);
    if (
      receipt?.delivery_id !== delivery ||
      receipt.sha256 !== sha256 ||
      receipt.size_bytes !== bytes.length ||
      !Number.isSafeInteger(receipt.received) ||
      receipt.received < Math.min(offset + chunkSize, bytes.length) ||
      receipt.received > bytes.length ||
      (receipt.received !== bytes.length && receipt.received % chunkSize !== 0) ||
      receipt.state !== (receipt.received === bytes.length ? "ready" : "receiving") ||
      (receipt.duplicate !== true &&
        receipt.received !== Math.min(offset + chunkSize, bytes.length))
    )
      throw Error("ORDER_RECEIPT");
    offset = receipt.received;
    onProgress?.(offset, bytes.length);
  }
  return { delivery_id: delivery, sha256, received: offset };
}

async function main() {
  const filename = process.argv[2];
  if (!filename?.endsWith(".json") || process.argv.length !== 3) throw Error("ORDER_FILE");
  const file = await open(filename, "r");
  let bytes;
  try {
    const stat = await file.stat();
    if (!stat.isFile() || stat.size < 1 || stat.size > 262144) throw Error("ORDER_FILE");
    bytes = Buffer.alloc(stat.size);
    const { bytesRead } = await file.read(bytes, 0, stat.size, 0);
    if (bytesRead !== stat.size || (await file.stat()).size !== stat.size)
      throw Error("ORDER_FILE");
  } finally {
    await file.close();
  }
  const result = await sendOrder({
    filename,
    bytes,
    receiver: process.env.KOSMORA_ORDER_RECEIVER,
    source: process.env.KOSMORA_ORDER_SOURCE,
    secret: process.env.KOSMORA_ORDER_SECRET,
    onProgress: (done, total) => console.log(done + "/" + total)
  });
  console.log(JSON.stringify(result));
}
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((error) => {
    const code =
      error instanceof Error && /^ORDER_(CONFIG|FILE|RECEIPT|REJECTED_\d{3})$/u.test(error.message)
        ? error.message
        : "ORDER_RESULT_UNKNOWN";
    console.error(code);
    process.exitCode = 1;
  });
}
