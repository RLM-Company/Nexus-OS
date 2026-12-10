import { ImageStudioError, type StudioProfile } from "@cosmora/db";

export function profileImagePrompt(profile: StudioProfile, prompt: string): string {
  const request = prompt.trim();
  if (!request) throw new ImageStudioError("INVALID_STUDIO_INPUT");
  const result = [
    request,
    `Use the attached reference images as visual anchors for the ${profile.kind} profile.`,
    `Reference characteristics: ${profile.description}`,
    `Keep these attributes consistent: ${profile.locks.join(", ")}. Change only requested scene, pose, lighting or other unlocked attributes. Do not copy reference layout unless requested.`
  ].join("\n");
  if (result.length > 2000) throw new ImageStudioError("LIMIT_EXCEEDED");
  return result;
}
