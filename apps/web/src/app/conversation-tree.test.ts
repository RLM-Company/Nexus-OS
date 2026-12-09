import { expect, it } from "vitest";
import type { ChatBranchList } from "@cosmora/contracts";
import { conversationTree } from "./conversation-tree";

it("orders nested branches by actual parent and retains orphaned or cyclic versions", () => {
  const item = (chat_id: string, parent_chat_id?: string): ChatBranchList["items"][number] => ({
    chat_id,
    title: chat_id,
    kind: "edit",
    created_at: "2026-12-09T00:00:00Z",
    ...(parent_chat_id ? { parent_chat_id } : {})
  });
  const result = conversationTree({
    root_chat_id: "a",
    items: [
      item("a"),
      item("b", "a"),
      item("d", "a"),
      item("c", "b"),
      item("e", "missing"),
      item("f", "g"),
      item("g", "f")
    ]
  });
  expect(result.map(({ item, depth }) => [item.chat_id, depth])).toEqual([
    ["a", 0],
    ["b", 1],
    ["c", 2],
    ["d", 1],
    ["e", 0],
    ["f", 0],
    ["g", 1]
  ]);
});
