import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { inspectInstalledLicenses } from "../license-inventory.mjs";

test("records installed package versions and notice hashes, without claiming redistribution approval", (t) => {
  const root = mkdtempSync(join(tmpdir(), "kosmora-licenses-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const create = (folder, name, license, notice) => {
    const path = join(root, folder, "node_modules", name);
    mkdirSync(path, { recursive: true });
    writeFileSync(join(path, "package.json"), JSON.stringify({ name, version: "1.0.0", license }));
    if (notice) writeFileSync(join(path, "LICENSE"), notice);
  };
  create("a@1.0.0", "a", "MIT", "fixture notice");
  create("b@1.0.0", "@scope/b", undefined, undefined);
  const result = inspectInstalledLicenses(root);
  assert.equal(result.package_count, 2);
  assert.equal(result.missing_license_or_notice, 1);
  assert.match(result.items.find((item) => item.name === "a").notices[0].sha256, /^[a-f0-9]{64}$/u);
  assert.equal(result.redistribution_review_verified, false);
  assert.equal(result.shipped_binary_coverage_verified, false);
  assert.ok(!JSON.stringify(result).includes(root));
});
