import { describe, expect, it } from "vitest";
import {
  assertMessageRequestOwnership,
  authorizeMessageApply,
  StarsDeliveryError
} from "../src/stars-message-delivery.js";

const actor = (
  owner_id: string,
  actor_id: string,
  actor_kind: "owner" | "editor" | "service" | "viewer"
) => ({
  owner_id,
  actor_id,
  actor_kind
});
const message = { id: "m-1", author_id: "agent-a", node_id: "n1", text: "do it" };

describe("Stars message delivery guard", () => {
  it("lets an author apply their own stored message", () => {
    expect(
      authorizeMessageApply({
        actor: actor("owner-a", "agent-a", "service"),
        message,
        missionOwnerId: "owner-a",
        allowedAgentIds: ["agent-a"]
      })
    ).toBe(message);
  });

  it("lets the mission owner apply a managed agent's message", () => {
    expect(
      authorizeMessageApply({
        actor: actor("owner-a", "owner-a", "owner"),
        message,
        missionOwnerId: "owner-a",
        allowedAgentIds: ["agent-a"]
      })
    ).toBe(message);
  });

  it("refuses a supplied author_id from another owner or editor", () => {
    for (const candidate of [
      actor("owner-b", "owner-b", "owner"),
      actor("owner-a", "editor-b", "editor"),
      actor("owner-a", "agent-b", "service")
    ]) {
      expect(() =>
        authorizeMessageApply({
          actor: candidate,
          message,
          missionOwnerId: "owner-a",
          allowedAgentIds: ["agent-a"]
        })
      ).toThrow(StarsDeliveryError);
    }
  });

  it("rejects a malformed message and a reused request id by another author", () => {
    expect(() =>
      authorizeMessageApply({
        actor: actor("owner-a", "owner-a", "owner"),
        message: null,
        missionOwnerId: "owner-a",
        allowedAgentIds: []
      })
    ).toThrow("INVALID_MESSAGE");
    expect(() =>
      assertMessageRequestOwnership({
        requestId: "m-1",
        authorId: "agent-b",
        previous: message
      })
    ).toThrow("CROSS_DELIVERY");
    expect(() =>
      assertMessageRequestOwnership({ requestId: "m-1", authorId: "agent-a", previous: message })
    ).not.toThrow();
  });
});
