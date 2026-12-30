import { randomUUID } from "node:crypto";
import { ProjectMembershipStore, StarsMissionStore } from "@cosmora/db";
import type { IdentityContext } from "@cosmora/contracts";
import Fastify from "fastify";
import { expect, it, onTestFinished, vi } from "vitest";
import { registerStarsMissionRoutes } from "../src/stars-mission-routes.js";
import { owner, post, starsWorkRuntime } from "./fixtures/stars-work-runtime.js";

for (const mode of [
  "success",
  "rename",
  "restore",
  "changed",
  "rollback",
  "chain",
  "reject",
  "revoke before acceptance",
  "revoke before continuation"
] as const)
  it("returns accepted manager results to a single isolated Work step: " + mode, async () => {
    let phase = 0;
    const real = await starsWorkRuntime(
      {
        baseUrl: "https://shop.example.com/v1",
        connectorId: "orders",
        document: JSON.stringify({ openapi: "3.0.3", paths: { "/orders": { get: {} } } })
      },
      (req) => {
        if (req.task_type === "manager_work_plan")
          return {
            summary: "Create report",
            instructions: "Prepare result",
            complexity: "simple",
            needs_critic: false,
            requires_external_actions: false
          };
        if (
          req.task_type === "manager_work_review" &&
          (mode === "chain" || mode === "reject") &&
          (phase === 5 || (mode === "reject" && phase === 6))
        )
          return { verdict: "FAIL", reason: "Correct missing totals" };
        if (req.task_type === "manager_work_review") return { verdict: "PASS", reason: "Checked" };
        return {
          files: [
            {
              name: "result.md",
              content:
                phase === 3
                  ? "manager-final-442"
                  : phase === 4
                    ? "work-finished-441"
                    : "intermediate-private-" + phase
            }
          ]
        };
      }
    );
    const { app, projA, coordinator, works, db, calls } = real;
    const mission = await real.createTeam({
      title: "Проверка",
      input: "input.md",
      criteria: "Полнота",
      tasks: ["Собрать итог", "Проверить данные", "Сверить строки"],
      methods: []
    })("test-return");
    const id = mission.state.execution.graph_id;
    const graph = () => coordinator.dag.get(id, owner, projA)!;
    const step = async (graphId: string) => {
      phase++;
      coordinator.dag.advance();
      const g = coordinator.dag.get(graphId, owner)!;
      const n = g.nodes.find((node) => node.status === "running");
      expect(n, g.execution?.reason ?? "missing step").toBeDefined();
      await coordinator.execute(n!.attempts.at(-1)!.work_id, owner);
      coordinator.dag.reconcileAll();
    };
    const editor = "editor-source";
    const membership = new ProjectMembershipStore(db.sqlite);
    // Each session resolves to one account. All three share the same stores,
    // real coordinator, membership records and uncompressed ZIP builder.
    const session = (account: string) => {
      const client = Fastify();
      registerStarsMissionRoutes({
        app: client,
        projects: real.projects,
        dag: coordinator.dag,
        membership,
        store: new StarsMissionStore(db.sqlite),
        identityFor: () =>
          ({
            owner_id: account,
            actor_id: account,
            actor_kind: "owner",
            session_id: account + "-test",
            assurance: "local",
            authenticated_at: "2026-11-28T00:00:00.000Z"
          }) as IdentityContext
      });
      onTestFinished(async () => {
        await client.close();
      });
      return client;
    };
    if (mode.startsWith("revoke")) {
      const current = (await app.inject(mission.base)).json<{ id: string; version: number }>();
      const sharing = await post(app, mission.base + "/project-sharing", {
        enabled: true,
        expected_version: current.version
      });
      expect(sharing.statusCode, sharing.body).toBe(200);
      membership.invite(projA, owner, { account_id: editor, role: "editor" });
      membership.accept(projA, editor);
      const before = graph();
      const worker = before.nodes.find((n) => n.depends_on.length === 0)!;
      const messageId = randomUUID();
      const message = await post(session(editor), mission.base + "/node-messages", {
        node_id: worker.id,
        graph_version: before.version,
        client_request_id: messageId,
        text: "Include tax"
      });
      expect(message.statusCode, message.body).toBe(201);
      const applied = await post(session(owner), mission.base + "/execution/apply-message", {
        expected_version: before.version,
        message_id: messageId,
        author_id: editor
      });
      expect(applied.statusCode, applied.body).toBe(200);
      expect(graph().nodes.find((n) => n.id === worker.id)?.stars_input_grants).toHaveLength(1);
    }
    coordinator.dag.control(id, owner, {
      version: graph().version,
      action: "run_plan",
      acknowledge_cost: true,
      max_model_requests: 9
    });
    for (let i = 0; i < 3; i++) await step(id);
    const endpoint = mission.base + "/execution/continue-work";
    const input = {
      accepted_sha256: "0".repeat(64),
      goal: "Подготовить сводку",
      acknowledge_cost: true
    };
    expect((await post(app, endpoint, input)).statusCode).toBe(409);
    if (mode === "revoke before acceptance") {
      membership.revoke(projA, owner, editor);
      const invalid = await post(app, mission.base + "/execution/accept", {
        expected_version: graph().version
      });
      expect(invalid.statusCode).toBe(409);
      expect(invalid.json()).toEqual({ error: "STARS_MESSAGE_ACCESS_REVOKED" });
      expect((await app.inject(mission.base)).json()).not.toHaveProperty("execution_acceptance");
      return;
    }
    const accepted = await post(app, mission.base + "/execution/accept", {
      expected_version: graph().version
    });
    expect(accepted.statusCode, accepted.body).toBe(200);
    expect((await post(app, endpoint, input)).statusCode).toBe(409);
    input.accepted_sha256 = accepted.json<{
      execution_acceptance: { sha256: string };
    }>().execution_acceptance.sha256;
    expect((await post(app, endpoint, { ...input, acknowledge_cost: false })).statusCode).toBe(400);
    expect((await post(app, endpoint, { ...input, goal: "  " })).statusCode).toBe(400);
    const count = () => works.dag.list(projA, owner).length;
    const initial = count(),
      before = calls.length;
    const rename = () =>
      coordinator.dag.rename(id, owner, {
        expected_version: graph().version,
        title: "Уточнённое имя плана"
      });
    const confirm = (expected_version = graph().version) =>
      post(app, mission.base + "/execution/accept", { expected_version });
    if (mode === "rename" || mode === "restore") {
      const firstVersion = graph().version;
      if (mode === "rename") rename();
      else {
        coordinator.dag.archive(id, owner, { expected_version: firstVersion, archived: true });
        expect((await confirm()).statusCode).toBe(409);
        expect((await app.inject(mission.base)).json()).toMatchObject({
          execution_status: { result_blocker: "archived" }
        });
        coordinator.dag.archive(id, owner, { expected_version: graph().version, archived: false });
      }
      const stale = await post(app, endpoint, input);
      expect(stale.statusCode).toBe(409);
      expect(stale.json()).toEqual({ error: "STALE_DAG" });
      expect((await confirm(graph().version + 1)).statusCode).toBe(409);
      const verified = coordinator.dag.results(id, owner);
      const alternate = vi.spyOn(coordinator.dag, "results").mockReturnValueOnce({
        ...verified,
        files: verified.files.map((file) => ({ ...file, name: "replacement.md" }))
      });
      try {
        expect((await confirm()).json()).toEqual({ error: "STARS_WORK_FILES_CHANGED" });
      } finally {
        alternate.mockRestore();
      }
      const updated = await confirm();
      expect(updated.statusCode, updated.body).toBe(200);
      const receipt = updated.json<{ version: number; execution_acceptance: unknown }>();
      expect(receipt.execution_acceptance).toMatchObject({
        graph_version: graph().version,
        sha256: input.accepted_sha256,
        accepted_by: owner
      });
      expect((await confirm()).json()).toMatchObject({ version: receipt.version });
      expect((await confirm(firstVersion)).statusCode).toBe(409);
      expect(count()).toBe(initial);
      expect(calls).toHaveLength(before);
    }
    if (mode === "revoke before continuation") {
      const account = "other-viewer";
      membership.invite(projA, owner, { account_id: account, role: "viewer" });
      membership.accept(projA, account);
      const viewer = session(account);
      const archive = (nodeId?: string) =>
        viewer.inject(
          mission.base +
            "/project-results.zip" +
            (nodeId ? "?node_id=" + encodeURIComponent(nodeId) : "")
        );
      const full = await archive();
      expect(full.statusCode).toBe(200);
      expect(full.rawPayload.readUInt32LE(0)).toBe(0x04034b50);
      expect(full.rawPayload.includes("manager-final-442")).toBe(true);
      const steps = graph().nodes;
      const direct = steps.find((n) => n.stars_input_grants?.length)!;
      const manager = steps.find((n) => n.depends_on.length)!;
      const independent = steps.find((n) => !n.depends_on.length && n.id !== direct.id)!;
      const original = await archive(independent.id);
      expect(original.statusCode).toBe(200);
      const visible = await viewer.inject(mission.base);
      expect(visible.body).toContain("Include tax");
      expect(visible.body).toContain(input.accepted_sha256);
      membership.revoke(projA, owner, editor);
      const redacted = await viewer.inject(mission.base);
      expect(redacted.statusCode).toBe(200);
      expect(redacted.body).not.toContain("Include tax");
      expect(redacted.body).not.toContain(input.accepted_sha256);
      for (const node of [direct, manager]) {
        expect(redacted.body).not.toContain(node.artifacts[0]!.id);
        expect((await archive(node.id)).statusCode).toBe(409);
      }
      expect((await archive()).statusCode).toBe(409);
      const remaining = await archive(independent.id);
      expect(remaining.statusCode).toBe(200);
      expect(remaining.rawPayload).toEqual(original.rawPayload);
      expect(remaining.rawPayload.includes("manager-final-442")).toBe(false);
      expect(remaining.rawPayload.includes("Include tax")).toBe(false);
      const denied = await post(app, endpoint, input);
      expect(denied.statusCode, denied.body).toBe(409);
      expect(denied.json()).toEqual({ error: "STARS_MESSAGE_ACCESS_REVOKED" });
      rename();
      expect((await confirm()).json()).toEqual({ error: "STARS_MESSAGE_ACCESS_REVOKED" });
      expect(count()).toBe(initial);
      expect(calls).toHaveLength(before);
      expect((await app.inject(mission.base)).json()).not.toHaveProperty("work_continuation");
      return;
    }
    if (mode === "changed") {
      const artifact = graph().nodes.find((n) => n.depends_on.length)!.artifacts[0]!;
      db.sqlite
        .prepare("UPDATE work_artifact_versions SET content=? WHERE id=?")
        .run("bad", artifact.id);
      expect((await post(app, endpoint, input)).statusCode).toBe(409);
      rename();
      expect((await confirm()).statusCode).toBe(409);
      expect((await post(app, endpoint, input)).statusCode).toBe(409);
      expect(count()).toBe(initial);
      expect(calls).toHaveLength(before);
      return;
    }
    if (mode === "rollback") {
      db.sqlite.exec(
        "CREATE TRIGGER reject_receipt BEFORE UPDATE ON stars_missions BEGIN SELECT RAISE(ABORT,'test rollback'); END"
      );
      expect((await post(app, endpoint, input)).statusCode).toBe(500);
      expect(count()).toBe(initial);
      expect(calls).toHaveLength(before);
      return;
    }
    if (mode === "chain" || mode === "reject") {
      const chain = {
        ...input,
        steps: ["Сверить суммы", "Собрать отчёт"],
        auto_repair: true,
        max_model_requests: 12
      };
      expect((await post(app, endpoint, { ...chain, max_model_requests: 9 })).statusCode).toBe(400);
      expect(
        (await post(app, endpoint, { ...chain, steps: [" "], max_model_requests: 9 })).statusCode
      ).toBe(400);
      expect(
        (
          await post(app, endpoint, {
            ...chain,
            steps: Array(5).fill("Лишний шаг"),
            max_model_requests: 21
          })
        ).statusCode
      ).toBe(400);
      expect(count()).toBe(initial);
      const reply = await post(app, endpoint, chain);
      expect(reply.statusCode, reply.body).toBe(200);
      const next = reply.json<{ work_continuation: { graph_id: string } }>().work_continuation
        .graph_id;
      expect(
        (await post(app, endpoint, { ...chain, steps: ["Другое", "Собрать отчёт"] })).statusCode
      ).toBe(409);
      const replay = await post(app, endpoint, chain);
      expect(replay.statusCode).toBe(200);
      expect(
        replay.json<{ work_continuation: { graph_id: string } }>().work_continuation.graph_id
      ).toBe(next);
      expect(count()).toBe(initial + 1);
      const state = () => coordinator.dag.get(next, owner)!;
      await step(next);
      await step(next);
      expect(JSON.stringify(calls.slice(before + 3))).toContain("work-finished-441");
      await step(next);
      expect(JSON.stringify(calls.slice(before + 6))).toContain("Correct missing totals");
      if (mode === "chain") await step(next);
      coordinator.dag.advance();
      expect(state().nodes.map((n) => n.attempts.length)).toEqual([1, 2, mode === "chain" ? 1 : 0]);
      expect(state().execution?.status).toBe(mode === "chain" ? "completed" : "failed");
      expect(calls.length - before).toBeLessThanOrEqual(12);
      return;
    }
    const [a, b] = await Promise.all([post(app, endpoint, input), post(app, endpoint, input)]);
    expect(a.statusCode, a.body).toBe(200);
    expect(b.statusCode, b.body).toBe(200);
    const next = a.json<{ work_continuation: { graph_id: string } }>().work_continuation.graph_id;
    expect(b.json<unknown>()).toMatchObject({ work_continuation: { graph_id: next } });
    expect((await post(app, endpoint, { ...input, goal: "Изменено" })).statusCode).toBe(409);
    expect(count()).toBe(initial + 1);
    expect(calls).toHaveLength(before);
    if (mode === "success") {
      rename();
      expect((await confirm()).json()).toEqual({ error: "STARS_RESULT_ALREADY_ACCEPTED" });
    }
    await step(next);
    const messages = JSON.stringify(calls.slice(before));
    expect(messages).toContain("manager-final-442");
    expect(messages).not.toContain("intermediate-private-");
    expect(messages).not.toContain("project-only-condition");
    expect(coordinator.dag.results(next, owner).files[0]?.content).toBe("work-finished-441");
    expect((await post(app, endpoint, input)).statusCode).toBe(200);
    expect(count()).toBe(initial + 1);
  });
