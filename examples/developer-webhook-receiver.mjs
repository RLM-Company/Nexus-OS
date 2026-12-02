/* global Buffer */
import { createHash, createHmac, timingSafeEqual } from "node:crypto";
import { once } from "node:events";
import { createServer } from "node:http";

/** A loopback listener for the external-client example. Expose only its hook path via a test HTTPS relay. */
export async function listenForTaskWebhooks(port = 0) {
  let signingKey;
  const deliveries = new Map();
  const server = createServer({ requestTimeout: 5000 }, async (request, response) => {
    const reply = (status) => response.writeHead(status).end();
    if (request.method !== "POST" || request.url !== "/kosmora-webhook") return reply(404);
    const signature = request.headers["x-kosmora-signature"];
    const timestamp = request.headers["x-kosmora-timestamp"];
    if (
      !signingKey ||
      typeof timestamp !== "string" ||
      !/^\d{10}$/.test(timestamp) ||
      Math.abs(Date.now() / 1000 - Number(timestamp)) > 300 ||
      typeof signature !== "string" ||
      !/^[a-f0-9]{64}$/.test(signature)
    )
      return reply(401);
    const buffers = [];
    let length = 0;
    try {
      for await (const chunk of request) {
        length += chunk.length;
        if (length > 8192) {
          request.destroy();
          return;
        }
        buffers.push(chunk);
      }
    } catch {
      return;
    }
    const body = Buffer.concat(buffers);
    const expected = createHmac("sha256", signingKey)
      .update(timestamp + ".")
      .update(body)
      .digest();
    if (!timingSafeEqual(expected, Buffer.from(signature, "hex"))) return reply(401);
    let data;
    try {
      data = JSON.parse(body);
    } catch {
      return reply(400);
    }
    if (
      data?.event !== "task.completed" ||
      data.status !== "completed" ||
      typeof data.task_id !== "string" ||
      typeof data.delivery_id !== "string" ||
      !/^dld_[a-f0-9]{24}$/.test(data.delivery_id) ||
      data.delivery_id !== request.headers["x-kosmora-delivery-id"]
    )
      return reply(400);
    const prior = deliveries.get(data.delivery_id);
    if (prior && !prior.body.equals(body)) return reply(409);
    if (!prior) deliveries.set(data.delivery_id, { taskId: data.task_id, body });
    return reply(204);
  });
  const ready = once(server, "listening");
  server.listen(port, "127.0.0.1");
  await ready;
  return {
    port: server.address().port,
    configure: (secret) => {
      signingKey = createHash("sha256").update(secret, "utf8").digest();
    },
    received: (id, taskId) => deliveries.get(id)?.taskId === taskId,
    close: () =>
      new Promise((resolve, reject) => server.close((error) => (error ? reject(error) : resolve())))
  };
}
