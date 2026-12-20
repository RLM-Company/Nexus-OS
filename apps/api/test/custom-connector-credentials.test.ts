import { expect, it } from "vitest";
import { CustomCredentialCipher } from "../src/integrations/custom-connector-credentials.js";

const scope = {
  ownerId: "owner-a",
  projectId: "project-a",
  connectorId: "crm",
  revision: 1,
  draftSha256: "a".repeat(64),
  baseUrl: "https://api.example.com"
};

it("encrypts API key and bearer values with randomized owner and revision binding", () => {
  const cipher = new CustomCredentialCipher(Buffer.alloc(32, 1));
  for (const credential of [
    { kind: "bearer", value: "fixture-private-value" },
    { kind: "api_key", name: "X-API-Key", value: "fixture-private-value" }
  ]) {
    const first = cipher.seal(scope, credential);
    expect(first).not.toContain(credential.value);
    expect(first).not.toBe(cipher.seal(scope, credential));
    expect(cipher.open(scope, first)).toEqual(credential);
    for (const changed of [
      { ownerId: "owner-b" },
      { projectId: "project-b" },
      { connectorId: "other" },
      { revision: 2 },
      { draftSha256: "b".repeat(64) },
      { baseUrl: "https://other.example.com" }
    ])
      expect(() => cipher.open({ ...scope, ...changed }, first)).toThrow(
        "CUSTOM_CREDENTIAL_UNREADABLE"
      );
    expect(() => new CustomCredentialCipher(Buffer.alloc(32, 2)).open(scope, first)).toThrow(
      "CUSTOM_CREDENTIAL_UNREADABLE"
    );
    const parts = first.split(".");
    const bytes = Buffer.from(parts[2]!, "base64url");
    bytes[0] = bytes[0]! ^ 1;
    parts[2] = bytes.toString("base64url");
    expect(() => cipher.open(scope, parts.join("."))).toThrow("CUSTOM_CREDENTIAL_UNREADABLE");
  }
});

it("refuses weak key sizes, invalid header types and arbitrary credential objects", () => {
  expect(() => new CustomCredentialCipher(Buffer.alloc(16))).toThrow(
    "CUSTOM_CREDENTIAL_KEY_REQUIRED"
  );
  const cipher = new CustomCredentialCipher(Buffer.alloc(32, 1));
  expect(() => cipher.seal(scope, { kind: "api_key", name: "Host", value: "fixture" })).toThrow(
    "CUSTOM_CREDENTIAL_HEADER_UNSUPPORTED"
  );
  expect(() => cipher.seal(scope, { kind: "bearer", value: "fixture", extra: true })).toThrow(
    "CUSTOM_CREDENTIAL_INVALID"
  );
  expect(() => cipher.seal(scope, { kind: "oauth2", value: "fixture" })).toThrow(
    "CUSTOM_CREDENTIAL_INVALID"
  );
});
