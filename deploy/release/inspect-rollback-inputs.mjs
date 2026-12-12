import { verifyBackup } from "../alpha/sqlite-backup.mjs";

const sha = (value) => typeof value === "string" && /^[a-f0-9]{40}$/u.test(value);
const digest = (value) => typeof value === "string" && /^sha256:[a-f0-9]{64}$/u.test(value);

/** Validate independent rollback inputs. Never choose a live volume or switch an image.
 * The two snapshots preserve separate before/after histories; no implicit downgrade.
 */
export async function inspectRollbackInputs({
  previousCommit,
  candidateCommit,
  previousDigest,
  candidateDigest,
  beforeManifest,
  forwardManifest,
  expectedBeforeSha256,
  expectedForwardSha256,
  expectedBeforeManifestSha256,
  expectedForwardManifestSha256
}) {
  if (
    !sha(previousCommit) ||
    !sha(candidateCommit) ||
    previousCommit === candidateCommit ||
    !digest(previousDigest) ||
    !digest(candidateDigest) ||
    previousDigest === candidateDigest ||
    !/^[a-f0-9]{64}$/u.test(expectedBeforeSha256 ?? "") ||
    !/^[a-f0-9]{64}$/u.test(expectedForwardSha256 ?? "") ||
    !/^[a-f0-9]{64}$/u.test(expectedBeforeManifestSha256 ?? "") ||
    !/^[a-f0-9]{64}$/u.test(expectedForwardManifestSha256 ?? "")
  )
    throw Error("ROLLBACK_INPUT_INVALID");
  const before = await verifyBackup(beforeManifest, expectedBeforeManifestSha256);
  const forward = await verifyBackup(forwardManifest, expectedForwardManifestSha256);
  if (
    before.file === forward.file ||
    before.sha256 !== expectedBeforeSha256 ||
    forward.sha256 !== expectedForwardSha256 ||
    Date.parse(forward.created_at) < Date.parse(before.created_at)
  )
    throw Error("ROLLBACK_SNAPSHOT_MISMATCH");
  return {
    format: "kosmora.rollback-inputs.v1",
    previous_commit: previousCommit,
    candidate_commit: candidateCommit,
    previous_image_digest: previousDigest,
    candidate_image_digest: candidateDigest,
    before_sha256: before.sha256,
    forward_sha256: forward.sha256,
    before_manifest_sha256: expectedBeforeManifestSha256,
    forward_manifest_sha256: expectedForwardManifestSha256,
    snapshots_verified: true,
    schema_compatibility_verified: false,
    artifact_restore_verified: false,
    restore_target: "fresh_isolated_volume_only",
    operator_reconciliation_required: true,
    rollback_authorized: false,
    rollback_executed: false
  };
}
