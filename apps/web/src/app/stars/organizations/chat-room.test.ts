import { expect, it } from "vitest";
import type { OrganizationMessage, StarsOrganization } from "@cosmora/contracts";
import { roomMessages, workLink, type ChatRoom } from "./chat-room";
const org = { configuration: { assignments: [] } } as unknown as StarsOrganization;
function message(sequence: number, kind: string, ids: string[], author?: string) {
  return {
    sequence,
    target: { kind },
    author: author ? { kind: "agent", participant_id: author } : { kind: "owner" },
    recipients: ids.map((participant_id) => ({ participant_id }))
  } as unknown as OrganizationMessage;
}
const items = [
  message(1, "broadcast", ["a", "b"]),
  message(2, "direct", ["a"]),
  message(3, "group", ["a", "b"]),
  message(4, "direct", ["b"], "a"),
  message(5, "direct", ["a"], "b"),
  message(6, "group", ["a", "b", "c"]),
  message(7, "direct", ["c"], "a")
];
const seq = (room: ChatRoom) => roomMessages(items, room, org).map((m) => m.sequence);
it("isolates announcements", () => expect(seq({ kind: "all" })).toEqual([1]));
it("keeps peer exchanges out of personal chats", () =>
  expect(seq({ kind: "agent", id: "a" })).toEqual([2]));
it("shares both directions of a pair without larger groups", () => {
  for (const [from, to] of [
    ["a", "b"],
    ["b", "a"]
  ] as const)
    expect(seq({ kind: "pair", from, to })).toEqual([3, 4, 5]);
});

it("opens the work in the existing plan view and keeps both ids opaque", () => {
  expect(workLink("main#2", "id?a&b")).toBe("/?project=main%232&view=plan&work=id%3Fa%26b");
});
