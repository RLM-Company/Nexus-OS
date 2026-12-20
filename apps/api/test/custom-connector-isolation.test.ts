import { randomBytes } from "node:crypto";
import { mkdtempSync, writeFileSync, rmSync, chmodSync, symlinkSync, linkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { it, expect } from "vitest";
import {
  readConnectorKey,
  connectorMasterKey,
  hasConnectorSocket,
  keyFile,
  isolatedTls
} from "../src/integrations/custom-connector-isolation.js";

it("rejects ambiguous key sources, unexpected paths and unavailable sockets", () => {
  const value = randomBytes(32).toString("base64url");
  expect(connectorMasterKey({ KOSMORA_CUSTOM_CONNECTOR_MASTER_KEY: value })).toBe(value);
  expect(
    connectorMasterKey({
      KOSMORA_CUSTOM_CONNECTOR_MASTER_KEY: value,
      KOSMORA_CUSTOM_CONNECTOR_MASTER_KEY_FILE: keyFile
    })
  ).toBeUndefined();
  expect(
    connectorMasterKey({ KOSMORA_CUSTOM_CONNECTOR_MASTER_KEY_FILE: "/wrong" })
  ).toBeUndefined();
  expect(hasConnectorSocket(join(tmpdir(), "missing-" + randomBytes(8).toString("hex")))).toBe(
    false
  );
  expect(() => isolatedTls("127.0.0.1", "example.invalid", AbortSignal.abort())).toThrow();
});
it.skipIf(process.platform === "win32")("accepts only a single private, canonical key file", () => {
  const dir = mkdtempSync(join(tmpdir(), "kosmora-key-"));
  const path = join(dir, "key");
  const value = randomBytes(32).toString("base64url");
  try {
    writeFileSync(path, value, { mode: 0o400 });
    expect(readConnectorKey(path)).toBe(value);
    expect(hasConnectorSocket(path)).toBe(false);
    chmodSync(path, 0o644);
    expect(readConnectorKey(path)).toBeUndefined();
    chmodSync(path, 0o600);
    writeFileSync(path, value + "\n");
    expect(readConnectorKey(path)).toBeUndefined();
    writeFileSync(path, "z".repeat(43));
    expect(readConnectorKey(path)).toBeUndefined();
    writeFileSync(path, value);
    symlinkSync(path, join(dir, "alias"));
    expect(readConnectorKey(join(dir, "alias"))).toBeUndefined();
    linkSync(path, join(dir, "extra"));
    expect(readConnectorKey(path)).toBeUndefined();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
