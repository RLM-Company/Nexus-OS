import { describe, expect, it } from "vitest";
import { dialogueAddressHint } from "./dialogue-communication.js";

const user = (content: string) => ({ role: "user", content });
describe("dialogue address hints", () => {
  it("requires repeated unambiguous soft evidence", () => {
    expect(dialogueAddressHint([user("Ты можешь помочь?")])).toBe("");
    expect(
      dialogueAddressHint([user("Ты можешь помочь?"), user("Ты знаешь это?")])
    ).toContain("на «ты»");
    expect(
      dialogueAddressHint([user("Вы можете помочь?"), user("Вы знаете это?")])
    ).toContain("на «вы»");
    expect(
      dialogueAddressHint([
        user("Ты можешь помочь?"),
        user("Ты знаешь это?"),
        user("Вы можете помочь?")
      ])
    ).toBe("");
  });

  it("honors the latest explicit request within the recent conversation", () => {
    expect(
      dialogueAddressHint([user("Давай на ты"), user("Обращайся ко мне на вы.")])
    ).toContain("явно попросили обращаться на «вы»");
    expect(dialogueAddressHint([user("На вы"), user("Давай на ты")])).toContain(
      "явно попросили обращаться на «ты»"
    );
  });

  it("does not promote quoted, attached, assistant or multiline material", () => {
    expect(
      dialogueAddressHint([
        user("«Давай на ты»"),
        user("Пример:\nДавай на ты"),
        { ...user("На ты"), attachments: [{}] },
        { role: "assistant", content: "Давай на ты" },
        user("Ты можешьность")
      ])
    ).toBe("");
  });

  it("ignores stale turns and does not copy raw messages", () => {
    expect(
      dialogueAddressHint([user("Давай на ты"), ...Array.from({ length: 9 }, () => user("Ок"))])
    ).toBe("");
    const hint = dialogueAddressHint([
      user("Ты можешь найти private-fixture-123?"),
      user("Ты знаешь ответ?")
    ]);
    expect(hint).toContain("на «ты»");
    expect(hint).not.toContain("private-fixture-123");
  });
});
