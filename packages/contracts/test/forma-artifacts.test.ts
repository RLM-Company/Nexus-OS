import { expect, it } from "vitest";
import { Value } from "typebox/value";
import { ManagerWorkFilesSchema } from "../src/manager-work.js";

it("accepts inert Forma sources without enabling paths or native binaries", () => {
  const check = (name: string) =>
    Value.Check(ManagerWorkFilesSchema, { files: [{ name, content: "body = box(1, 1, 1)" }] });
  expect(check("model.forma")).toBe(true);
  for (const name of [
    "../model.forma",
    "C:\\model.forma",
    "model.glb",
    "model.exe",
    "sub/model.forma"
  ])
    expect(check(name)).toBe(false);
});
