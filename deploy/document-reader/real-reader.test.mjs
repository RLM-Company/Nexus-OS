import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { runReader } from "./runner.mjs";

const image = process.env.READER_TEST_IMAGE;
test("isolated native PDF extraction and cleanup", { skip: !image }, async () => {
  const data = readFileSync(
    "docs/handoff/fixtures/koswork-full-integration/render/offer.koswork.pdf"
  );
  const sha = createHash("sha256").update(data).digest("hex");
  const info = await runReader(image, "info", 0, sha, data);
  assert.equal(info.cleanup_verified, true);
  assert.equal(info.ok, true);
  assert.ok(info.result.total_pages >= 1);
  const page = await runReader(image, "page", 1, sha, data);
  assert.equal(page.cleanup_verified, true);
  assert.equal(page.ok, true);
  assert.equal(page.result.sha256, sha);
  assert.equal(page.result.page, 1);
  assert.ok(page.result.text.trim().length > 0);
});
