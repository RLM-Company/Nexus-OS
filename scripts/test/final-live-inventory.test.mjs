import assert from "node:assert/strict";
import { test } from "node:test";
import { collectInventory, candidateSha } from "../final-live-inventory.mjs";

const env = {
  MODEL_PROVIDER: "openai-compatible",
  MODEL_PROVIDER_ID: "cheapvibecode",
  MODEL_BASE_URL: "https://ru.cheapvibecode.ru/v1",
  MODEL_NAME: "gpt-6-luna",
  MODEL_API_KEY: "fixture-not-a-real-secret",
  PRESENT_IMAGE_KEY: "true",
  COSMORA_ALLOW_PAID_CONNECTION_TEST: "SEND_ONE_BOUNDED_REQUEST"
};

test("only catalog and balance GET; no balance or key in sanitized report", async () => {
  const calls = [];
  const report = await collectInventory(
    env,
    async (input, request) => {
      assert.equal(input.COSMORA_ALLOW_PAID_CONNECTION_TEST, "");
      for (const suffix of ["/models", "/balance"])
        await request(input.MODEL_BASE_URL + suffix, { redirect: "error" });
      return {
        mode: "discovery",
        model_available: true,
        generation_requests: 0,
        catalog_count: 7,
        token_balance: 12345
      };
    },
    async (url) => calls.push(url)
  );
  assert.equal(calls.length, 2);
  assert.equal(report.candidate_sha, candidateSha);
  assert.equal(report.provider.status, "catalog_verified");
  assert.equal(report.provider.funded, true);
  assert.equal(report.presence.image_key, true);
  assert.equal(report.presence.search_origin, false);
  assert.equal(report.live_acceptance_passed, false);
  assert.equal(JSON.stringify(report).includes("12345"), false);
  assert.equal(JSON.stringify(report).includes(env.MODEL_API_KEY), false);
});

test("unknown route or missing key never reaches discovery", async () => {
  for (const input of [
    { ...env, MODEL_BASE_URL: "https://example.invalid/v1" },
    { ...env, MODEL_API_KEY: "" },
    { ...env, MODEL_NAME: "other" }
  ]) {
    const report = await collectInventory(input, () => assert.fail("unexpected discovery"));
    assert.equal(report.provider.status, "configuration_missing");
  }
});

test("rejects generation, foreign endpoint, redirect and extra reads before transport", async () => {
  for (const [url, options] of [
    [env.MODEL_BASE_URL + "/chat/completions", { method: "POST", redirect: "error" }],
    ["https://example.invalid/models", { redirect: "error" }],
    [env.MODEL_BASE_URL + "/models", { redirect: "follow" }],
    [env.MODEL_BASE_URL + "/balance", { method: "GET", body: "test", redirect: "error" }]
  ]) {
    let calls = 0;
    const report = await collectInventory(
      env,
      (_input, request) => request(url, options),
      () => calls++
    );
    assert.equal(calls, 0);
    assert.equal(report.provider.status, "discovery_failed");
  }
});
