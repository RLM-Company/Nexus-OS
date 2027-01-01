import { describe, expect, it } from "vitest";
import {
  StarsLocalRuntime,
  StarsLocalRuntimeError,
  fixtureStarsExecutor,
  starsMissionDigest,
  unavailableStarsExecutor,
  type StarsActionExecutor,
  type StarsActionRequest
} from "../src/stars-local-runtime.js";

const now = Date.parse("2026-12-08T10:00:00.000Z");
const goal = "Open the approved page and read the status";
const digest = starsMissionDigest({
  mission_id: "mission-1",
  node_id: "node-1",
  agent_id: "executor-a",
  goal
});

function request(overrides: Partial<StarsActionRequest> = {}): StarsActionRequest {
  return {
    mission_id: "mission-1",
    node_id: "node-1",
    agent_id: "executor-a",
    kind: "browser",
    action: { kind: "browser_open", url: "https://example.test/status" },
    mission_digest: digest,
    observation: {
      observation_hash: "a".repeat(64),
      observed_at: new Date(now).toISOString(),
      source: "fixture",
      summary: "approved page not yet opened"
    },
    request_id: "req-1",
    ...overrides
  };
}

function runtime(executor: StarsActionExecutor = fixtureStarsExecutor) {
  return new StarsLocalRuntime(executor, () => now);
}

describe("Stars local runtime — provenance, lease and recovery", () => {
  it("binds an action to a Stars mission node and agent digest", async () => {
    const rt = runtime();
    const receipt = await rt.enqueue(request(), digest);
    expect(receipt.mission_id).toBe("mission-1");
    expect(receipt.node_id).toBe("node-1");
    expect(receipt.agent_id).toBe("executor-a");
    expect(receipt.mission_digest).toBe(digest);
    expect(receipt.holder).toBe("stars-agent:node-1:executor-a");
    expect(receipt.status).toBe("executed");
    expect(receipt.evidence).toMatchObject({ fixture: true, goal_verified: false });
    expect(JSON.stringify(receipt)).not.toMatch(/client_secret|access_token/);
  });

  it("refuses a manual digest, stale observation and foreign holder", () => {
    const rt = runtime();
    expect(() => rt.enqueue(request(), "manual-digest")).toThrow("STARS_MISSION_DIGEST_MISMATCH");
    expect(() =>
      rt.enqueue(
        request({
          observation: {
            observation_hash: "b".repeat(64),
            observed_at: new Date(now - 200_000).toISOString(),
            source: "fixture",
            summary: "old"
          }
        }),
        digest
      )
    ).toThrow("STARS_OBSERVATION_STALE");
    expect(() => rt.enqueue(request({ expected_holder: "developer-manual" }), digest)).toThrow(
      "STARS_HOLDER_MISMATCH"
    );
  });

  it("serializes two agents on one device and transfers the cursor with a generation", async () => {
    const order: string[] = [];
    const slow: StarsActionExecutor = {
      mode: "real",
      async execute(req, base) {
        order.push(req.agent_id);
        await new Promise((resolve) => setTimeout(resolve, 10));
        return {
          status: "executed",
          evidence: { holder: base.holder, generation: base.generation }
        };
      }
    };
    const rt = runtime(slow);
    const digestB = starsMissionDigest({
      mission_id: "mission-1",
      node_id: "node-2",
      agent_id: "executor-b",
      goal
    });
    const first = rt.enqueue(request(), digest);
    const second = rt.enqueue(
      request({
        node_id: "node-2",
        agent_id: "executor-b",
        mission_digest: digestB,
        request_id: "req-2",
        action: { kind: "open_app", app: "notepad" }
      }),
      digestB
    );
    const transfer = rt.transfer("stars-agent:node-2:executor-b", "stars-agent:node-1:executor-a");
    const [a, b] = await Promise.all([first, second]);
    expect(order).toEqual(["executor-a", "executor-b"]);
    expect(a.holder).toBe("stars-agent:node-1:executor-a");
    expect(b.holder).toBe("stars-agent:node-2:executor-b");
    expect(b.generation).toBe(transfer.generation);
    expect(rt.state().holder).toBeNull();
  });

  it("revokes queued and active actions without duplicating an external effect", async () => {
    let executions = 0;
    const slow: StarsActionExecutor = {
      mode: "real",
      async execute() {
        executions += 1;
        await new Promise((resolve) => setTimeout(resolve, 20));
        return { status: "executed", evidence: { done: true } };
      }
    };
    const rt = runtime(slow);
    const active = rt.enqueue(request(), digest);
    const queued = rt.enqueue(request({ request_id: "req-2" }), digest);
    const revoke = rt.revoke("stars-agent:node-1:executor-a");
    expect(revoke.cancelled).toBe(2);
    const [a, b] = await Promise.all([active, queued]);
    expect(a.status).toBe("uncertain");
    expect(b.status).toBe("cancelled");
    expect(executions).toBe(1);
    expect(rt.state().generation).toBe(revoke.generation);
  });

  it("keeps a lost response uncertain and replays the same receipt on retry", async () => {
    let attempts = 0;
    const flaky: StarsActionExecutor = {
      mode: "real",
      execute() {
        attempts += 1;
        if (attempts === 1)
          return Promise.reject(new StarsLocalRuntimeError("STARS_EXECUTOR_LOST", 503));
        return Promise.resolve({ status: "executed" as const, evidence: { done: true } });
      }
    };
    const rt = runtime(flaky);
    const first = await rt.enqueue(request(), digest);
    expect(first.status).toBe("uncertain");
    const replay = await rt.enqueue(request(), digest);
    expect(replay.status).toBe("uncertain");
    expect(attempts).toBe(1);
  });

  it("returns a rejected receipt when no real executor is assigned", async () => {
    const rt = runtime(unavailableStarsExecutor());
    const receipt = await rt.enqueue(request(), digest);
    expect(receipt.status).toBe("rejected");
    expect(receipt.error).toBe("STARS_EXECUTOR_UNAVAILABLE");
  });

  it("keeps independent non-native holders parallel", async () => {
    let concurrent = 0;
    let peak = 0;
    const parallel: StarsActionExecutor = {
      mode: "real",
      async execute() {
        concurrent += 1;
        peak = Math.max(peak, concurrent);
        await new Promise((resolve) => setTimeout(resolve, 10));
        concurrent -= 1;
        return { status: "executed", evidence: {} };
      }
    };
    const rt = runtime(parallel);
    const digestB = starsMissionDigest({
      mission_id: "mission-1",
      node_id: "node-2",
      agent_id: "executor-b",
      goal
    });
    await Promise.all([
      rt.enqueue(request(), digest),
      rt.enqueue(
        request({
          node_id: "node-2",
          agent_id: "executor-b",
          mission_digest: digestB,
          request_id: "req-2",
          action: { kind: "browser_read", tab_id: "tab-b" }
        }),
        digestB
      )
    ]);
    expect(peak).toBe(2);
  });
});

it("fences an in-flight native action, preserves uncertainty and drains before the next holder", async () => {
  const calls: string[] = [];
  const releases: Array<() => void> = [];
  const rt = runtime({
    mode: "real",
    async execute(req) {
      calls.push(req.request_id!);
      await new Promise<void>((resolve) => releases.push(resolve));
      return { status: "executed", evidence: { goal_verified: true } };
    }
  });
  const first = request({ action: { kind: "open_app", app: "notepad" } });
  const started = rt.enqueue(first, digest);
  expect(() => rt.enqueue(first, digest)).toThrow("STARS_REQUEST_IN_FLIGHT");
  rt.revoke("stars-agent:node-1:executor-a");
  const uncertain = await started;
  expect(uncertain.status).toBe("uncertain");
  expect(await rt.enqueue(first, digest)).toEqual(uncertain);
  const next = rt.enqueue({ ...first, request_id: "req-next" }, digest);
  expect(calls).toEqual(["req-1"]);
  releases[0]!();
  await Promise.resolve();
  await Promise.resolve();
  expect(calls).toEqual(["req-1", "req-next"]);
  expect(await rt.enqueue(first, digest)).toEqual(uncertain);
  releases[1]!();
  expect((await next).status).toBe("executed");
});

it("never upgrades an executor's uncertain outcome into success", async () => {
  const rt = runtime({
    mode: "real",
    execute: () => Promise.resolve({ status: "uncertain", evidence: { goal_verified: true } })
  });
  expect(await rt.enqueue(request(), digest)).toMatchObject({
    status: "uncertain",
    evidence: null
  });
});

it("isolates a challenged node, discards queued writes and requires a fresh read after owner confirmation", async () => {
  const calls: string[] = [];
  const rt = runtime({
    mode: "fixture",
    execute(r) {
      calls.push(r.request_id!);
      if (r.request_id === "req-1") return Promise.reject(Error("BROWSER_HUMAN_REQUIRED"));
      return Promise.resolve({ status: "executed" as const, evidence: {} });
    }
  });
  const read = { kind: "browser_read_text", offset_utf16: 0, expected_version: null };
  const blocked = rt.enqueue(request({ action: read }), digest);
  const stale = rt.enqueue(
    request({ request_id: "queued", action: { kind: "browser_click", ref: "ref1" } }),
    digest
  );
  const other = rt.enqueue(
    request({ request_id: "independent", node_id: "node-2", agent_id: "executor-b", action: read }),
    digest
  );
  expect((await blocked).error).toBe("BROWSER_HUMAN_REQUIRED");
  expect((await stale).status).toBe("cancelled");
  expect((await other).status).toBe("executed");
  expect(rt.state().awaiting_user).toEqual(["req-1"]);
  expect(() => rt.enqueue(request({ request_id: "retry" }), digest)).toThrow(
    "STARS_HUMAN_REQUIRED"
  );
  expect(() =>
    rt.resumeRead("req-1", request({ request_id: "retry", action: read }), digest)
  ).toThrow("STARS_HUMAN_REQUIRED");
  const next = request({
    request_id: "fresh",
    action: read,
    observation: {
      ...request().observation,
      observation_hash: "b".repeat(64),
      observed_at: new Date(now + 1).toISOString()
    }
  });
  expect(() =>
    rt.resumeRead("req-1", { ...next, action: { kind: "browser_click" } }, digest)
  ).toThrow("STARS_HUMAN_REQUIRED");
  expect((await rt.resumeRead("req-1", next, digest)).status).toBe("executed");
  expect(rt.state().awaiting_user).toEqual([]);
  expect(calls).toEqual(["req-1", "independent", "fresh"]);
});

it("reserves the next device slot for the named successor while the old transport drains", async () => {
  const order: string[] = [];
  let release!: () => void;
  const rt = runtime({
    mode: "fixture",
    async execute(req) {
      order.push(req.agent_id);
      if (req.agent_id === "executor-a")
        await new Promise<void>((resolve) => {
          release = resolve;
        });
      return { status: "executed", evidence: {} };
    }
  });
  const enqueue = (agent_id: string) =>
    rt.enqueue(
      request({
        agent_id,
        request_id: agent_id,
        kind: "computer",
        action: { kind: "open_app", app: "notepad" }
      }),
      digest
    );
  const old = enqueue("executor-a");
  const other = enqueue("executor-c");
  const next = enqueue("executor-b");
  rt.transfer("stars-agent:node-1:executor-b");
  expect((await old).status).toBe("uncertain");
  expect(order).toEqual(["executor-a"]);
  release();
  await Promise.all([next, other]);
  expect(order).toEqual(["executor-a", "executor-b", "executor-c"]);
});

it("checks observation age again after waiting for a device", async () => {
  let time = now;
  const calls: string[] = [];
  let release!: () => void;
  const rt = new StarsLocalRuntime(
    {
      mode: "fixture",
      async execute(req) {
        calls.push(req.request_id!);
        if (calls.length === 1)
          await new Promise<void>((resolve) => {
            release = resolve;
          });
        return { status: "executed", evidence: {} };
      }
    },
    () => time
  );
  const first = rt.enqueue(request(), digest);
  const queued = rt.enqueue(request({ request_id: "queued" }), digest);
  time += 121000;
  release();
  await first;
  expect(await queued).toMatchObject({ status: "rejected", error: "STARS_OBSERVATION_STALE" });
  expect(calls).toEqual(["req-1"]);
});
