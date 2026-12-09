import { expect, it } from "vitest";
import {
  applyLiveDelta,
  liveResponseLabel,
  markLiveTerminal,
  parseLiveProgress
} from "./chat-live-state";

const pending = {
  id: "assistant",
  run_id: "run",
  role: "assistant",
  content: "",
  status: "pending" as const
};
const user = { ...pending, id: "user", role: "user" };
const other = { ...pending, id: "other", run_id: "other-run" };

it("marks actual deltas streaming and keeps the longest received snapshot", () => {
  const messages = [user, pending, other];
  const partial = applyLiveDelta(messages, "run", "assistant", "first part");
  expect(partial[1]).toMatchObject({ status: "streaming", content: "first part" });
  expect(partial[0]).toEqual(user);
  expect(partial[2]).toEqual(other);
  expect(applyLiveDelta(partial, "run", "assistant", "first")).toEqual(partial);
  expect(applyLiveDelta(partial, "other-run", "assistant", "wrong")).toEqual(partial);
});

it("keeps partial text after cancellation and ignores late deltas", () => {
  const partial = applyLiveDelta([user, pending, other], "run", "assistant", "first part");
  const stopped = markLiveTerminal(partial, "run", "cancelled");
  expect(stopped[1]).toMatchObject({ status: "cancelled", content: "first part" });
  expect(stopped[0]).toEqual(user);
  expect(stopped[2]).toEqual(other);
  expect(applyLiveDelta(stopped, "run", "assistant", "first part plus")).toEqual(stopped);
  expect(markLiveTerminal(stopped, "run", "failed")).toEqual(stopped);
});

it("never labels an interrupted response completed or invents progress", () => {
  expect(liveResponseLabel("streaming", true)).toContain("не завершён");
  expect(liveResponseLabel("failed", true)).toContain("ошибка");
  expect(liveResponseLabel("cancelled", false)).toBe("Генерация остановлена");
  expect(liveResponseLabel("completed", true)).toBeNull();
});

it("accepts only scoped, known progress events and never claims successful reading", () => {
  const raw = JSON.stringify({
    type: "run.progress",
    data: { run_id: "run", sequence: 2, stage: "source_read_settled" }
  });
  expect(parseLiveProgress(raw, "run")?.label).toBe("Получен статус чтения источника");
  expect(parseLiveProgress(raw, "foreign")).toBeNull();
  expect(parseLiveProgress(raw.replace("source_read_settled", "success"), "run")).toBeNull();
  expect(parseLiveProgress("{", "run")).toBeNull();
});
