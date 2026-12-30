import { createHash, randomBytes } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, it } from "vitest";
import { tickStarsAutomation } from "../src/stars-automation-ticker.js";
import { StarsMissionStore, type PolicyStore } from "@cosmora/db";
import { parseOrder, reviewStock, orderCsv, orderWorkBrief } from "@cosmora/core/order-review";
import { owner, post, starsWorkRuntime } from "./fixtures/stars-work-runtime.js";
import { CustomConnectorGrantStore } from "../src/integrations/custom-connector-grant-store.js";
import { CustomCredentialCipher } from "../src/integrations/custom-connector-credentials.js";
import { CustomConnectorHandoff } from "../src/integrations/custom-connector-handoff.js";
import { CustomConnectorExecution } from "../src/integrations/custom-connector-execution.js";
import { OrderInbox } from "../src/integrations/custom-connector-orders.js";

const source = {
  connectorId: "orders",
  baseUrl: "https://shop.example.com/v1",
  document: JSON.stringify({
    openapi: "3.0.3",
    paths: {
      "/orders/{id}": {
        parameters: [{ name: "id", in: "path", required: true, schema: { type: "string" } }],
        get: {},
        patch: {
          requestBody: {
            required: true,
            content: {
              "application/json": {
                schema: {
                  type: "object",
                  additionalProperties: false,
                  required: ["status"],
                  properties: { status: { type: "string" } }
                }
              }
            }
          }
        }
      }
    }
  })
};
const example = {
  order_id: "K-185",
  currency: "RUB",
  items: [
    { sku: "MK-1", quantity: 2, unit_price_kopecks: 27000 },
    { sku: "MK-3", quantity: 1, unit_price_kopecks: 35200 }
  ]
};
const stock = "MK-1;2\nMK-3;0";
const tasks: [string, string, string] = [
  "Свести сверку заказа",
  "Сверить арифметику",
  "Сверить наличие"
];
function orderApprovals(policy: PolicyStore) {
  const approvals: string[] = [];
  const approve = (result: unknown) => {
    expect(result).toMatchObject({ status: "WAITING_CONFIRMATION" });
    const { confirmation_id } = result as { confirmation_id: string };
    const challenge = policy.getConfirmation(confirmation_id)!;
    expect(
      policy.decideConfirmation({
        confirmationId: confirmation_id,
        challengeNonce: challenge.challenge_nonce,
        decision: "approve",
        decidedBy: owner,
        approvalMethod: "session",
        decidedAt: new Date().toISOString()
      }).status
    ).toBe("APPROVED");
    approvals.push(confirmation_id);
  };
  return { approve, approvals };
}

const sendScript = new URL("../../../scripts/send-connector-order.mjs", import.meta.url).href;
type Sender = (
  order: { receiver: string; source: string; secret: string; filename: string; bytes: Buffer },
  transport: (
    url: string,
    init: { headers: Record<string, string>; body: string }
  ) => Promise<Response>
) => Promise<{ delivery_id: string; sha256: string; received: number }>;

async function signedUpload(inbox: OrderInbox, feed: { feed_id: string; secret: string }) {
  const { sendOrder } = (await import(sendScript)) as { sendOrder: Sender };
  const upload = (bytes: Buffer) =>
    sendOrder(
      {
        receiver: "https://kosmora.example.com/api/v1/integrations/order-events/" + feed.feed_id,
        source: source.baseUrl,
        secret: feed.secret,
        filename: "order.json",
        bytes
      },
      (url, { headers, body }) => {
        const receipt = inbox.receive(url.split("/").at(-1)!, Buffer.from(body), {
          signature: headers["x-kosmora-signature"],
          timestamp: headers["x-kosmora-timestamp"],
          delivery: headers["x-kosmora-delivery-id"]
        });
        return Promise.resolve(Response.json(receipt));
      }
    );

  return upload;
}

it("runs the saved receipt with three explicitly assigned agents and returns a checked CSV without store access", async () => {
  const order = parseOrder(Buffer.from(JSON.stringify(example)));
  const review = reviewStock(order, stock);
  const brief = orderWorkBrief(order, review)!;
  const expected = "\uFEFF" + orderCsv(order, review);
  const real = await starsWorkRuntime(source, (req) => {
    if (req.task_type === "manager_work_plan")
      return {
        summary: "Сверка",
        instructions: "Проверить и приложить файл",
        complexity: "simple",
        needs_critic: false,
        requires_external_actions: false
      };
    if (req.task_type === "manager_work_review") {
      const proposed = req.messages.at(-1)?.content ?? "";
      return {
        verdict: proposed.includes("order.csv") && proposed.includes("89200") ? "PASS" : "FAIL",
        reason: "Проверка суммы в CSV"
      };
    }
    const context = req.messages.map((m) => m.content).join("\n");
    const plain = context.replaceAll('\\"', '"');
    if (!plain.includes('Заказ {"order_id":"K-185"') || !plain.includes('["MK-3",0]'))
      throw Error("ORDER_DATA_MISSING");
    if (context.includes("Поручение в миссии: Пересчитать каждую строку"))
      return { files: [{ name: "arithmetic.txt", content: "Сумма " + order.total_kopecks }] };
    if (context.includes("Поручение в миссии: Сложить спрос"))
      return { files: [{ name: "availability.txt", content: review.summary.join("\n") }] };
    if (
      !context.includes("Поручение в миссии: Сопоставить результаты") ||
      !context.includes("arithmetic.txt") ||
      !context.includes("availability.txt") ||
      !context.includes("Сумма 89200") ||
      !context.includes(review.summary[0]!)
    )
      throw Error("ORDER_INPUTS_MISSING");
    return { files: [{ name: "order.csv", content: expected }] };
  });
  const { scope, db, connectors, draft, app, coordinator, projA, calls, customModes } = real;
  const inbox = new OrderInbox(
    db.sqlite,
    connectors,
    new CustomCredentialCipher(randomBytes(32)),
    () => false
  );
  const feed = inbox.create(scope, "orders", 1, draft.draft_sha256);
  await (
    await signedUpload(inbox, feed)
  )(Buffer.from(JSON.stringify(example)));
  const file = inbox.inspect(scope, "orders", 1).files[0]!;
  const missions = new StarsMissionStore(db.sqlite);
  const input = {
    action: "prepare" as const,
    stock,
    revision: 1,
    draft_sha256: draft.draft_sha256,
    file_sha256: file.sha256,
    reviewed_brief_sha256: createHash("sha256").update(brief).digest("hex")
  };
  const receipt = inbox.orderMission(scope, "orders", feed.feed_id, file.file_id, input, missions);
  const tick = (second: number) =>
    tickStarsAutomation(
      missions,
      [owner],
      new Date(Date.UTC(2026, 11, 29, 12, 0, second)).toISOString(),
      real.works.dag
    ).filter((r) => r.applied);
  expect(tick(0)).toHaveLength(0);
  const base = "/api/v1/stars/missions/" + receipt.mission_id;
  const { confirmed, managerId, instanceByTask } = real.prepareTeam({
    title: brief,
    input: file.sha256,
    criteria: "Сверить",
    tasks: ["Руководитель", "Контроль цены", "Наличие"],
    methods: []
  });
  const pricing = instanceByTask("Контроль цены"),
    sku = instanceByTask("Наличие");
  const bind = {
    composition_id: confirmed.composition_id,
    manager_instance_id: managerId,
    expected_version: 3
  };
  for (const invalid of [
    undefined,
    { pricing, stock: pricing },
    { pricing: managerId, stock: sku },
    { pricing, stock: "unknown-instance" }
  ]) {
    expect(
      (await post(app, base + "/execution", { ...bind, order_workers: invalid })).statusCode
    ).toBe(409);
  }
  expect(missions.get(receipt.mission_id!, owner)).not.toHaveProperty("execution");
  const selection = { ...bind, order_workers: { pricing, stock: sku } };
  const bound = await post(app, base + "/execution", selection);
  expect(bound.statusCode, bound.body).toBe(200);
  type Binding = { execution: { graph_id: string } };
  const graphId = bound.json<Binding>().execution.graph_id;
  const replay = await post(app, base + "/execution", selection);
  expect(replay.statusCode).toBe(200);
  expect(replay.json<Binding>().execution.graph_id).toBe(graphId);
  expect(
    (
      await post(app, base + "/execution", {
        ...bind,
        order_workers: { pricing: sku, stock: pricing }
      })
    ).statusCode
  ).toBe(409);
  const graph = () => coordinator.dag.get(graphId, owner, projA)!;
  expect(graph().nodes).toHaveLength(3);
  expect(graph().nodes.find((n) => n.goal.includes("Контроль цены"))?.goal).toContain(
    "Пересчитать каждую строку"
  );
  expect(graph().nodes.find((n) => n.goal.includes("Наличие"))?.goal).toContain("Сложить спрос");
  expect(tick(1)).toHaveLength(0);
  expect(calls).toHaveLength(0);
  coordinator.dag.control(graphId, owner, {
    version: graph().version,
    action: "run_plan",
    acknowledge_cost: true,
    max_model_requests: 9
  });
  for (let i = 0; i < 3; i++) {
    coordinator.dag.advance();
    const running = graph().nodes.find((n) => n.status === "running")!;
    expect(
      running,
      JSON.stringify(graph().nodes.map((n) => [n.status, n.blocked_reason]))
    ).toBeDefined();
    await coordinator.execute(running.attempts.at(-1)!.work_id, owner);
    coordinator.dag.reconcileAll();
    const before = calls.length;
    expect(tick(i * 10 + 2)).toHaveLength(i === 1 ? 1 : 0);
    expect(tick(i * 10 + 3)).toHaveLength(0);
    expect(calls).toHaveLength(before);
  }
  const result = graph().nodes.find((n) => n.depends_on.length === 2)!;
  expect(result.status).toBe("completed");
  expect(result.attempts[0]!.source_artifact_ids).toHaveLength(2);
  const artifact = result.artifacts.find((f) => f.name === "order.csv")!;
  const download = await app.inject(
    "/api/v1/projects/" + projA + "/work-artifacts/" + artifact.id + "/download"
  );
  expect(download.statusCode).toBe(200);
  expect(download.rawPayload).toEqual(Buffer.from(expected));
  expect(createHash("sha256").update(download.rawPayload).digest("hex")).toBe(artifact.sha256);
  expect(customModes.proposals(scope)).toHaveLength(0);
  expect(JSON.stringify(calls)).not.toContain(feed.secret);
  expect(inbox.orderMission(scope, "orders", feed.feed_id, file.file_id, input, missions)).toEqual({
    ...receipt,
    created: false
  });
  expect(missions.list(owner)).toHaveLength(1);
  if (process.env.KOSMORA_ORDER_PROOF_DIR) {
    const dir = process.env.KOSMORA_ORDER_PROOF_DIR;
    await mkdir(dir, { recursive: true });
    await writeFile(join(dir, "assigned-order.csv"), download.rawPayload);
    await writeFile(
      join(dir, "assigned-order.json"),
      JSON.stringify(
        {
          order: order.order_id,
          sha256: artifact.sha256,
          bytes: download.rawPayload.length,
          source_files: result.attempts[0]!.source_artifact_ids.length,
          steps: graph().nodes.map((n) => n.status),
          mock_requests: calls.length,
          proposals: customModes.proposals(scope).length
        },
        null,
        2
      )
    );
  }
});

it("hands a signed shop order through two Stars workers and a manager to one protected status change after a lost reply", async () => {
  // The deterministic adapter sees the actual role, brief and dependencies carried
  // by Work. Only the manager is given an operation, never an outbound credential.
  const real = await starsWorkRuntime(source, (request) => {
    if (request.task_type === "manager_work_plan")
      return {
        summary: "Проверка заказа",
        instructions: "Сдать результат в файле",
        complexity: "simple",
        needs_critic: false,
        requires_external_actions: false
      };
    if (request.task_type === "manager_work_review") {
      const proposed = request.messages.at(-1)?.content ?? "";
      const valid = ["order.csv", "89200", "MK-3", "on_hold", "integration_plans"].every((text) =>
        proposed.includes(text)
      );
      return {
        verdict: valid ? "PASS" : "FAIL",
        reason: valid ? "Итог, дефицит и действие согласованы" : "Не совпадает итог или действие"
      };
    }
    const content = request.messages.map((m) => m.content).join("\n");
    const plain = content.replaceAll('\\"', '"');
    const raw = plain.match(/Заказ (\{"order_id".+?\]\})/u)?.[1];
    const inventory = plain.match(/Остатки (\[\[.+?\]\])/u)?.[1];
    if (!raw || !inventory) throw Error("MISSING_ORDER_INPUT");
    const checked = parseOrder(Buffer.from(raw));
    if (content.includes(tasks[1]))
      return {
        files: [{ name: "amount.txt", content: "Сумма в копейках " + checked.total_kopecks }]
      };
    const input = JSON.parse(inventory) as [string, number][];
    const review = reviewStock(checked, input.map(([sku, n]) => sku + ";" + n).join("\n"));
    if (content.includes(tasks[2]))
      return { files: [{ name: "stock.txt", content: review.summary.join("\n") }] };
    const name = content.match(/custom_plan_[a-f0-9]{24}/u)?.[0];
    if (
      !content.includes(tasks[0]) ||
      !name ||
      !content.includes("amount.txt") ||
      !content.includes("stock.txt") ||
      !content.includes("Сумма в копейках " + checked.total_kopecks) ||
      !content.includes(review.summary[0]!)
    )
      throw Error("MISSING_DEPENDENCY");
    return {
      integration_proposals: [
        {
          name,
          arguments: {
            path: { id: checked.order_id },
            body: { status: review.shortages.length ? "on_hold" : "ready" }
          }
        }
      ],
      files: [
        { name: "order.csv", content: "\uFEFF" + orderCsv(checked, review) },
        { name: "summary.md", content: review.summary.join("\n") }
      ]
    };
  });
  const {
    db,
    scope,
    projA,
    connectors,
    customModes,
    policy,
    coordinator,
    draft,
    calls,
    app,
    guardProposal
  } = real;
  const cipher = new CustomCredentialCipher(randomBytes(32));
  const inbox = new OrderInbox(db.sqlite, connectors, cipher, () => false);
  const feed = inbox.create(scope, "orders", 1, draft.draft_sha256);
  const upload = await signedUpload(inbox, feed);
  const bytes = Buffer.from(JSON.stringify(example));
  const sent = await upload(bytes);
  expect(await upload(bytes)).toEqual(sent);
  await expect(
    upload(Buffer.from(JSON.stringify(example).replace("35200", "35201")))
  ).rejects.toThrow("ORDER_DUPLICATE");
  const files = inbox.inspect(scope, "orders", 1).files;
  expect(files).toHaveLength(1);
  const id = files[0]!.file_id;
  const other = { ...scope, projectId: real.other.id };
  expect(() => inbox.download(other, "orders", feed.feed_id, id)).toThrow("ORDER_FEED_MISSING");
  const { file } = inbox.download(scope, "orders", feed.feed_id, id);
  const checked = parseOrder(file.payload);
  const review = reviewStock(checked, stock);
  expect(checked.total_kopecks).toBe(89200);
  expect(review.shortages).toEqual([{ sku: "MK-3", quantity: 1, available: 0, shortage: 1 }]);
  const brief = orderWorkBrief(checked, review)!;
  const mission = await real.createTeam({
    title: brief,
    input: file.sha256,
    criteria: "Сумма и наличие по артикулу",
    tasks,
    methods: ["PATCH", "GET"]
  })("shop-review");
  const graphId = mission.state.execution.graph_id;
  const graph = () => coordinator.dag.get(graphId, owner, projA)!;
  coordinator.dag.control(graphId, owner, {
    version: graph().version,
    action: "run_plan",
    acknowledge_cost: true,
    max_model_requests: 9
  });
  for (let i = 0; i < 3; i++) {
    coordinator.dag.advance();
    const node = graph().nodes.find((n) => n.status === "running")!;
    expect(
      node,
      JSON.stringify(graph().nodes.map((n) => [n.status, n.blocked_reason]))
    ).toBeDefined();
    const job = node.attempts.at(-1)!.work_id;
    if (node.depends_on.length) real.allowProposal(job);
    await coordinator.execute(job, owner);
    coordinator.dag.reconcileAll();
  }
  const done = graph();
  expect(done.nodes.map((n) => n.status)).toEqual(["completed", "completed", "completed"]);
  const manager = done.nodes.find((n) => n.depends_on.length === 2)!;
  const inputs = manager.attempts[0]!.source_artifact_ids;
  expect(inputs).toHaveLength(2);
  const download = async (name: string) => {
    const artifact = manager.artifacts.find((f) => f.name === name)!;
    const url = "/api/v1/projects/" + projA + "/work-artifacts/" + artifact.id + "/download";
    expect((await app.inject(url.replace(projA, other.projectId))).statusCode).toBe(404);
    const response = await app.inject(url);
    expect(response.statusCode).toBe(200);
    expect(createHash("sha256").update(response.rawPayload).digest("hex")).toBe(artifact.sha256);
    return response.body;
  };
  const csv = await download("order.csv");
  const summary = await download("summary.md");
  expect(csv).toBe("\uFEFF" + orderCsv(checked, review));
  expect(summary).toContain("MK-3 — нужно 1, в наличии 0, не хватает 1 шт.");
  expect(JSON.stringify(calls)).not.toContain(feed.secret);
  expect(JSON.stringify(calls)).not.toContain("private-user-detail");
  expect(
    calls.filter(
      (r) =>
        r.task_type === "manager_work_review" &&
        r.messages.some((m) => m.content.includes("integration_plans"))
    )
  ).toHaveLength(1);
  const proposals = customModes.proposals(scope);
  expect(proposals).toHaveLength(1);
  const proposal = proposals[0]!;
  expect(proposal.subject_id).toBe(manager.attempts[0]!.work_id);
  const grants = new CustomConnectorGrantStore(db.sqlite, connectors, cipher);
  const grant = grants.connect(scope, "orders", {
    revision: 1,
    draft_sha256: draft.draft_sha256,
    operations: draft.operations.map((op) => op.id),
    credential: null,
    lifetime_seconds: 600,
    max_calls: 3
  }).grant!;
  const journal: string[] = [];
  let status = "received";
  const exec = new CustomConnectorExecution(
    grants,
    policy,
    () => false,
    async (input) => {
      await Promise.resolve();
      input.assertActive();
      expect(input.plan.url).toBe(source.baseUrl + "/orders/K-185");
      journal.push(input.plan.method);
      if (input.plan.method === "GET")
        return {
          status: 200,
          body: { id: checked.order_id, status, internal: "unrelated-shop-note" },
          etag: '"v1"'
        };
      if (
        input.plan.method !== "PATCH" ||
        input.plan.body !== '{"status":"on_hold"}' ||
        input.ifMatch !== '"v1"'
      )
        throw Error("BAD_WRITE");
      status = "on_hold";
      throw Error("Connection lost after commit");
    }
  );
  const bridge = new CustomConnectorHandoff(customModes, exec, guardProposal);
  const key = [scope, proposal.generation, proposal.proposal_id, grant.generation] as const;
  const { approve, approvals } = orderApprovals(policy);
  const snapshot = bridge.previewSnapshot(...key);
  const inspect = () => bridge.snapshot(...key, snapshot.reviewed_plan_sha256, () => {});
  approve(await inspect());
  expect(journal).toEqual([]);
  expect(await inspect()).toMatchObject({
    status: "EXECUTED",
    version_available: true,
    before: { status: "received" }
  });
  const update = bridge.preview(...key);
  expect(update).toMatchObject({
    protected_write: true,
    plan: { method: "PATCH", body: '{"status":"on_hold"}' }
  });
  const send = () => bridge.invoke(...key, update.reviewed_plan_sha256);
  approve(await send());
  expect(journal).toEqual(["GET"]);
  const lost = await send();
  expect(lost).toMatchObject({ status: "RECOVERY_REQUIRED" });
  const replay = await send();
  expect(replay).toMatchObject({ status: "RECOVERY_REQUIRED" });
  expect(journal).toEqual(["GET", "PATCH"]);
  const current = bridge.previewReadback(...key);
  const read = () => bridge.verify(...key, current.reviewed_plan_sha256, () => {});
  approve(await read());
  expect(new Set(approvals).size).toBe(3);
  const verified = await read();
  expect(verified).toMatchObject({
    status: "EXECUTED",
    response_comparison: { state: "matching" }
  });
  expect(await read()).toMatchObject({ replayed: true });
  expect(journal).toEqual(["GET", "PATCH", "GET"]);
  expect(grants.status(scope, "orders").grant?.calls_admitted).toBe(3);
  const decision = bridge.review(scope, proposal.generation, proposal.proposal_id);
  expect(JSON.stringify(decision)).not.toContain("unrelated-shop-note");
  expect(JSON.stringify(decision)).not.toContain(feed.secret);
  expect(() => bridge.review(other, proposal.generation, proposal.proposal_id)).toThrow();
  const accepted = await post(app, mission.base + "/execution/accept", {
    expected_version: done.version
  });
  expect(accepted.statusCode, accepted.body).toBe(200);
  expect(accepted.json<unknown>()).toMatchObject({
    execution_acceptance: { graph_id: graphId, accepted_by: owner }
  });
  grants.revoke(scope, "orders", grant.generation);
  expect(() => bridge.preview(...key)).toThrow();
  inbox.revoke(scope, "orders", feed.feed_id);
  expect(() => inbox.download(scope, "orders", feed.feed_id, id)).toThrow("ORDER_FEED_MISSING");
  expect(journal).toEqual(["GET", "PATCH", "GET"]);
  const proof = process.env.KOSMORA_ORDER_PROOF_DIR;
  if (proof) {
    await mkdir(proof, { recursive: true });
    await writeFile(join(proof, "work-order.csv"), csv);
    await writeFile(join(proof, "work-brief.txt"), brief);
    await writeFile(
      join(proof, "receipt.json"),
      JSON.stringify(
        {
          environment: "SQLite + Work DAG + Stars, synthetic shop and model, no network",
          order: checked.order_id,
          sha256: file.sha256,
          bytes: sent.received,
          deliveries: files.length,
          events: [
            "received",
            "replay_deduplicated",
            "modified_duplicate_refused",
            "workers_reviewed",
            "manager_proposed",
            "version_checked",
            "write_interrupted",
            "repeated_write_suppressed",
            "status_verified",
            "accepted",
            "revoked"
          ],
          synthetic_delivery_id: sent.delivery_id,
          changed_order: "ORDER_DUPLICATE",
          total_kopecks: checked.total_kopecks,
          summary,
          steps: done.nodes.map((n) => ({
            status: n.status,
            files: n.artifacts.map((a) => ({ name: a.name, sha256: a.sha256 }))
          })),
          confirmations: approvals.length,
          requests: journal,
          model_mock_requests: calls.length,
          paid_requests: 0,
          write: lost.status,
          replay: replay.status,
          readback:
            "response_comparison" in verified ? verified.response_comparison?.state : undefined,
          status,
          other_project: "denied",
          revoked: true
        },
        null,
        2
      ) + "\n"
    );
  }
}, 120_000);

it.each(["on_hold", "ready"] as const)(
  "keeps two independent Stars approvals separate when the first shop update is %s",
  async (winner) => {
    const real = await starsWorkRuntime(source, (request) => {
      if (request.task_type === "manager_work_plan")
        return {
          summary: "Проверка заказа",
          instructions: "Приложить файл",
          complexity: "simple",
          needs_critic: false,
          requires_external_actions: false
        };
      if (request.task_type === "manager_work_review") {
        const candidate = request.messages.at(-1)?.content ?? "";
        const valid =
          candidate.includes("K-185") &&
          (!candidate.includes("integration_plans") || candidate.includes("decision.txt"));
        return { verdict: valid ? "PASS" : "FAIL", reason: "Проверить заказ в файле" };
      }
      const text = request.messages.map((m) => m.content).join("\n");
      const status = text.includes("reserve-stock")
        ? "on_hold"
        : text.includes("dispatch-stock")
          ? "ready"
          : null;
      if (!status || !text.includes(example.order_id)) throw Error("MISSING_ORDER_GOAL");
      if (text.includes(tasks[1]))
        return { files: [{ name: "amount.txt", content: "K-185 89200" }] };
      if (text.includes(tasks[2]))
        return { files: [{ name: "stock.txt", content: "K-185 " + status }] };
      const name = text.match(/custom_plan_[a-f0-9]{24}/u)?.[0];
      if (
        !name ||
        !text.includes("amount.txt") ||
        !text.includes("stock.txt") ||
        !text.includes("K-185 " + status)
      )
        throw Error("MISSING_REVIEWED_INPUTS");
      return {
        integration_proposals: [
          { name, arguments: { path: { id: example.order_id }, body: { status } } }
        ],
        files: [{ name: "decision.txt", content: "K-185 " + status }]
      };
    });
    const { db, coordinator, scope, projA, connectors, customModes, policy, draft, guardProposal } =
      real;
    const start = real.createTeam({
      title: "Проверка K-185",
      input: "order-v1",
      criteria: "Согласовать статус заказа",
      tasks,
      methods: ["PATCH", "GET"]
    });
    const first = await start("reserve-stock");
    const second = await start("dispatch-stock");
    expect(first.state.execution.graph_id).not.toBe(second.state.execution.graph_id);
    const firstAgents = new Set(first.state.runtime.nodes.map((n) => n.instance_id));
    expect(second.state.runtime.nodes.some((n) => firstAgents.has(n.instance_id))).toBe(false);
    const run = async (mission: typeof first) => {
      const id = mission.state.execution.graph_id;
      const graph = () => coordinator.dag.get(id, owner, projA)!;
      coordinator.dag.control(id, owner, {
        version: graph().version,
        action: "run_plan",
        acknowledge_cost: true,
        max_model_requests: 9
      });
      for (let i = 0; i < 3; i++) {
        coordinator.dag.advance();
        const worker = graph().nodes.find((n) => n.status === "running")!;
        expect(worker).toBeDefined();
        const job = worker.attempts.at(-1)!.work_id;
        if (worker.depends_on.length) real.allowProposal(job);
        await coordinator.execute(job, owner);
        coordinator.dag.reconcileAll();
      }
      const completed = graph();
      expect(completed.nodes.every((n) => n.status === "completed")).toBe(true);
      const manager = completed.nodes.find((n) => n.depends_on.length === 2)!;
      expect(manager.attempts[0]!.source_artifact_ids).toHaveLength(2);
      return customModes
        .proposals(scope)
        .find((p) => p.subject_id === manager.attempts[0]!.work_id)!;
    };
    const hold = await run(first),
      ready = await run(second);
    expect(hold.proposal_id).not.toBe(ready.proposal_id);
    const cipher = new CustomCredentialCipher(randomBytes(32));
    const grants = new CustomConnectorGrantStore(db.sqlite, connectors, cipher);
    const grant = grants.connect(scope, "orders", {
      revision: 1,
      draft_sha256: draft.draft_sha256,
      operations: draft.operations.map((op) => op.id),
      credential: null,
      lifetime_seconds: 600,
      max_calls: 6
    }).grant!;
    const journal: string[] = [];
    let version = 1,
      status = "received";
    const open = (allowRead = true) =>
      new CustomConnectorHandoff(
        customModes,
        new CustomConnectorExecution(
          grants,
          policy,
          () => false,
          async (input) => {
            await Promise.resolve();
            input.assertActive();
            expect(input.plan.url).toBe(source.baseUrl + "/orders/K-185");
            const etag = '"v' + version + '"';
            if (input.plan.method === "GET") {
              journal.push("GET " + etag);
              return {
                status: 200,
                body: { id: example.order_id, status, internal: "private-shop-note" },
                etag
              };
            }
            if (input.plan.method !== "PATCH" || !input.ifMatch) throw Error("UNPROTECTED_WRITE");
            journal.push("PATCH " + input.ifMatch);
            if (input.ifMatch !== etag) return { status: 412, body: null };
            status = (JSON.parse(input.plan.body!) as { status: string }).status;
            version++;
            return { status: 200, body: { id: example.order_id, status } };
          }
        ),
        (...args) => {
          guardProposal(...args);
          if (!allowRead && args[3].method === "GET") throw Error("READ_NOT_GRANTED");
        }
      );
    const bridge = open();
    const { approve, approvals } = orderApprovals(policy);
    const prepare = async (proposal: typeof hold, desired: string) => {
      const key = [scope, proposal.generation, proposal.proposal_id, grant.generation] as const;
      const snapshot = bridge.previewSnapshot(...key);
      const inspect = () => bridge.snapshot(...key, snapshot.reviewed_plan_sha256, () => {});
      approve(await inspect());
      expect(await inspect()).toMatchObject({
        status: "EXECUTED",
        version_available: true,
        before: { status: "received" }
      });
      const update = bridge.preview(...key);
      expect(update).toMatchObject({
        protected_write: true,
        plan: { method: "PATCH", body: JSON.stringify({ status: desired }) }
      });
      const submit = (session: CustomConnectorHandoff) =>
        session.invoke(...key, update.reviewed_plan_sha256);
      approve(await submit(bridge));
      return { key, submit, digest: update.reviewed_plan_sha256 };
    };
    const reserve = await prepare(hold, "on_hold");
    const dispatch = await prepare(ready, "ready");
    const [a, b] =
      winner === "on_hold" ? ([reserve, dispatch] as const) : ([dispatch, reserve] as const);
    expect(new Set(approvals).size).toBe(4);
    expect(() => bridge.invoke(...b.key, a.digest)).toThrow("CUSTOM_PLAN_CHANGED");
    expect(journal).toEqual(['GET "v1"', 'GET "v1"']);
    expect(await a.submit(bridge)).toMatchObject({ status: "EXECUTED" });
    const reopened = open();
    const refused = await b.submit(reopened);
    expect(refused).toMatchObject({ status: "VERSION_CONFLICT", replayed: false });
    expect(await b.submit(open())).toMatchObject({ status: "VERSION_CONFLICT", replayed: true });
    expect(await a.submit(open())).toMatchObject({ status: "EXECUTED", replayed: true });
    expect(reopened.review(scope, b.key[1], b.key[2])).toMatchObject({
      decision: { status: "VERSION_CONFLICT" }
    });
    expect(() => reopened.previewReadback(...b.key)).toThrow("CUSTOM_READBACK_NOT_READY");
    const snapshot = reopened.previewReadback(...a.key);
    const verify = () => reopened.verify(...a.key, snapshot.reviewed_plan_sha256, () => {});
    approve(await verify());
    const result = await verify();
    expect(result).toMatchObject({
      status: "EXECUTED",
      response_comparison: { state: "matching" }
    });
    expect(JSON.stringify(result)).not.toContain("private-shop-note");
    expect(new Set(approvals).size).toBe(5);
    expect(journal).toEqual(['GET "v1"', 'GET "v1"', 'PATCH "v1"', 'PATCH "v1"', 'GET "v2"']);
    expect(grants.status(scope, "orders").grant?.calls_admitted).toBe(5);
    expect(() => reopened.previewReadback(...a.key, "conflict")).toThrow(
      "CUSTOM_READBACK_NOT_READY"
    );
    const fresh = reopened.previewReadback(...b.key, "conflict");
    const compare = (digest = fresh.reviewed_plan_sha256) =>
      open().verify(...b.key, digest, () => {}, "conflict");
    expect(() => compare(snapshot.reviewed_plan_sha256)).toThrow("CUSTOM_PLAN_CHANGED");
    approve(await compare());
    expect(journal).toHaveLength(5);
    const difference = await compare();
    expect(difference).toMatchObject({
      status: "EXECUTED",
      response_comparison: { state: "different", different: ["status"] }
    });
    expect(JSON.stringify(difference)).not.toContain("private-shop-note");
    expect(await compare()).toMatchObject({ status: "EXECUTED", replayed: true });
    expect(await b.submit(open())).toMatchObject({ status: "VERSION_CONFLICT", replayed: true });
    const restored = open().review(scope, b.key[1], b.key[2]);
    expect(restored).toMatchObject({
      decision: { status: "VERSION_CONFLICT" },
      conflict_check: { response_comparison: { different: ["status"] } }
    });
    expect(restored).not.toHaveProperty("readback");
    const restricted = open(false);
    const hidden = restricted.review(scope, b.key[1], b.key[2]);
    expect(hidden).toMatchObject({ decision: { status: "VERSION_CONFLICT" } });
    for (const field of ["snapshot", "readback_operation_id", "readback", "conflict_check"])
      expect(hidden).not.toHaveProperty(field);
    expect(() => restricted.previewReadback(...b.key, "conflict")).toThrow("READ_NOT_GRANTED");
    expect(() =>
      restricted.verify(...b.key, fresh.reviewed_plan_sha256, () => {}, "conflict")
    ).toThrow("READ_NOT_GRANTED");
    expect(new Set(approvals).size).toBe(6);
    expect(journal).toEqual([
      'GET "v1"',
      'GET "v1"',
      'PATCH "v1"',
      'PATCH "v1"',
      'GET "v2"',
      'GET "v2"'
    ]);
    expect(grants.status(scope, "orders").grant?.calls_admitted).toBe(6);
    expect({ version, status }).toEqual({ version: 2, status: winner });
    const proof = process.env.KOSMORA_ORDER_PROOF_DIR;
    if (proof) {
      await mkdir(proof, { recursive: true });
      await writeFile(
        join(proof, "conflict-" + winner + ".json"),
        JSON.stringify(
          {
            environment: "SQLite + two Stars missions, synthetic adapter and shop, no network",
            agents: new Set([
              ...firstAgents,
              ...second.state.runtime.nodes.map((n) => n.instance_id)
            ]).size,
            mock_requests: real.calls.length,
            paid_requests: 0,
            approvals: approvals.length,
            requests: journal,
            admitted: grants.status(scope, "orders").grant?.calls_admitted,
            initial_version: 1,
            final_version: version,
            final_status: status,
            conflict: refused.status,
            conflict_check:
              "response_comparison" in difference ? difference.response_comparison : undefined,
            readback:
              "response_comparison" in result ? result.response_comparison?.state : undefined
          },
          null,
          2
        ) + "\n"
      );
    }
  },
  120_000
);
