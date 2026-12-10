import { createServer } from "node:http";
import { createHash, timingSafeEqual } from "node:crypto";
import { readFileSync } from "node:fs";
import { runReader, removeOrphanReaders } from "./runner.mjs";

const image = process.env.DOCUMENT_READER_IMAGE;
const token = readFileSync("/run/secrets/document_reader_token", "utf8").trim();
if (!/^sha256:[a-f0-9]{64}$/.test(image ?? "") || !/^[A-Za-z0-9_-]{32,256}$/.test(token))
  throw Error("READER_CONFIGURATION_REQUIRED");
await removeOrphanReaders();
const auth = Buffer.from("Bearer " + token);
let active = 0;
let blocked = false;
let closing = false;
const server = createServer((req, res) => {
  const send = (status, data) => {
    res.writeHead(status, { "content-type": "application/json", "cache-control": "no-store" });
    res.end(JSON.stringify(data));
  };
  const presented = Buffer.from(req.headers.authorization ?? "");
  if (presented.length !== auth.length || !timingSafeEqual(auth, presented)) {
    req.resume();
    return send(401, { error: "UNAUTHORIZED" });
  }
  const match = /^\/v1\/read\/(info|page|docx)\/(0|[1-9][0-9]{0,3})$/.exec(req.url ?? "");
  const sha = req.headers["x-original-sha256"];
  if (req.method !== "POST" || !match || typeof sha !== "string" || !/^[a-f0-9]{64}$/.test(sha)) {
    req.resume();
    return send(400, { cleanup_verified: true, ok: false });
  }
  if (closing || blocked || active >= 2) {
    req.resume();
    return send(503, { cleanup_verified: true, ok: false });
  }
  active++;
  void (async () => {
    try {
      const chunks = [];
      let bytes = 0;
      for await (const chunk of req) {
        bytes += chunk.length;
        if (bytes > 20000000) throw Error("INPUT_LIMIT");
        chunks.push(chunk);
      }
      const input = Buffer.concat(chunks);
      if (createHash("sha256").update(input).digest("hex") !== sha)
        return send(400, { cleanup_verified: true, ok: false });
      let result;
      try {
        result = await runReader(image, match[1], Number(match[2]), sha, input);
      } catch {
        result = { cleanup_verified: false, ok: false };
      }
      if (!result.cleanup_verified) blocked = true;
      return send(200, result);
    } catch {
      return send(400, { cleanup_verified: true, ok: false });
    } finally {
      active--;
    }
  })();
});
server.requestTimeout = 30000;
server.headersTimeout = 5000;
server.maxConnections = 8;
server.listen(3220, "0.0.0.0");
for (const signal of ["SIGTERM", "SIGINT"]) {
  process.on(signal, () => {
    if (closing) return;
    closing = true;
    server.close(() => {
      process.exitCode = blocked ? 1 : 0;
    });
    server.closeIdleConnections();
  });
}

