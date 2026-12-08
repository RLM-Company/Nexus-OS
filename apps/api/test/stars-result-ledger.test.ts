import { describe, expect, it } from "vitest";
import {
  acceptResult,
  assertArtifact,
  compareVersions,
  emptyLedger,
  inspectResult,
  recoveryCursor,
  recordResult,
  reviseResult,
  reviewResult
} from "../src/stars-result-ledger.js";

const at = (n: number) => `2026-12-08T00:00:0${n}Z`;

describe("Stars 10 result ledger", () => {
  it("records a real artifact with producer, inputs and hash", () => {
    const ledger = emptyLedger();
    const v1 = recordResult({
      ledger,
      id: "supplier",
      producer: "ex-a",
      input_versions: ["spec@1", "policy@2"],
      artifact_ref: "artifact-1",
      content: "Q1=200, Q2=200, TOTAL=400\n",
      at: at(1)
    });
    expect(v1.version).toBe(1);
    expect(v1.input_versions).toEqual(["spec@1", "policy@2"]);
    expect(v1.sha256).toMatch(/^[a-f0-9]{64}$/);
    assertArtifact(v1, "Q1=200, Q2=200, TOTAL=400\n");
    expect(() => assertArtifact(v1, "changed")).toThrow("ARTIFACT_HASH_MISMATCH");
  });

  it("requires addressable notes before revising, keeps previous versions and records acceptance", () => {
    const ledger = emptyLedger();
    recordResult({
      ledger,
      id: "supplier",
      producer: "ex-a",
      input_versions: ["spec@1"],
      artifact_ref: "artifact-1",
      content: "Q1=200\nTOTAL=200\n",
      at: at(1)
    });
    reviewResult({
      ledger,
      id: "supplier",
      version: 1,
      author: "senior",
      notes: [{ id: "n1", severity: "blocker", text: "Нет Q2" }],
      at: at(2)
    });
    expect(() =>
      acceptResult({
        ledger,
        id: "supplier",
        version: 1,
        actor: "owner",
        decision: "accepted",
        reason: "early",
        at: at(3)
      })
    ).toThrow("BLOCKER_NOT_ADDRESSED");

    const v2 = reviseResult({
      ledger,
      id: "supplier",
      addresses: "n1",
      producer: "ex-b",
      content: "Q1=200\nQ2=200\nTOTAL=400\n",
      at: at(4)
    });
    expect(v2.version).toBe(2);
    expect(ledger.results["supplier"]).toHaveLength(2);
    expect(compareVersions(ledger, "supplier", 1, 2).hashChanged).toBe(true);

    acceptResult({
      ledger,
      id: "supplier",
      version: 2,
      actor: "owner",
      decision: "accepted",
      reason: "сумма проверена",
      at: at(5)
    });
    const accepted = ledger.results["supplier"]![1]!;
    expect(accepted.acceptance).toMatchObject([
      { actor: "owner", decision: "accepted", version: 2 }
    ]);
    expect(ledger.results["supplier"]![0]!.notes[0]!.addressed_by).toBe("ex-b@" + at(4));
  });

  it("resumes from a stable cursor after a manager restart without replaying versions", () => {
    const ledger = emptyLedger();
    recordResult({
      ledger,
      id: "report",
      producer: "ex-a",
      input_versions: ["v1"],
      artifact_ref: "artifact-1",
      content: "report v1",
      at: at(1)
    });
    const before = recoveryCursor(ledger, "report");
    const after = recoveryCursor(ledger, "report");
    expect(after).toBe(before);
    expect(ledger.results.report).toHaveLength(1);
  });

  it("reports structural opening honestly and never claims unsupported formats", () => {
    expect(inspectResult("a.json", '{"ok":true}')).toMatchObject({ kind: "json", opened: true });
    expect(inspectResult("a.json", "{broken")).toMatchObject({ kind: "json", opened: false });
    expect(inspectResult("a.csv", "a,b\n1,2\n3,4")).toMatchObject({ kind: "csv", opened: true });
    expect(inspectResult("a.html", "<html><body>x</body></html>")).toMatchObject({
      kind: "html",
      opened: true
    });
    expect(inspectResult("a.md", "# title\nbody")).toMatchObject({
      kind: "markdown",
      opened: true
    });
    expect(inspectResult("a.xlsx", "binary")).toMatchObject({ kind: "unsupported", opened: false });
  });
});
