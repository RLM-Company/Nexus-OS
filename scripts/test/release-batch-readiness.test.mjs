import assert from "node:assert/strict";
import { test } from "node:test";
import { releaseBatchReadiness } from "../release-batch-readiness.mjs";

const fixture = {
  "/api/v1/media/capabilities": {
    capabilities: {
      image_generation: { ready: false },
      speech: { ready: true },
      transcription: { ready: false }
    },
    secret: "not included"
  },
  "/api/v1/research/status": { available: false, model_usage: "accounted_gateway" },
  "/api/v1/personal-settings/usage": { rows: [] }
};

test("batch inventory reads only allowlisted status routes and never asserts external PASS", async () => {
  const calls = [];
  const result = await releaseBatchReadiness(async (route) => {
    calls.push(route);
    return fixture[route];
  });
  assert.deepEqual(calls, Object.keys(fixture));
  assert.equal(result.approved_max_stars_requests, 6);
  assert.equal(result.phase, "before_stars_dispatch");
  assert.equal(
    result.remaining.find((entry) => entry.id === "I03")?.status,
    "additional_live_evidence_required"
  );
  assert.equal(result.capabilities.image_generation_ready, false);
  assert.equal(result.capabilities.speech_ready, true);
  assert.equal(result.capabilities.search_configured, false);
  assert.equal(result.capabilities.synthesis_configured, true);
  assert.equal(result.remaining.length, 8);
  assert.ok(result.remaining.every((entry) => entry.status !== "pass"));
  assert.equal(JSON.stringify(result).includes("not included"), false);
});

test("batch stops before paid dispatch when usage is not empty or capability schema is invalid", async () => {
  await assert.rejects(
    releaseBatchReadiness(async (route) =>
      route.endsWith("/usage") ? { rows: [{ id: "existing" }] } : fixture[route]
    ),
    /RELEASE_BATCH_UNEXPECTED_USAGE/
  );
  await assert.rejects(
    releaseBatchReadiness(async (route) => (route.endsWith("/status") ? {} : fixture[route])),
    /RELEASE_BATCH_INVALID_CAPABILITIES/
  );
});
