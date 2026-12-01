import { describe, expect, it } from "vitest";
import { createChatStreamReplay } from "./chat-stream-replay";

describe("chat observer reconnect", () => {
  it("discards duplicates and gaps rather than appending corrupt text", () => {
    const replay = createChatStreamReplay();
    expect(replay.accept("message", 2, "missing prefix")).toBeNull();
    expect(replay.accept("message", 0, "Начало")).toBe("Начало");
    expect(replay.accept("message", 0, "Начало")).toBeNull();
    expect(replay.accept("message", 2, "!")).toBeNull();
    expect(replay.accept("other", 0, "wrong reply")).toBeNull();
    expect(replay.accept("message", 1, " и конец")).toBe("Начало и конец");
    expect(replay.accept("message", 1, " и конец")).toBeNull();
  });

  it("restarts from the saved prefix without duplicating displayed text after reconnect", () => {
    const replay = createChatStreamReplay();
    expect(replay.accept("message", 0, "А")).toBe("А");
    expect(replay.accept("message", 1, "Б")).toBe("АБ");
    replay.reopen();
    expect(replay.accept("message", 0, "АБ")).toBe("АБ");
    expect(replay.accept("message", 1, "В")).toBe("АБВ");
  });
});
