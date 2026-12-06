import { describe, expect, it } from "vitest";
import {
  supportsCodeAgentCheckFile,
  CODE_AGENT_CHECK_PROGRAM
} from "../src/code-agent-workspace.js";

/** OC4 owns geometry receipts; the Node runner must never treat `.forma`
 * files as proof of a successful JS/TS check. This guards the operator-owned
 * selection boundary, not a geometry implementation. */
describe("Koscode geometry receipt boundary", () => {
  it("never selects .forma-only content for syntax or node-test checks", () => {
    for (const path of [
      "model.forma",
      "scenes/level.forma",
      "README.md",
      "assets/mesh.bin",
      "package.json"
    ]) {
      expect(supportsCodeAgentCheckFile(path, "syntax")).toBe(false);
      expect(supportsCodeAgentCheckFile(path, "node-test")).toBe(false);
    }
  });

  it("still selects real JS/TS sources and tests", () => {
    expect(supportsCodeAgentCheckFile("src/value.ts", "syntax")).toBe(true);
    expect(supportsCodeAgentCheckFile("src/value.test.mjs", "node-test")).toBe(true);
    expect(supportsCodeAgentCheckFile("src/helper.cjs", "syntax")).toBe(true);
  });

  it("keeps the explicit NO_SUPPORTED_CHECK_FILES refusal in the check program", () => {
    expect(CODE_AGENT_CHECK_PROGRAM).toContain("NO_SUPPORTED_CHECK_FILES");
    expect(CODE_AGENT_CHECK_PROGRAM).toContain("process.exit(2)");
    expect(CODE_AGENT_CHECK_PROGRAM).not.toMatch(/forma/u);
  });
});
