import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  emptyStoryboard,
  readStoryboard,
  updateStoryboard
} from "../src/media/media-storyboard.js";

const folders: string[] = [];
afterEach(() => {
  for (const folder of folders.splice(0)) rmSync(folder, { recursive: true, force: true });
});
const setup = () => {
  const folder = mkdtempSync(join(tmpdir(), "kosmora-storyboard-"));
  folders.push(folder);
  return folder;
};
const op1 = "11111111-1111-4111-8111-111111111111";
const op2 = "22222222-2222-4222-8222-222222222222";
const validateClip = () => undefined;
const add = (operationId: string, version: number, description = "Ночной город") => ({
  operation_id: operationId,
  expected_version: version,
  action: "add" as const,
  description,
  duration_seconds: 5 as const
});

describe("I — video storyboard durability", () => {
  it("creates a scene, rejects a stale version, and replays an operation without duplication", () => {
    const folder = setup();
    const owner = "owner-a";
    expect(readStoryboard(folder, owner)).toBeNull();
    expect(emptyStoryboard().scenes).toEqual([]);
    updateStoryboard(folder, owner, add(op1, 0), validateClip);
    const first = readStoryboard(folder, owner)!;
    expect(first.version).toBe(1);
    expect(first.scenes).toHaveLength(1);
    expect(() => updateStoryboard(folder, owner, add(op2, 0), validateClip)).toThrow(
      "STORYBOARD_CONFLICT"
    );
    // A lost response is recovered by replaying the same operation id.
    updateStoryboard(folder, owner, add(op1, 0), validateClip);
    const replayed = readStoryboard(folder, owner)!;
    expect(replayed.version).toBe(1);
    expect(replayed.scenes).toHaveLength(1);
    // Reusing the id with a different payload must never write again.
    expect(() =>
      updateStoryboard(folder, owner, add(op1, 0, "Другой город"), validateClip)
    ).toThrow("STORYBOARD_CONFLICT");
  });

  it("never accepts a clip that the validator rejects", () => {
    const folder = setup();
    updateStoryboard(folder, "owner-b", add(op1, 0), validateClip);
    const sceneId = readStoryboard(folder, "owner-b")!.scenes[0]!.id;
    expect(() =>
      updateStoryboard(
        folder,
        "owner-b",
        {
          operation_id: op2,
          expected_version: 1,
          action: "select_clip",
          scene_id: sceneId,
          clip_job_id: "clip-foreign"
        },
        () => {
          throw Error("MEDIA_SOURCE_NOT_FOUND");
        }
      )
    ).toThrow("MEDIA_SOURCE_NOT_FOUND");
    expect(readStoryboard(folder, "owner-b")!.version).toBe(1);
  });
});
