import { WorkSkillStore } from "./work-skill-store.js";
import { automationTransaction } from "./project-automation-store.js";
import { randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import {
  createWorkPlanPackage,
  type WorkDag,
  type WorkDagCreate,
  type WorkDagClone
} from "@cosmora/contracts";
function organizationNodeDefinition(node: WorkDag["nodes"][number]) {
  const { status, blocked_reason, attempts, artifacts, result, organization_wait, ...definition } =
    node;
  void organization_wait;
  void status;
  void blocked_reason;
  void attempts;
  void artifacts;
  void result;
  return definition;
}

export class WorkDagConflict extends Error {}
export class WorkDagStore {
  constructor(private readonly sqlite: DatabaseSync) {}
  private owned(project: string, owner: string): boolean {
    return Boolean(
      this.sqlite
        .prepare("SELECT id FROM projects WHERE id = ? AND owner_id = ? AND status = 'ACTIVE'")
        .get(project, owner)
    );
  }
  private writable(owner: string): void {
    if (
      this.sqlite
        .prepare("SELECT 1 FROM work_owner_fences WHERE owner_id = ? AND fenced = 1")
        .get(owner)
    )
      throw new WorkDagConflict("OWNER_QUIESCED");
    if (
      this.sqlite
        .prepare("SELECT 1 FROM kosmora_owner_data_lifecycle WHERE owner_id=? AND state<>'active'")
        .get(owner)
    )
      throw new WorkDagConflict("OWNER_DATA_FENCED");
  }
  projectMode(project: string, owner: string): WorkDag["mode"] {
    const row = this.sqlite
      .prepare("SELECT mode FROM work_project_controls WHERE project_id = ? AND owner_id = ?")
      .get(project, owner) as { mode: WorkDag["mode"] } | undefined;
    return row?.mode ?? "active";
  }
  setProjectMode(project: string, owner: string, mode: WorkDag["mode"]): void {
    this.writable(owner);
    if (!this.owned(project, owner)) throw new WorkDagConflict("PROJECT_NOT_FOUND");
    if (this.projectMode(project, owner) === "cancelled")
      throw new WorkDagConflict("PROJECT_CANCELLED");
    this.sqlite
      .prepare(
        "INSERT INTO work_project_controls VALUES (?, ?, ?) ON CONFLICT(project_id) DO UPDATE SET mode = excluded.mode"
      )
      .run(project, owner, mode);
  }
  clone(
    sourceProject: string,
    id: string,
    owner: string,
    actor: string,
    input: WorkDagClone
  ): WorkDag {
    this.writable(owner);
    const target = input.target_project_id ?? sourceProject;
    if (!this.owned(target, owner)) throw new WorkDagConflict("PROJECT_NOT_FOUND");
    const fingerprint = JSON.stringify({
      clone: {
        source_project: sourceProject,
        source_id: id,
        expected_version: input.expected_version,
        target_project: target,
        title: input.title,
        skills: input.skills,
        actor
      }
    });
    // Replay must work even if the source was subsequently edited or deleted.
    const previous = this.sqlite
      .prepare(
        "SELECT state_json,request_json FROM work_dags WHERE project_id=? AND owner_id=? AND client_request_id=?"
      )
      .get(target, owner, input.client_request_id) as
      { state_json: string; request_json: string } | undefined;
    if (previous) {
      if (previous.request_json !== fingerprint) throw new WorkDagConflict("IDEMPOTENCY_CONFLICT");
      return JSON.parse(previous.state_json) as WorkDag;
    }
    const source = this.get(id, owner);
    if (!source || source.project_id !== sourceProject) throw new WorkDagConflict("DAG_NOT_FOUND");
    if (source.organization_stage || source.client_request_id.startsWith("org-stage:"))
      throw new WorkDagConflict("ORGANIZATION_STAGE_LOCKED");
    if (source.version !== input.expected_version) throw new WorkDagConflict("STALE_DAG");
    const { nodes } = createWorkPlanPackage(source);
    return this.create(
      target,
      owner,
      actor,
      { client_request_id: input.client_request_id, title: input.title, nodes },
      {
        fingerprint,
        copiedFrom: { graph_id: source.id, version: source.version, skills: input.skills },
        ...(input.skills === "source" ? { sourceGraph: source.id } : {})
      }
    );
  }
  create(
    project: string,
    owner: string,
    actor: string,
    input: WorkDagCreate,
    admission?: {
      fingerprint: string;
      copiedFrom: NonNullable<WorkDag["copied_from"]>;
      sourceGraph?: string;
    },
    organizationStage?: NonNullable<WorkDag["organization_stage"]>
  ): WorkDag {
    this.writable(owner);
    if (input.client_request_id.startsWith("org-stage:") !== Boolean(organizationStage))
      throw new WorkDagConflict("ORGANIZATION_STAGE_LOCKED");
    const fingerprint = organizationStage
      ? JSON.stringify([input, organizationStage])
      : (admission?.fingerprint ?? JSON.stringify(input));
    if (!this.owned(project, owner)) throw new WorkDagConflict("PROJECT_NOT_FOUND");
    const previous = this.sqlite
      .prepare(
        "SELECT state_json, request_json FROM work_dags WHERE project_id = ? AND owner_id = ? AND client_request_id = ?"
      )
      .get(project, owner, input.client_request_id) as
      { state_json: string; request_json: string } | undefined;
    if (previous) {
      if (previous.request_json !== fingerprint) throw new WorkDagConflict("IDEMPOTENCY_CONFLICT");
      return JSON.parse(previous.state_json) as WorkDag;
    }
    const count = this.sqlite
      .prepare("SELECT COUNT(*) AS n FROM work_dags WHERE project_id = ?")
      .get(project) as { n: number };
    if (count.n >= 100) throw new WorkDagConflict("DAG_LIMIT");
    const mode = this.projectMode(project, owner);
    if (mode === "cancelled") throw new WorkDagConflict("PROJECT_CANCELLED");
    const at = new Date().toISOString();
    const graph: WorkDag = {
      id: randomUUID(),
      project_id: project,
      owner_id: owner,
      actor_id: actor,
      version: 1,
      client_request_id: input.client_request_id,
      title: input.title,
      mode,
      ...(admission ? { copied_from: admission.copiedFrom } : {}),
      ...(organizationStage ? { organization_stage: organizationStage } : {}),
      nodes: input.nodes.map((n) => ({
        ...n,
        status:
          organizationStage || mode === "paused" || n.depends_on.length ? "blocked" : "pending",
        blocked_reason: organizationStage
          ? "ORGANIZATION_RUNTIME_NOT_CONNECTED"
          : mode === "paused"
            ? "PROJECT_PAUSED"
            : n.depends_on.length
              ? "DEPENDENCIES:" + n.depends_on.join(",")
              : null,
        attempts: [],
        artifacts: []
      })),
      events: [{ sequence: 1, message: "План сохранён", at }],
      created_at: at,
      updated_at: at
    };
    return this.transaction(() => {
      this.sqlite
        .prepare("INSERT INTO work_dags VALUES (?, ?, ?, ?, ?, ?, ?)")
        .run(
          graph.id,
          project,
          owner,
          input.client_request_id,
          1,
          JSON.stringify(graph),
          fingerprint
        );
      new WorkSkillStore(this.sqlite).capturePlan(graph.id, project, owner, admission?.sourceGraph);
      this.checkpoint(graph);
      return graph;
    });
  }
  /** Resolve a DAG's data scope by id only. Returns identifiers, never graph content. */
  scope(id: string): { ownerId: string; projectId: string } | null {
    const row = this.sqlite
      .prepare("SELECT owner_id, project_id FROM work_dags WHERE id = ?")
      .get(id) as { owner_id: string; project_id: string } | undefined;
    return row ? { ownerId: row.owner_id, projectId: row.project_id } : null;
  }

  get(id: string, owner: string): WorkDag | null {
    const row = this.sqlite
      .prepare(
        "SELECT d.state_json FROM work_dags d JOIN projects p ON p.id = d.project_id WHERE d.id = ? AND d.owner_id = ? AND p.owner_id = ?"
      )
      .get(id, owner, owner) as { state_json: string } | undefined;
    return row ? (JSON.parse(row.state_json) as WorkDag) : null;
  }
  list(project: string, owner: string): WorkDag[] {
    return (
      this.sqlite
        .prepare(
          `SELECT d.state_json FROM work_dags d JOIN projects p ON p.id = d.project_id
           WHERE d.project_id = ? AND d.owner_id = ? AND p.owner_id = ?
           ORDER BY d.rowid DESC LIMIT 100`
        )
        .all(project, owner, owner) as { state_json: string }[]
    ).map((r) => JSON.parse(r.state_json) as WorkDag);
  }
  active(): WorkDag[] {
    return (
      this.sqlite
        .prepare(
          "SELECT state_json FROM work_dags WHERE json_extract(state_json, '$.mode') != 'cancelled' AND json_extract(state_json, '$.archived_at') IS NULL"
        )
        .all() as { state_json: string }[]
    ).map((r) => JSON.parse(r.state_json) as WorkDag);
  }
  save(
    graph: WorkDag,
    message: string,
    admitOrganizationDispatch = false,
    changeOrganizationWait = false,
    changeOrganizationCoordination = false,
    admitOrganizationReassignment = false,
    changeOrganizationParallel = false,
    admitOrganizationQuality = false
  ): WorkDag {
    this.writable(graph.owner_id);
    const next = structuredClone(graph);
    const stored = this.get(next.id, next.owner_id);
    if (
      stored?.organization_stage ||
      stored?.client_request_id.startsWith("org-stage:") ||
      next.organization_stage ||
      next.client_request_id.startsWith("org-stage:")
    ) {
      if (
        !stored?.organization_stage ||
        stored.client_request_id !== next.client_request_id ||
        JSON.stringify(stored.organization_stage) !== JSON.stringify(next.organization_stage) ||
        stored.project_id !== next.project_id ||
        next.execution ||
        (!changeOrganizationParallel &&
          JSON.stringify(stored.organization_parallel) !==
            JSON.stringify(next.organization_parallel)) ||
        (stored.organization_parallel &&
          (!next.organization_parallel ||
            JSON.stringify({ ...stored.organization_parallel, status: null, reason: null }) !==
              JSON.stringify({ ...next.organization_parallel, status: null, reason: null }))) ||
        (!changeOrganizationCoordination &&
          JSON.stringify(stored.organization_coordination) !==
            JSON.stringify(next.organization_coordination)) ||
        (stored.organization_coordination?.work_ids &&
          JSON.stringify(stored.organization_coordination.work_ids) !==
            JSON.stringify(next.organization_coordination?.work_ids)) ||
        JSON.stringify(stored.nodes.map(organizationNodeDefinition)) !==
          JSON.stringify(next.nodes.map(organizationNodeDefinition)) ||
        next.nodes.some((node, index) => {
          const prior = stored.nodes[index]!;
          if (
            !changeOrganizationWait &&
            JSON.stringify(prior.organization_wait) !== JSON.stringify(node.organization_wait)
          )
            return true;
          if (
            prior.organization_wait?.status === "dispatched" &&
            JSON.stringify(prior.organization_wait) !== JSON.stringify(node.organization_wait)
          )
            return true;
          if (JSON.stringify(prior.attempts) === JSON.stringify(node.attempts)) return false;
          if (
            admitOrganizationReassignment &&
            prior.attempts.length === 1 &&
            node.attempts.length === 2 &&
            JSON.stringify(prior.attempts[0]) === JSON.stringify(node.attempts[0]) &&
            node.attempts[1]?.number === 2 &&
            node.attempts[1].organization_reassignment?.previous_work_id ===
              prior.attempts[0]?.work_id &&
            !node.attempts[1].source_artifact_ids.length &&
            !node.depends_on.length &&
            !node.organization_wait &&
            prior.status === "failed" &&
            node.status === "running"
          )
            return false;
          return (
            !admitOrganizationDispatch ||
            prior.attempts.length !== 0 ||
            node.attempts.length !== 1 ||
            node.attempts[0]?.number !== 1 ||
            ((node.attempts[0]?.organization_quality ||
              node.attempts[0]?.organization_quality_revision) &&
              !admitOrganizationQuality) ||
            (node.attempts[0]?.organization_quality &&
              node.attempts[0]?.organization_quality_revision) ||
            (node.depends_on.length !== 0 &&
              !(
                admitOrganizationQuality &&
                node.depends_on.length === 1 &&
                (node.attempts[0]?.organization_quality?.source_node_id === node.depends_on[0] ||
                  node.attempts[0]?.organization_quality_revision?.review_node_id ===
                    node.depends_on[0]) &&
                !node.organization_wait &&
                !stored.organization_parallel
              ) &&
              !(
                changeOrganizationParallel &&
                stored.organization_parallel?.status === "running" &&
                stored.organization_parallel.node_ids.includes(node.id) &&
                node.depends_on.every((id) => stored.organization_parallel!.node_ids.includes(id))
              ) &&
              (!changeOrganizationWait ||
                prior.organization_wait?.status !== "waiting" ||
                node.organization_wait?.status !== "dispatched" ||
                !node.organization_wait.reply_sequence ||
                node.depends_on.length !== 1 ||
                node.depends_on[0] !== node.organization_wait.source_node_id))
          );
        })
      )
        throw new WorkDagConflict("ORGANIZATION_STAGE_LOCKED");
      if (
        next.organization_parallel?.status === "running" &&
        (next.mode !== "active" || next.archived_at)
      ) {
        next.organization_parallel.status = "paused";
        next.organization_parallel.reason = "PLAN_INACTIVE";
      }
      if (
        next.organization_coordination?.status === "armed" &&
        (next.mode !== "active" || next.archived_at)
      ) {
        next.organization_coordination.status = next.mode === "cancelled" ? "cancelled" : "paused";
        next.organization_coordination.reason = "PLAN_INACTIVE";
      }
      for (const node of next.nodes) {
        if (node.attempts.length) continue;
        if (
          node.organization_wait?.status === "waiting" &&
          (next.mode !== "active" || next.archived_at)
        ) {
          node.organization_wait.status = next.mode === "cancelled" ? "cancelled" : "paused";
          node.organization_wait.reason = "PLAN_INACTIVE";
        }
        node.status = next.mode === "cancelled" ? "cancelled" : "blocked";
        node.blocked_reason = next.organization_parallel?.node_ids.includes(node.id)
          ? "ORGANIZATION_PARALLEL_" + next.organization_parallel.status.toUpperCase()
          : node.organization_wait
            ? "ORGANIZATION_REPLY_" + node.organization_wait.status.toUpperCase()
            : "OWNER_DISPATCH_REQUIRED";
      }
    }
    next.version++;
    next.updated_at = new Date().toISOString();
    next.events.push({ sequence: next.events.length + 1, message, at: next.updated_at });
    return this.transaction(() => {
      this.writable(graph.owner_id);
      const result = this.sqlite
        .prepare(
          "UPDATE work_dags SET state_json = ?, version = ? WHERE id = ? AND owner_id = ? AND version = ?"
        )
        .run(JSON.stringify(next), next.version, graph.id, graph.owner_id, graph.version);
      if (!result.changes) throw new WorkDagConflict("STALE_DAG");
      this.checkpoint(next);
      return next;
    });
  }
  checkpoints(
    id: string,
    owner: string
  ): { version: number; at: string; nodes: { id: string; status: string }[] }[] {
    if (!this.get(id, owner)) return [];
    return (
      this.sqlite
        .prepare(
          "SELECT state_json FROM work_dag_checkpoints WHERE graph_id = ? ORDER BY version DESC LIMIT 100"
        )
        .all(id) as { state_json: string }[]
    ).map(
      (r) =>
        JSON.parse(r.state_json) as {
          version: number;
          at: string;
          nodes: { id: string; status: string }[];
        }
    );
  }
  // Used inside ManagerWorkStore's owner fence transaction. No deletion endpoint.
  quiesce(owner: string): void {
    for (const row of this.sqlite
      .prepare("SELECT state_json FROM work_dags WHERE owner_id = ?")
      .all(owner) as { state_json: string }[]) {
      const g = JSON.parse(row.state_json) as WorkDag;
      if (g.archived_at) continue;
      if (g.mode !== "cancelled") g.mode = "paused";
      if (g.execution && ["running", "waiting"].includes(g.execution.status)) {
        g.execution.status = "paused";
        g.execution.reason = "OWNER_QUIESCED";
      }
      if (g.organization_parallel?.status === "running") {
        g.organization_parallel.status = "paused";
        g.organization_parallel.reason = "OWNER_QUIESCED";
      }
      if (g.organization_coordination?.status === "armed") {
        g.organization_coordination.status = "paused";
        g.organization_coordination.reason = "OWNER_QUIESCED";
      }
      for (const n of g.nodes) {
        if (n.organization_wait?.status === "waiting") {
          n.organization_wait.status = "paused";
          n.organization_wait.reason = "OWNER_QUIESCED";
        }
      }
      for (const n of g.nodes)
        if (n.status === "running" || (n.attempts.length && n.status === "blocked")) {
          n.status = "cancelled";
          n.blocked_reason = "OWNER_QUIESCED";
        }
      for (const n of g.nodes)
        if (!n.attempts.length && !["failed", "completed", "cancelled"].includes(n.status)) {
          n.status = "blocked";
          n.blocked_reason = "PROJECT_PAUSED";
        }
      g.version++;
      g.updated_at = new Date().toISOString();
      g.events.push({
        sequence: g.events.length + 1,
        message: "Задачи владельца остановлены для операции над данными",
        at: g.updated_at
      });
      this.sqlite
        .prepare("UPDATE work_dags SET state_json = ?, version = ? WHERE id = ?")
        .run(JSON.stringify(g), g.version, g.id);
      this.checkpoint(g);
    }
  }
  private checkpoint(graph: WorkDag): void {
    this.sqlite.prepare("INSERT INTO work_dag_checkpoints VALUES (?, ?, ?)").run(
      graph.id,
      graph.version,
      JSON.stringify({
        version: graph.version,
        at: graph.updated_at,
        nodes: graph.nodes.map((n) => ({ id: n.id, status: n.status })),
        restores_permissions: false
      })
    );
  }
  private transaction<T>(fn: () => T): T {
    return automationTransaction(this.sqlite, fn);
  }
}
