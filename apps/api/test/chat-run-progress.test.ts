import { expect, it } from "vitest";
import { clearRunProgress, readRunProgress, recordRunProgress } from "../src/chat-run-progress.js";

it("keeps bounded progress scoped to store, owner and run and clears on completion", () => {
  const store = {};
  recordRunProgress(store, "owner", "run", "source_read_started");
  recordRunProgress(store, "owner", "run", "source_read_settled");
  expect(readRunProgress(store, "owner", "run")).toEqual({
    type: "run.progress",
    data: { run_id: "run", sequence: 2, stage: "source_read_settled" }
  });
  expect(readRunProgress(store, "other", "run")).toBeUndefined();
  expect(readRunProgress({}, "owner", "run")).toBeUndefined();
  clearRunProgress(store, "owner", "run");
  expect(readRunProgress(store, "owner", "run")).toBeUndefined();
});
