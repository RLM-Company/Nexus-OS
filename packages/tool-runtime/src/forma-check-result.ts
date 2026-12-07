import { createHash } from "node:crypto";
import {
  parseFormaCheckReceipt,
  FORMA_ENGINE_INTEGRITY,
  FORMA_ENGINE_WASM_SHA256
} from "@cosmora/contracts/forma-check-receipt";
import {
  computeCodeAgentSnapshotDigest,
  type CodeAgentWorkspaceFile,
  type CodeAgentWorkspaceResult
} from "./code-agent-workspace.js";

/** Structural parsing alone is not execution proof. Bind every trusted runner
 * receipt to all exact source bytes and the complete reviewed snapshot. */
export function assertFormaCheckResult(
  result: CodeAgentWorkspaceResult,
  files: readonly CodeAgentWorkspaceFile[]
): void {
  if (result.status !== "passed") return;
  const expected = new Map(files.filter((f) => /\.forma$/i.test(f.path)).map((f) => [f.path, f]));
  const digest = computeCodeAgentSnapshotDigest(files);
  if (
    !expected.size ||
    result.snapshotDigest !== digest ||
    result.cleanupVerified !== true ||
    result.truncated
  )
    throw Error("FORMA_CHECK_UNVERIFIED");
  const lines = result.stdout.trim().split("\n").filter(Boolean);
  if (lines.length !== expected.size) throw Error("FORMA_CHECK_UNVERIFIED");
  for (const line of lines) {
    const r = parseFormaCheckReceipt(JSON.parse(line));
    const f = expected.get(r.source.path);
    if (
      !f ||
      r.tool.name !== "forma-3d@0.4.5" ||
      r.tool.integrity !== FORMA_ENGINE_INTEGRITY ||
      r.tool.wasm_sha256 !== FORMA_ENGINE_WASM_SHA256 ||
      r.source.sha256 !== createHash("sha256").update(f.content).digest("hex") ||
      r.source.bytes !== Buffer.byteLength(f.content) ||
      r.commit_binding !== digest
    )
      throw Error("FORMA_CHECK_UNVERIFIED");
    expected.delete(r.source.path);
  }
}
