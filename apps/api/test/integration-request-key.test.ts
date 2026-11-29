import { expect, it } from "vitest";
import { integrationArgumentHash } from "../src/integration-request-key.js";

it("canonicalizes nested object order, preserves arrays and rejects excessive depth", () => {
  expect(integrationArgumentHash({ b: { x: 1, y: 2 }, a: [1, 2] })).toBe(
    integrationArgumentHash({ a: [1, 2], b: { y: 2, x: 1 } })
  );
  expect(integrationArgumentHash({ a: [1, 2] })).not.toBe(integrationArgumentHash({ a: [2, 1] }));
  let nested: unknown = {};
  for (let depth = 0; depth < 70; depth++) nested = { child: nested };
  expect(() => integrationArgumentHash(nested)).toThrow("INTEGRATION_ARGUMENT_DEPTH");
});
