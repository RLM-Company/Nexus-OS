import { createHash, randomBytes } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, it } from "vitest";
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
const sendScript = new URL("../../../scripts/send-connector-order.mjs", import.meta.url).href;
type Sender = (
  order: { receiver: string; source: string; secret: string; filename: string; bytes: Buffer },
  transport: (
    url: string,
    init: { headers: Record<string, string>; body: string }
  ) => Promise<Response>
) => Promise<{ delivery_id: string; sha256: string; received: number }>;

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
