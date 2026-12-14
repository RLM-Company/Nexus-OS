import type { MediaJob } from "./media-panel";

/** A malformed 200 response must not be interpreted as an empty owner job list. */
export function parseMediaJobListResponse(value: unknown): MediaJob[] {
  if (!value || typeof value !== "object" || Array.isArray(value))
    throw new Error("Invalid media history response");
  const entries = (value as Record<string, unknown>).items;
  if (!Array.isArray(entries) || !entries.every(isValidMediaJobSummary))
    throw new Error("Invalid media job list");
  if (new Set(entries.map((entry) => (entry as MediaJob).id)).size !== entries.length)
    throw new Error("Duplicate media job identifiers");
  return entries as MediaJob[];
}

function isValidMediaJobSummary(value: unknown): boolean {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const item = value as Record<string, unknown>;
  return (
    typeof item.id === "string" &&
    /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i.test(item.id) &&
    (item.kind === "image" ||
      item.kind === "speech" ||
      item.kind === "transcription" ||
      item.kind === "sfx" ||
      item.kind === "music" ||
      item.kind === "video") &&
    (item.status === "queued" ||
      item.status === "running" ||
      item.status === "done" ||
      item.status === "failed" ||
      item.status === "cancelled") &&
    validAssetSummary(item.asset) &&
    (item.client_request_id === undefined ||
      item.client_request_id === null ||
      typeof item.client_request_id === "string")
  );
}

function validAssetSummary(value: unknown): boolean {
  if (value === undefined || value === null) return true;
  if (typeof value !== "object" || Array.isArray(value)) return false;
  const asset = value as Record<string, unknown>;
  return (
    typeof asset.mime === "string" &&
    /^[a-z0-9.+-]+\/[a-z0-9.+-]+$/i.test(asset.mime) &&
    (asset.extension === undefined ||
      (typeof asset.extension === "string" && /^[a-z0-9]{1,12}$/i.test(asset.extension))) &&
    typeof asset.bytes === "number" &&
    Number.isSafeInteger(asset.bytes) &&
    asset.bytes > 0 &&
    (asset.sha256 === undefined ||
      (typeof asset.sha256 === "string" && /^[a-f0-9]{64}$/i.test(asset.sha256))) &&
    [asset.width, asset.height].every(
      (size) =>
        size === undefined || (typeof size === "number" && Number.isSafeInteger(size) && size > 0)
    )
  );
}
