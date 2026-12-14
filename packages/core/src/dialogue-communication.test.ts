import { describe, expect, it } from "vitest";
import {
  appendDialogueHint,
  DIALOGUE_ADAPTATION_OFF,
  DIALOGUE_ADDRESS_FIXED,
  DIALOGUE_FORMAT_FIXED,
  DIALOGUE_TONE_FIXED,
  dialogueAddressHint,
  dialogueContextHint,
  dialogueIntent
} from "./dialogue-communication.js";
import { estimateInputTokensUpperBound } from "./conversation-window.js";
import type { ModelMessage } from "@cosmora/contracts";

const user = (content: string) => ({ role: "user", content });
describe("dialogue address hints", () => {
  it("requires repeated unambiguous soft evidence", () => {
    expect(dialogueAddressHint([user("Ты можешь помочь?")])).toBe("");
    expect(dialogueAddressHint([user("Ты можешь помочь?"), user("Ты знаешь это?")])).toContain(
      "на «ты»"
    );
    expect(dialogueAddressHint([user("Вы можете помочь?"), user("Вы знаете это?")])).toContain(
      "на «вы»"
    );
    expect(
      dialogueAddressHint([
        user("Ты можешь помочь?"),
        user("Ты знаешь это?"),
        user("Вы можете помочь?")
      ])
    ).toBe("");
  });

  it("honors the latest explicit request within the recent conversation", () => {
    expect(dialogueAddressHint([user("Давай на ты"), user("Обращайся ко мне на вы.")])).toContain(
      "явно попросили обращаться на «вы»"
    );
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

describe("dynamic communication hints", () => {
  it.each([
    ["Привет!", "greeting"],
    ["Дальше", "continuation"],
    ["Нет, я про другое", "correction"],
    ["Напиши официальное письмо", "artifact"],
    ["Объясни правило", "explanation"],
    ["Сравни эти подходы", "analysis"],
    ["Спасибо!", "social"],
    ["Translate: hello", "general"],
    ["Пример: Привет!", "general"],
    ["Hello", "greeting"],
    ["Draft a report", "artifact"],
    ["Continue", "continuation"]
  ] as const)("classifies %s conservatively", (text, intent) => {
    expect(dialogueIntent(user(text))).toBe(intent);
  });

  it("uses different continuation guidance for project mode", () => {
    expect(dialogueContextHint([user("Дальше")], "chat")).toContain("не начинай заново");
    expect(dialogueContextHint([user("Дальше")], "project")).toContain("согласованный этап");
  });

  it("honors fixed settings while explicit current requests still win", () => {
    const history = [user("Ты можешь помочь?"), user("Ты знаешь это?")];
    expect(dialogueContextHint(history, "chat", DIALOGUE_ADAPTATION_OFF)).toBe("");
    expect(dialogueContextHint(history, "chat", DIALOGUE_ADDRESS_FIXED)).toBe("");
    expect(
      dialogueContextHint(
        [...history, user("Всегда обращайся ко мне на вы")],
        "chat",
        DIALOGUE_ADAPTATION_OFF
      )
    ).toContain("явно попросили обращаться на «вы»");
  });

  it("does not infer a writing style for an artifact from informal conversation", () => {
    const history = [user("Ну давай"), user("Слушай, что думаешь?")];
    expect(dialogueContextHint(history, "chat")).toContain("разговорный регистр");
    const artifact = dialogueContextHint([...history, user("Напиши письмо")], "chat");
    expect(artifact).toContain("жанр результата");
    expect(artifact).not.toContain("разговорный регистр");
  });

  it("uses repeated format requests, but not conflicting requests or fixed settings", () => {
    const history = [user("Отвечай кратко"), user("Отвечай кратко"), user("Что дальше?")];
    expect(dialogueContextHint(history, "chat")).toContain("краткие реплики");
    expect(dialogueContextHint(history, "chat", DIALOGUE_FORMAT_FIXED)).toBe("");
    expect(dialogueContextHint([...history, user("Отвечай подробно")], "chat")).toBe("");
    const informal = [user("Ну давай"), user("Слушай, что думаешь?")];
    expect(dialogueContextHint(informal, "chat", DIALOGUE_TONE_FIXED)).toBe("");
  });

  it("never displaces selected memory or history and caps optional overhead", () => {
    const messages: ModelMessage[] = [
      { role: "system", content: "system" },
      { role: "user", content: "private data" }
    ];
    const original = structuredClone(messages);
    const budget = estimateInputTokensUpperBound(messages);
    const hint = dialogueContextHint([user("Дальше")], "chat");
    expect(Buffer.byteLength(hint)).toBeLessThanOrEqual(700);
    appendDialogueHint(messages, hint, budget);
    expect(messages).toEqual(original);
    appendDialogueHint(messages, "x".repeat(701), budget + 1000);
    expect(messages).toEqual(original);
    appendDialogueHint(messages, hint, budget + 700);
    expect(messages[0]?.content).toContain("не начинай заново");
    expect(messages.slice(1)).toEqual(original.slice(1));
    expect(estimateInputTokensUpperBound(messages)).toBeLessThanOrEqual(budget + 700);
  });
});
