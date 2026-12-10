import { validGameWav, type GameProjectV2 } from "@cosmora/contracts/game-project-v2";
import { siteResourceFromBytes } from "../sites/site-resource-upload";
export function gameAssetFromBytes(
  name: string,
  bytes: Uint8Array
): GameProjectV2["assets"][number] {
  if (!/\.wav$/iu.test(name)) return siteResourceFromBytes(name, bytes);
  if (!validGameWav(bytes)) throw Error("INVALID_WAV");
  let binary = "";
  for (let i = 0; i < bytes.length; i += 8192)
    binary += String.fromCharCode(...bytes.subarray(i, i + 8192));
  return {
    name:
      (name
        .replace(/\.wav$/iu, "")
        .replace(/[^a-zA-Z0-9_-]/gu, "-")
        .slice(0, 60) || "sound") + ".wav",
    media_type: "audio/wav",
    data_base64: btoa(binary)
  };
}
