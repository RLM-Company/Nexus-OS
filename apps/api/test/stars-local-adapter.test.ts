import { describe, expect, it } from "vitest";
import type { IdentityContext } from "@cosmora/contracts";
import {
  bindStarsLocalTask,
  createStarsDeviceExecutor,
  starsKoscodeTask,
  verifyStarsLocalReceipt,
  type StarsDeviceBridge,
  type StarsMissionNode
} from "../src/stars-local-adapter.js";
import { StarsLocalRuntimeError, starsMissionDigest } from "../src/stars-local-runtime.js";

const identity: IdentityContext = {
  owner_id: "owner-1",
  actor_id: "owner-1",
  actor_kind: "owner",
  assurance: "single_factor"
} as IdentityContext;

const node: StarsMissionNode = {
  mission_id: "mission-1",
  node_id: "node-1",
  agent_id: "executor-a",
  goal: "Open the approved status page and record the text",
  version: 3,
  owner_id: "owner-1",
  project_id: "project-1",
  kind: "browser"
};

const observation = {
  observation_hash: "a".repeat(64),
  observed_at: new Date().toISOString(),
  source: "desktop-bridge" as const,
  summary: "same-origin page not yet opened"
};

const task = (overrides: Partial<Parameters<typeof bindStarsLocalTask>[1]> = {}) => ({
  node,
  client_request_id: "11111111-1111-4111-8111-111111111111",
  action: { kind: "browser_open", url: "https://example.test/status" },
  observation,
  ...overrides
});

const resolveNode = (value: StarsMissionNode | null) => () => Promise.resolve(value);

describe("Stars desktop integration seam", () => {
  it("binds a task to the server-owned mission node digest", async () => {
    const bound = await bindStarsLocalTask(identity, task(), resolveNode(node));
    expect(bound.mission_digest).toBe(
      starsMissionDigest({
        mission_id: node.mission_id,
        node_id: node.node_id,
        agent_id: node.agent_id,
        goal: node.goal
      })
    );
    expect(bound.expected_holder).toBeUndefined();
    expect(bound.request_id).toBe("11111111-1111-4111-8111-111111111111");
  });

  it("refuses a foreign owner, changed goal or stale version", async () => {
    await expect(
      bindStarsLocalTask({ ...identity, owner_id: "other" }, task(), resolveNode(node))
    ).rejects.toMatchObject({ code: "STARS_NODE_NOT_FOUND" });
    await expect(
      bindStarsLocalTask(
        identity,
        task({ node: { ...node, goal: "other goal" } }),
        resolveNode(node)
      )
    ).rejects.toMatchObject({ code: "STARS_NODE_NOT_FOUND" });
    await expect(
      bindStarsLocalTask(identity, task({ node: { ...node, version: 2 } }), resolveNode(node))
    ).rejects.toMatchObject({ code: "STARS_NODE_NOT_FOUND" });
    await expect(bindStarsLocalTask(identity, task(), resolveNode(null))).rejects.toMatchObject({
      code: "STARS_NODE_NOT_FOUND"
    });
  });

  it("runs a real-bridge browser action and returns verified evidence", async () => {
    const seen: string[] = [];
    const bridge: StarsDeviceBridge = {
      mode: "real",
      async open(input) {
        await Promise.resolve();
        seen.push(input.node.node_id);
        return {
          session_id: "session-1",
          client_secret: "do-not-log-me",
          observation: {
            observation_hash: "a".repeat(64),
            observed_at: observation.observed_at,
            source: "desktop-bridge",
            summary: "fresh page observation"
          }
        };
      },
      async execute(input) {
        await Promise.resolve();
        seen.push(input.request.mission_digest);
        return {
          status: "executed" as const,
          evidence: {
            goal_verified: true,
            action_kind: String(input.request.action.kind),
            session: input.session_id,
            source: "desktop-bridge"
          }
        };
      },
      async revoke() {
        await Promise.resolve();
        seen.push("revoked");
      }
    };
    const bound = await bindStarsLocalTask(identity, task(), resolveNode(node));
    const handle = createStarsDeviceExecutor(bridge, identity, node, "task-hash");
    const sessionId = await handle.open();
    expect(sessionId).toBe("session-1");
    const result = await handle.executor.execute(bound, {
      request_id: bound.request_id!,
      holder: "stars-agent:node-1:executor-a",
      generation: 1,
      mission_id: node.mission_id,
      node_id: node.node_id,
      agent_id: node.agent_id,
      mission_digest: bound.mission_digest,
      observation_hash: bound.observation.observation_hash,
      action_hash: "hash"
    });
    const receipt = {
      ...bound,
      request_id: bound.request_id!,
      holder: "stars-agent:node-1:executor-a",
      generation: 1,
      observation_hash: bound.observation.observation_hash,
      action_hash: "hash",
      status: "executed" as const,
      evidence: result.evidence,
      at: new Date().toISOString()
    };
    expect(verifyStarsLocalReceipt(receipt, node, bound.request_id!)).toEqual({
      accepted: true,
      reason: "STARS_LOCAL_RESULT_ACCEPTED"
    });
    expect(JSON.stringify(receipt)).not.toContain("do-not-log-me");
    await handle.revoke();
    expect(seen).toContain("revoked");
  });

  it("rejects a stale or unverified device result", () => {
    const base = {
      request_id: "11111111-1111-4111-8111-111111111111",
      holder: "stars-agent:node-1:executor-a",
      generation: 1,
      mission_id: node.mission_id,
      node_id: node.node_id,
      agent_id: node.agent_id,
      mission_digest: starsMissionDigest({ ...node }),
      observation_hash: "a".repeat(64),
      action_hash: "hash",
      at: new Date().toISOString()
    };
    expect(
      verifyStarsLocalReceipt(
        { ...base, status: "executed", evidence: { goal_verified: false } },
        node,
        base.request_id
      ).reason
    ).toBe("STARS_GOAL_NOT_VERIFIED");
    expect(
      verifyStarsLocalReceipt(
        { ...base, status: "uncertain", evidence: null },
        node,
        base.request_id
      ).reason
    ).toBe("STARS_RESULT_NOT_VERIFIED");
    expect(
      verifyStarsLocalReceipt(
        { ...base, status: "executed", evidence: { goal_verified: true } },
        { ...node, version: 4 },
        "different-request-id"
      ).reason
    ).toBe("STARS_REQUEST_MISMATCH");
  });

  it("builds a stable Koscode task with Stars provenance", () => {
    const codeNode = { ...node, kind: "koscode" as const };
    const first = starsKoscodeTask(codeNode);
    expect(first).toEqual(starsKoscodeTask(codeNode));
    expect(first.client_request_id).toMatch(
      /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/u
    );
    expect(first.provenance).toMatchObject({ mission_id: node.mission_id, node_id: node.node_id });
    expect(() => starsKoscodeTask(node)).toThrow(StarsLocalRuntimeError);
  });
});
