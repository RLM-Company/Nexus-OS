import { describe, expect, it } from "vitest";
import type { StarsRunnerLease } from "../src/stars-runner-boundary.js";
import {
  StarsHandoffConflict,
  mergeReadyFiles,
  reconcileExternalEffect,
  verifyEnvironmentHandoff,
  type StarsEnvironmentHandoff
} from "../src/stars-environment-handoff.js";

const ts = "2026-12-08T12:00:00.000Z";
const source: StarsRunnerLease = {
  lease_id: "lease-pc",
  runner: "local",
  task_id: "task-1",
  holder: "pc-device",
  expires_at: new Date(Date.now() + 3600000).toISOString(),
  heartbeat_at: ts,
  status: "active",
  artifacts: [],
  checkpoint: "cp-1"
};
const target: StarsRunnerLease = {
  lease_id: "lease-cloud",
  runner: "remote",
  task_id: "task-1",
  holder: "cloud-runner",
  expires_at: new Date(Date.now() + 3600000).toISOString(),
  heartbeat_at: null,
  status: "requested",
  artifacts: [],
  checkpoint: null
};
const base: StarsEnvironmentHandoff = {
  format: "kosmora.stars-environment-handoff.v1",
  task_id: "task-1",
  from: "local",
  to: "remote",
  source_lease_id: source.lease_id,
  target_lease_id: target.lease_id,
  input_versions: { brief: "sha256:abc", materials: "v3" },
  ready_files: [{ name: "report.txt", sha256: "a".repeat(64), bytes: 128 }],
  unfinished_operations: ["publish-report"],
  checkpoint: "cp-1",
  external_effects: [{ operation_id: "op-1", status: "verified_not_done" }],
  permission_check: "granted",
  created_at: ts
};

describe("Stars environment handoff (PC ↔ cloud)", () => {
  it("transfers one active lease and keeps exactly one after success", () => {
    const result = verifyEnvironmentHandoff({
      handoff: base,
      source,
      target,
      active: [source, target]
    });
    expect(result.source.status).toBe("cancelled");
    expect(result.target.status).toBe("active");
    expect(result.target.lease_id).toBe(target.lease_id);
    expect(base.input_versions).toEqual({ brief: "sha256:abc", materials: "v3" });
    expect(base.unfinished_operations).toEqual(["publish-report"]);
  });

  it("refuses a second active lease on the same task", () => {
    const other: StarsRunnerLease = { ...source, lease_id: "lease-other", holder: "other-pc" };
    expect(() =>
      verifyEnvironmentHandoff({ handoff: base, source, target, active: [source, other, target] })
    ).toThrow(StarsHandoffConflict);
    expect(() =>
      verifyEnvironmentHandoff({ handoff: base, source, target, active: [source, other, target] })
    ).toThrow("DOUBLE_LEASE");
  });

  it("requires a fresh permission check on the target", () => {
    expect(() =>
      verifyEnvironmentHandoff({
        handoff: { ...base, permission_check: "denied" },
        source,
        target,
        active: [source, target]
      })
    ).toThrow("PERMISSION_DENIED");
  });

  it("blocks continuation while an external effect is unknown", () => {
    expect(() =>
      verifyEnvironmentHandoff({
        handoff: {
          ...base,
          external_effects: [{ operation_id: "op-1", status: "unknown" }]
        },
        source,
        target,
        active: [source, target]
      })
    ).toThrow("UNKNOWN_EXTERNAL_EFFECT");
  });

  it("reconciles by verification only, never by replay", () => {
    const unknown: StarsEnvironmentHandoff = {
      ...base,
      external_effects: [{ operation_id: "op-1", status: "unknown" }]
    };
    const reconciled = reconcileExternalEffect(unknown, "op-1", "verified_done");
    expect(reconciled.external_effects[0]?.status).toBe("verified_done");
    expect(
      verifyEnvironmentHandoff({ handoff: reconciled, source, target, active: [source, target] })
        .target.status
    ).toBe("active");
    expect(() => reconcileExternalEffect(reconciled, "op-missing", "verified_done")).toThrow(
      "INVALID_HANDOFF"
    );
  });

  it("merges ready files without relabelling stale artifacts", () => {
    const merged = mergeReadyFiles(base, [
      { name: "next.json", sha256: "b".repeat(64), bytes: 12 }
    ]);
    expect(merged.ready_files.map((file) => file.name)).toEqual(["report.txt", "next.json"]);
    expect(base.ready_files).toHaveLength(1);
    expect(() =>
      mergeReadyFiles(base, [{ name: "report.txt", sha256: "c".repeat(64), bytes: 128 }])
    ).toThrow("CHECKSUM_MISMATCH");
  });

  it("never carries device handles or credentials in the handoff", () => {
    const serialized = JSON.stringify(base);
    expect(serialized).not.toContain("device_handle");
    expect(serialized).not.toContain("credentials");
    expect(serialized).not.toContain("access_token");
  });

  it("requires a real source entry and distinct target identity", () => {
    expect(() =>
      verifyEnvironmentHandoff({ handoff: base, source, target, active: [target] })
    ).toThrow("DOUBLE_LEASE");
    expect(() =>
      verifyEnvironmentHandoff({ handoff: base, source, target, active: [source, source, target] })
    ).toThrow("DOUBLE_LEASE");
    expect(() =>
      verifyEnvironmentHandoff({
        handoff: { ...base, target_lease_id: source.lease_id },
        source,
        target: { ...target, lease_id: source.lease_id },
        active: [source]
      })
    ).toThrow("INVALID_HANDOFF");
  });
  it("rejects ambiguous file metadata and traversal names", () => {
    expect(() =>
      verifyEnvironmentHandoff({
        handoff: { ...base, ready_files: [base.ready_files[0]!, base.ready_files[0]!] },
        source,
        target,
        active: [source]
      })
    ).toThrow("CHECKSUM_MISMATCH");
    expect(() => mergeReadyFiles(base, [{ ...base.ready_files[0]!, name: "../secret" }])).toThrow(
      "CHECKSUM_MISMATCH"
    );
    expect(() => mergeReadyFiles(base, [{ ...base.ready_files[0]!, bytes: 999 }])).toThrow(
      "CHECKSUM_MISMATCH"
    );
  });
});

describe("recovery preconditions", () => {
  it("refuses to reverse a verified external outcome on replay", () => {
    expect(() => reconcileExternalEffect(base, "op-1", "verified_done")).toThrow("INVALID_HANDOFF");
    expect(reconcileExternalEffect(base, "op-1", "verified_not_done")).toEqual(base);
  });
  it("refuses conflicting evidence for the same operation", () => {
    const handoff: StarsEnvironmentHandoff = {
      ...base,
      external_effects: [
        ...base.external_effects,
        { operation_id: "op-1", status: "verified_done" }
      ]
    };
    expect(() =>
      verifyEnvironmentHandoff({ handoff, source, target, active: [source, target] })
    ).toThrow("INVALID_HANDOFF");
  });
  it("blocks a stale holder even when the lease id is unchanged", () => {
    expect(() =>
      verifyEnvironmentHandoff({
        handoff: base,
        source,
        target,
        active: [{ ...source, holder: "reassigned" }, target]
      })
    ).toThrow("DOUBLE_LEASE");
  });
  it("blocks an expired target without cancelling the source", () => {
    const expired = { ...target, expires_at: new Date(0).toISOString() };
    expect(() =>
      verifyEnvironmentHandoff({
        handoff: base,
        source,
        target: expired,
        active: [source, expired]
      })
    ).toThrow("LEASE_NOT_ACTIVE");
    expect(source.status).toBe("active");
  });
});
