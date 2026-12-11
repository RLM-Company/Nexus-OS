import assert from "node:assert/strict";
import { test } from "node:test";
import { inspectIncidents } from "../incident-check.mjs";

const now = () => Date.parse("2026-12-11T12:00:00Z");
const base = {
  bundle: "fixture",
  trustedManifestSha256: "a".repeat(64),
  now,
  request: async (url, options) => {
    assert.equal(url, "http://127.0.0.1:3100/api/v1/health");
    assert.equal(options.redirect, "error");
    return new Response(JSON.stringify({ status: "ok", database: "ok" }));
  },
  verify: async (_bundle, digest) => {
    assert.equal(digest, "a".repeat(64));
    return { manifest: { created_at: "2026-12-11T10:00:00Z" } };
  }
};
test("reports a healthy pinned backup and local API, without pretending to send alerts", async () => {
  const report = await inspectIncidents(base);
  assert.equal(report.healthy, true);
  assert.deepEqual(report.alerts, []);
  assert.equal(report.external_notification_sent, false);
});
test("reports stale backup and API failure without exposing exception content", async () => {
  const report = await inspectIncidents({
    ...base,
    verify: async () => ({ manifest: { created_at: "2026-12-01T10:00:00Z" } }),
    request: async () => {
      throw Error("private fixture detail");
    }
  });
  assert.deepEqual(report.alerts, ["BACKUP_STALE", "API_UNHEALTHY"]);
  assert.equal(report.healthy, false);
  assert.ok(!JSON.stringify(report).includes("private fixture detail"));
});
test("rejects unknown backup and invalid trust anchor", async () => {
  const report = await inspectIncidents({
    ...base,
    verify: async () => {
      throw Error("untrusted backup");
    }
  });
  assert.deepEqual(report.alerts, ["BACKUP_UNVERIFIED"]);
  await assert.rejects(
    inspectIncidents({ ...base, trustedManifestSha256: "" }),
    /INCIDENT_CONFIG_INVALID/u
  );
});
