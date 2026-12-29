import { createHash } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import type {
  ActivateAgentTeamResponse,
  AgentTeamPart,
  AgentTeamPartsResponse
} from "@cosmora/contracts";
import type { AgentInstanceStore, AgentInstanceIdentity } from "./agent-instance-store.js";
import { WorkRuntimeStore } from "./work-runtime-store.js";

export interface TeamGraphNode {
  id: string;
  status: string;
  workId: string | null;
}

export interface AgentTeamRunGraphPort {
  /** Create or return the DAG for this composition (idempotent by client_request_id). */
  createOrGet(input: {
    ownerId: string;
    actorId: string;
    projectId: string;
    compositionId: string;
    runKey?: string;
    title?: string;
    parts: Array<{
      instanceId: string;
      nodeId: string;
      title: string;
      goal: string;
      dependsOn?: string[];
      requiresCritic?: true;
    }>;
  }): { graphId: string; nodes: TeamGraphNode[] };
  nodesOf(graphId: string, ownerId: string, projectId: string, runKey?: string): TeamGraphNode[];
}

export interface AgentTeamRunStoreOptions {
  now?: () => number;
  instances: AgentInstanceStore;
  graph: AgentTeamRunGraphPort;
  /** Narrow port so tests can supply artifact metadata without a full DB-backed store. */
  runtime?: Pick<WorkRuntimeStore, "artifacts">;
}

export class AgentTeamRunValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "AgentTeamRunValidationError";
  }
}

export class AgentTeamRunNotFoundError extends Error {
  constructor(message = "Confirmed team composition was not found") {
    super(message);
    this.name = "AgentTeamRunNotFoundError";
  }
}

const rosterLine = (blueprint: { blueprint_id: string; version: number }): string =>
  `${blueprint.blueprint_id}@${blueprint.version}`;

// WorkDagNodeInput.goal is bounded to 4000 chars while a blueprint's
// task_contract may be up to 20000. A part node must carry a DAG-valid goal,
// so activation refuses an oversized contract instead of persisting a graph
// that violates its own input schema.
const MAX_PART_GOAL = 4000;

// Stable node id for a part: a short hash of the roster line keeps node ids
// within the WorkDagNodeInput pattern and stable across activations.
const nodeIdFor = (line: string): string =>
  `part-${createHash("sha256").update(line, "utf8").digest("hex").slice(0, 16)}`;

export class AgentTeamRunStore {
  readonly #sqlite: DatabaseSync;
  readonly #now: () => number;
  readonly #instances: AgentInstanceStore;
  readonly #graph: AgentTeamRunGraphPort;
  readonly #runtime: Pick<WorkRuntimeStore, "artifacts">;

  constructor(sqlite: DatabaseSync, options: AgentTeamRunStoreOptions) {
    this.#sqlite = sqlite;
    this.#now = options.now ?? Date.now;
    this.#instances = options.instances;
    this.#graph = options.graph;
    this.#runtime = options.runtime ?? new WorkRuntimeStore(sqlite);
  }

  // Activate a confirmed composition: one DAG node per blueprint (goal = the
  // blueprint task_contract). Owner confirmation is a precondition; part rows
  // are inserted once (INSERT OR IGNORE), so a repeat returns the same graph.
  // No model dispatch happens here: run_plan's explicit owner authorization
  // still gates every paid operation.
  activate(
    identity: AgentInstanceIdentity,
    projectId: string,
    compositionId: string,
    mission?: {
      runKey: string;
      goal: string;
      managerInstance: string;
      memberTasks?: ReadonlyMap<string, string>;
    }
  ): ActivateAgentTeamResponse & { manager_node_id?: string } {
    if (!/^[0-9a-f]{64}$/.test(compositionId)) {
      throw new AgentTeamRunValidationError("Invalid team composition id");
    }
    const row = this.#sqlite
      .prepare(
        `SELECT blueprint_refs_json FROM agent_team_compositions
         WHERE owner_id = ? AND project_id = ? AND composition_id = ?`
      )
      .get(identity.owner_id, projectId, compositionId) as
      { blueprint_refs_json: string } | undefined;
    if (!row) throw new AgentTeamRunNotFoundError();

    let recorded: unknown;
    try {
      recorded = JSON.parse(row.blueprint_refs_json);
    } catch {
      throw new AgentTeamRunValidationError("Recorded composition roster is corrupt");
    }
    if (!Array.isArray(recorded) || recorded.some((line) => typeof line !== "string")) {
      throw new AgentTeamRunValidationError("Recorded composition roster is corrupt");
    }
    const roster = recorded as string[];
    if (roster.length === 0 || roster.length > 32 || new Set(roster).size !== roster.length) {
      throw new AgentTeamRunValidationError("Recorded composition roster is invalid");
    }
    const managerInstance =
      mission && this.#instances.getInstance(identity, projectId, mission.managerInstance);
    if (
      mission &&
      (!managerInstance ||
        managerInstance.parent_instance_id !== null ||
        !roster.includes(rosterLine(managerInstance.blueprint)) ||
        roster.length < 3)
    )
      throw new AgentTeamRunValidationError(
        "Select one manager and at least two workers from this composition"
      );
    const managerNodeId = managerInstance ? nodeIdFor(rosterLine(managerInstance.blueprint)) : null;
    const assigned = mission?.memberTasks;
    if (assigned && (assigned.size !== roster.length || !assigned.has(mission.managerInstance)))
      throw new AgentTeamRunValidationError("Assignments must cover the entire confirmed team");
    const existing = this.#existingGraph(identity, projectId, compositionId, mission?.runKey);
    // With named assignments, replay through createOrGet so Work also verifies
    // the request fingerprint if the mission save previously failed.
    if (existing && !assigned) {
      const nodes = this.#graph.nodesOf(existing, identity.owner_id, projectId, mission?.runKey);
      return {
        composition_id: compositionId,
        graph_id: existing,
        ...(managerNodeId ? { manager_node_id: managerNodeId } : {}),
        parts: this.#parts(identity, projectId, compositionId, existing, nodes),
        execution_status: "awaiting_owner_run"
      };
    }
    const timestamp = this.#timestamp();

    const wanted = new Set(roster);
    const byLine = new Map<string, { instanceId: string; goal: string }>();
    for (const instance of this.#instances.listInstances(identity, projectId)) {
      if (instance.parent_instance_id !== null || instance.status !== "proposed") continue;
      if (assigned && !assigned.has(instance.instance_id)) continue;
      const line = rosterLine(instance.blueprint);
      if (!wanted.has(line) || byLine.has(line)) continue;
      if (mission && Date.parse(instance.blueprint.grant.valid_until) <= this.#now())
        throw new AgentTeamRunValidationError("An agent blueprint has expired");
      if (instance.blueprint.task_contract.length > MAX_PART_GOAL) {
        throw new AgentTeamRunValidationError(
          "A blueprint task contract exceeds the part node goal limit (4000 characters)"
        );
      }
      byLine.set(line, {
        instanceId: instance.instance_id,
        goal: assigned
          ? instance.blueprint.task_contract +
            "\n\nПоручение в миссии: " +
            assigned.get(instance.instance_id)!
          : instance.blueprint.task_contract
      });
    }
    if (byLine.size !== roster.length) {
      throw new AgentTeamRunValidationError(
        "The confirmed composition no longer has a complete pending instance roster"
      );
    }
    const parts = roster.map((line) => {
      const part = byLine.get(line)!;
      return { ...part, nodeId: nodeIdFor(line), line };
    });

    const nodes = parts.map((part) => ({
      instanceId: part.instanceId,
      nodeId: part.nodeId,
      title: mission
        ? (part.nodeId === managerNodeId ? "Менеджер" : "Исполнитель") + " · " + part.line
        : `Part ${part.line}`,
      goal: mission ? `${mission.goal}\n\nЗадача участника: ${part.goal}` : part.goal,
      ...(part.nodeId === managerNodeId
        ? {
            dependsOn: parts
              .filter((worker) => worker.nodeId !== managerNodeId)
              .map((worker) => worker.nodeId),
            requiresCritic: true as const
          }
        : {})
    }));
    if (nodes.some((node) => node.goal.length > MAX_PART_GOAL || node.title.length > 160))
      throw new AgentTeamRunValidationError(
        "Mission or blueprint instructions exceed the DAG limits"
      );

    const created = this.#graph.createOrGet({
      ownerId: identity.owner_id,
      actorId: identity.actor_id,
      projectId,
      compositionId,
      ...(mission ? { runKey: mission.runKey, title: mission.goal.slice(0, 120) } : {}),
      parts: nodes
    });
    this.#sqlite.exec("SAVEPOINT activate_team_parts");
    try {
      // The DAG is committed by Work before this transaction. A crash in between
      // is replayed with the same run key. The part roster commits as a unit.
      const current = this.#parts(identity, projectId, compositionId, created.graphId, []);
      if (!current.length) {
        const insert = this.#sqlite.prepare(
          `INSERT INTO agent_team_parts
            (owner_id, project_id, composition_id, graph_id, instance_id, node_id,
             status, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, 'active', ?, ?)`
        );
        for (const part of parts) {
          const instance = this.#instances.getInstance(identity, projectId, part.instanceId)!;
          const instanceId =
            mission ||
            this.#sqlite
              .prepare(
                "SELECT 1 FROM agent_team_parts WHERE owner_id=? AND project_id=? AND composition_id=? AND instance_id=?"
              )
              .get(identity.owner_id, projectId, compositionId, part.instanceId)
              ? this.#instances.proposeRoot(identity, {
                  project_id: projectId,
                  blueprint_ref: {
                    id: instance.blueprint.blueprint_id,
                    version: instance.blueprint.version
                  }
                }).instance_id
              : part.instanceId;
          insert.run(
            identity.owner_id,
            projectId,
            compositionId,
            created.graphId,
            instanceId,
            part.nodeId,
            timestamp,
            timestamp
          );
        }
      }
      this.#sqlite.exec("RELEASE activate_team_parts");
    } catch (error) {
      this.#sqlite.exec("ROLLBACK TO activate_team_parts; RELEASE activate_team_parts");
      throw error;
    }
    return {
      composition_id: compositionId,
      graph_id: created.graphId,
      ...(managerNodeId ? { manager_node_id: managerNodeId } : {}),
      parts: this.#parts(identity, projectId, compositionId, created.graphId, created.nodes),
      execution_status: "awaiting_owner_run"
    };
  }

  replaceFailedPart(
    identity: AgentInstanceIdentity,
    projectId: string,
    compositionId: string,
    graphId: string,
    nodeId: string,
    expectedInstance: string,
    recordResult?: (workId: string | null, replacedAt: string) => void
  ): { instance_id: string } {
    // Claim and replace the canonical part together. An identical retry after
    // a lost response observes the already-created instance.
    this.#sqlite.exec("BEGIN IMMEDIATE");
    try {
      const scope = [identity.owner_id, projectId, compositionId, graphId, nodeId];
      const part = this.#sqlite
        .prepare(
          `SELECT instance_id FROM agent_team_parts
         WHERE owner_id=? AND project_id=? AND composition_id=? AND graph_id=? AND node_id=?
           AND status='active'`
        )
        .get(...scope) as { instance_id: string } | undefined;
      if (!part) throw new AgentTeamRunNotFoundError("Team part was not found");
      const current = this.#instances.getInstance(identity, projectId, part.instance_id);
      if (!current) throw new AgentTeamRunNotFoundError("Agent instance was not found");
      let result = part;
      if (part.instance_id !== expectedInstance) {
        // A matching blueprint alone cannot establish that this was a retry:
        // other missions may have independent instances of the same blueprint.
        const replaced = this.#sqlite
          .prepare(
            `SELECT 1 FROM agent_team_parts
             WHERE owner_id=? AND project_id=? AND composition_id=? AND graph_id=? AND node_id=?
               AND instance_id=? AND status='failed'`
          )
          .get(...scope, expectedInstance);
        if (!replaced) throw new AgentTeamRunNotFoundError("Team part was not found");
      } else {
        const node = this.#graph
          .nodesOf(graphId, identity.owner_id, projectId)
          .find(({ id }) => id === nodeId);
        if (node?.status !== "failed")
          throw new AgentTeamRunValidationError("Only a failed part can be replaced");
        const replacement = this.#instances.proposeRoot(identity, {
          project_id: projectId,
          blueprint_ref: { id: current.blueprint.blueprint_id, version: current.blueprint.version }
        });
        const at = this.#timestamp();
        this.#sqlite
          .prepare(
            `UPDATE agent_team_parts SET status='failed', updated_at=?
             WHERE owner_id=? AND project_id=? AND composition_id=? AND graph_id=? AND node_id=?
               AND instance_id=? AND status='active'`
          )
          .run(at, ...scope, expectedInstance);
        this.#sqlite
          .prepare(
            `INSERT INTO agent_team_parts
               (owner_id, project_id, composition_id, graph_id, node_id, instance_id,
                status, created_at, updated_at)
             VALUES (?, ?, ?, ?, ?, ?, 'active', ?, ?)`
          )
          .run(...scope, replacement.instance_id, at, at);
        // Keep the mission's result summary and the new binding in one SQLite commit.
        recordResult?.(node.workId, at);
        result = { instance_id: replacement.instance_id };
      }
      this.#sqlite.exec("COMMIT");
      return result;
    } catch (error) {
      this.#sqlite.exec("ROLLBACK");
      throw error;
    }
  }

  #existingGraph(
    identity: AgentInstanceIdentity,
    projectId: string,
    compositionId: string,
    runKey?: string
  ): string | undefined {
    const row = this.#sqlite
      .prepare(
        `SELECT p.graph_id FROM agent_team_parts p
       LEFT JOIN work_dags d ON d.id=p.graph_id AND d.owner_id=p.owner_id AND d.project_id=p.project_id
       WHERE p.owner_id=? AND p.project_id=? AND p.composition_id=? AND p.status='active'
         AND (d.client_request_id=? OR (d.id IS NULL AND ?=1))
       LIMIT 1`
      )
      .get(
        identity.owner_id,
        projectId,
        compositionId,
        runKey ?? `team:${compositionId}`,
        runKey ? 0 : 1
      ) as { graph_id: string } | undefined;
    return row?.graph_id;
  }

  parts(
    identity: AgentInstanceIdentity,
    projectId: string,
    compositionId: string,
    graphId = this.#existingGraph(identity, projectId, compositionId)
  ): AgentTeamPartsResponse {
    if (!graphId) return { parts: [] };
    const nodes = this.#graph.nodesOf(graphId, identity.owner_id, projectId);
    return { parts: this.#parts(identity, projectId, compositionId, graphId, nodes) };
  }

  // Status and artifact counts come from the DAG nodes' bound child Work and
  // the immutable published artifact versions — no status is trusted from the
  // parts table alone.
  #parts(
    identity: AgentInstanceIdentity,
    projectId: string,
    compositionId: string,
    graphId: string,
    nodes: TeamGraphNode[]
  ): AgentTeamPart[] {
    const rows = this.#sqlite
      .prepare(
        `SELECT instance_id, node_id, updated_at FROM agent_team_parts
         WHERE owner_id = ? AND project_id = ? AND composition_id = ? AND graph_id = ?
           AND status='active' ORDER BY node_id`
      )
      .all(identity.owner_id, projectId, compositionId, graphId) as Array<{
      instance_id: string;
      node_id: string;
      updated_at: string;
    }>;
    const byNode = new Map(nodes.map((node) => [node.id, node]));
    return rows.map((row) => {
      const node = byNode.get(row.node_id);
      const artifactCount = node?.workId
        ? this.#runtime
            .artifacts(projectId, identity.owner_id, node.workId)
            .filter((artifact) => artifact.published).length
        : 0;
      return {
        instance_id: row.instance_id,
        node_id: row.node_id,
        status: this.#statusOf(node?.status),
        artifact_count: artifactCount,
        updated_at: row.updated_at
      };
    });
  }

  #statusOf(nodeStatus: string | undefined): AgentTeamPart["status"] {
    if (nodeStatus === "completed") return "completed";
    if (nodeStatus === "failed") return "failed";
    if (nodeStatus === "cancelled") return "cancelled";
    return "active";
  }

  #timestamp(): string {
    const now = this.#now();
    if (!Number.isFinite(now)) throw new AgentTeamRunValidationError("Invalid store clock");
    return new Date(now).toISOString();
  }
}
