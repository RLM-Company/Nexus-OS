// Mount next to the compiled connector transports in an isolated test container.
// Pass --offline for a missing-socket run. There is no write, retry or credential.
import assert from "node:assert/strict";
import { executeIsolatedHttpsRequest } from "./custom-connector-https.js";
import { hasConnectorSocket } from "./custom-connector-isolation.js";

const offline = process.argv.includes("--offline");
assert.equal(hasConnectorSocket(), !offline);
const base = "https://registry.npmjs.org";
const input = {
  approvedBaseUrl: base,
  plan: { method: "GET", url: base + "/typescript/latest", confirmation_required: true },
  credential: { kind: "none" },
  assertActive() {},
  signal: new AbortController().signal
};
if (offline) {
  await assert.rejects(executeIsolatedHttpsRequest(input), /CUSTOM_EGRESS_UNAVAILABLE/);
  console.log("PASS missing relay rejected");
} else {
  const result = await executeIsolatedHttpsRequest(input);
  assert.equal(result.status, 200);
  assert.equal(result.body.name, "typescript");
  assert.match(result.body.version, /^[0-9]+\./);
  console.log("PASS isolated public read");
}
