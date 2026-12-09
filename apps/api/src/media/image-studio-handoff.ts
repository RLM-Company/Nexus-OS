import { createHash } from "node:crypto";
import {
  CHAT_ATTACHMENT_LIMITS,
  isValidChatAttachments,
  type ChatImageAttachment
} from "@cosmora/contracts";
import type { MediaService } from "./media-service.js";

export function studioAssetHandoff(
  media: MediaService,
  owner: string,
  id: string,
  expectedHash?: string
) {
  const job = media.get(id, owner);
  const asset = job?.kind === "image" && job.status === "done" ? media.asset(id, owner) : null;
  if (!asset || !job?.asset?.sha256) throw Error("MEDIA_SOURCE_NOT_FOUND");
  const sha256 = createHash("sha256").update(asset.bytes).digest("hex");
  if (sha256 !== job.asset.sha256 || (expectedHash && expectedHash !== sha256))
    throw Error("IMAGE_SOURCE_CHANGED");
  return {
    descriptor: {
      format: "kosmora.image-handoff.v1" as const,
      asset_id: id,
      mime: asset.mime,
      size_bytes: asset.bytes.length,
      sha256,
      asset_path: `/api/v1/media/assets/${id}`,
      access: "owner_session" as const,
      model_context: "metadata_only" as const
    },
    bytes: asset.bytes
  };
}

export function studioAssetAttachment(
  media: MediaService,
  owner: string,
  id: string,
  sha256: string
): ChatImageAttachment {
  const { descriptor, bytes } = studioAssetHandoff(media, owner, id, sha256);
  if (
    (descriptor.mime !== "image/png" && descriptor.mime !== "image/jpeg") ||
    bytes.length > CHAT_ATTACHMENT_LIMITS.imageBytes
  )
    throw Error("IMAGE_REFERENCES_INVALID");
  const image: ChatImageAttachment = {
    kind: "image",
    name: `studio-${id}.${descriptor.mime === "image/png" ? "png" : "jpg"}`,
    media_type: descriptor.mime,
    data_base64: bytes.toString("base64")
  };
  if (!isValidChatAttachments([image])) throw Error("IMAGE_REFERENCES_INVALID");
  return image;
}
