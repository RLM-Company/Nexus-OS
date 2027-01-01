import { watchContext, saveWatch, type WatchRecord } from "./stars-watch-store.js";
import type {
  StarsAutomaticEvaluationReceipt,
  StarsProactiveAction,
  StarsProactiveInput,
  StarsProactivePage,
  StarsProactiveRule,
  OrganizationInitiativeActionApply,
  OrganizationInitiativeActionReceipt
} from "@cosmora/contracts";
import {
  memoryContainsCredential,
  type OrganizationMemoryCreate,
  type OrganizationMemoryUpdate,
  type OrganizationMemoryDelete,
  type OrganizationMemoryEntry,
  type OrganizationMemoryPage,
  type OrganizationMemoryScope,
  type SharedOrganizationMemoryPage
} from "@cosmora/contracts";
import type {
  OrganizationMembership,
  OrganizationMemberInvite,
  OrganizationMemberPage,
  OrganizationMemberWorkspace
} from "@cosmora/contracts";
import type {
  OrganizationMeeting,
  OrganizationMeetingInput,
  OrganizationMeetingEvent,
  OrganizationMeetingTurnApply,
  OrganizationMeetingRoundRequest,
  OrganizationMeetingRoundStop,
  OrganizationMeetingRoundReceipt,
  OrganizationMeetingResolutionApply,
  OrganizationMeetingPage
} from "@cosmora/contracts";
import type {
  OrganizationTaskPlan,
  OrganizationTaskPlanInput,
  OrganizationTaskUpdate,
  OrganizationTaskTransfer,
  OrganizationOpenTask,
  OrganizationHandover,
  OrganizationTaskRebase
} from "@cosmora/contracts";
import { createHash, randomUUID } from "node:crypto";
import {
  isStarsOrganizationScope,
  STARS_ORGANIZATION_PREFIX,
  type StarsOrganization,
  type StarsOrganizationInput,
  type OrganizationAgentHistoryPage,
  type OrganizationAgentRevisionState,
  type OrganizationMessage,
  type OrganizationMessageInput,
  type OrganizationMessagePage,
  type OrganizationMessageRecipient
} from "@cosmora/contracts";
import type { DatabaseSync } from "node:sqlite";
import type { OrganizationCanvasView, OrganizationCanvasUpdate } from "@cosmora/contracts";
import { automationTransaction } from "./project-automation-store.js";

/** Durable, versioned Stars team compositions. Each version is immutable;
 * history is kept so older missions resolve the roster they started with. */
export type StoredStarsOrg = {
  team_scope: string;
  version: number;
  nodes: Array<{
    id: string;
    role: string;
    manager_id: string | null;
    responsibility_zones: string[];
    project_ids: string[];
    status: "active" | "paused" | "removed";
    effective_from: string;
    agent_config?: {
      name?: string;
      instructions?: string;
      allowed_models?: string[];
      tools?: string[];
      skills?: string[];
      sources?: string[];
    };
  }>;
  checksum: string;
};
export class StarsOrgStoreConflict extends Error {
  constructor(readonly code: "STALE_VERSION" | "NOT_FOUND") {
    super(code);
  }
}
export class StarsOrganizationStoreError extends Error {
  constructor(
    readonly code:
      | "OWNER_DATA_FENCED"
      | "STALE_VERSION"
      | "NOT_FOUND"
      | "REQUEST_CONFLICT"
      | "PLAN_STARS_AGENT_LIMIT"
      | "AGENT_HAS_OPEN_TASKS"
      | "AGENT_HAS_ACTIVE_WORK"
      | "TASK_PLAN_ALREADY_STAGED",
    readonly tasks?: OrganizationOpenTask[]
  ) {
    super(code);
  }
}
export class StarsOrgStore {
  constructor(
    private readonly sqlite: DatabaseSync,
    private readonly options: { maxOwnerAgents?: (ownerId: string) => number | null } = {}
  ) {}

  /** Count only current organization revisions, never historical snapshots. */
  private assertAgentCapacity(
    ownerId: string,
    teamScope: string,
    configuration: StarsOrganizationInput
  ): void {
    const cap = this.options.maxOwnerAgents?.(ownerId);
    if (cap === undefined || cap === null) return;
    if (!Number.isSafeInteger(cap) || cap < 0)
      throw new StarsOrganizationStoreError("PLAN_STARS_AGENT_LIMIT");
    const count = (input: StarsOrganizationInput) =>
      input.participants.filter((p) => p.kind === "agent" && p.status !== "retired").length;
    const current = this.organization(teamScope, ownerId);
    const others = this.sqlite
      .prepare(
        `SELECT COUNT(*) AS count FROM stars_org_snapshots s
         JOIN json_each(s.state_json, '$.configuration.participants') p
         WHERE s.owner_id=? AND s.team_scope LIKE ? AND s.team_scope<>?
           AND s.version=(SELECT MAX(t.version) FROM stars_org_snapshots t
             WHERE t.owner_id=s.owner_id AND t.team_scope=s.team_scope)
           AND json_extract(p.value, '$.kind')='agent'
           AND COALESCE(json_extract(p.value, '$.status'),'active')<>'retired'`
      )
      .get(ownerId, STARS_ORGANIZATION_PREFIX + "%", teamScope) as { count: number };
    const prior = current ? count(current.configuration) : 0;
    const next = count(configuration);
    // Downgrades do not erase agents; existing over-cap owners can reduce
    // or maintain their count, but cannot increase it.
    if (next > prior && others.count + next > cap)
      throw new StarsOrganizationStoreError("PLAN_STARS_AGENT_LIMIT");
  }

  organizationCanvas(teamScope: string, ownerId: string): OrganizationCanvasView {
    const org = this.organization(teamScope, ownerId);
    if (!org) throw new StarsOrganizationStoreError("NOT_FOUND");
    const row = this.sqlite
      .prepare(
        "SELECT version,organization_version,canvas_json,changed_at FROM stars_team_canvas WHERE owner_id=? AND team_scope=?"
      )
      .get(ownerId, teamScope) as
      | { version: number; organization_version: number; canvas_json: string; changed_at: string }
      | undefined;
    return {
      team_scope: teamScope,
      version: row?.version ?? 0,
      organization_version: org.version,
      canvas: row
        ? (JSON.parse(row.canvas_json) as OrganizationCanvasView["canvas"])
        : { nodes: [], edges: [], viewport: { zoom: 1, x: 0, y: 0 } },
      changed_at: row?.changed_at ?? null
    };
  }

  saveOrganizationCanvas(
    teamScope: string,
    ownerId: string,
    input: OrganizationCanvasUpdate
  ): OrganizationCanvasView {
    return this.#organizationTransaction(ownerId, () => {
      const current = this.organizationCanvas(teamScope, ownerId);
      if (
        current.version !== input.expected_version ||
        current.organization_version !== input.expected_organization_version
      )
        throw new StarsOrganizationStoreError("STALE_VERSION");
      const org = this.organization(teamScope, ownerId)!;
      const active = new Set(
        org.configuration.participants
          .filter((p) => p.status !== "retired" && !p.archived)
          .map((p) => p.id)
      );
      const nodes = new Map(input.canvas.nodes.map((n) => [n.participant_id, n]));
      const edges = new Set(input.canvas.edges.map((e) => e.id));
      if (
        nodes.size !== input.canvas.nodes.length ||
        edges.size !== input.canvas.edges.length ||
        input.canvas.nodes.some(
          (n) =>
            !active.has(n.participant_id) ||
            n.satellite_of === n.participant_id ||
            (n.satellite_of && !active.has(n.satellite_of))
        ) ||
        input.canvas.edges.some((e) => e.from === e.to || !active.has(e.from) || !active.has(e.to))
      )
        throw new StarsOrganizationStoreError("REQUEST_CONFLICT");
      for (const node of nodes.values()) {
        const seen = new Set([node.participant_id]);
        let parent = node.satellite_of;
        while (parent) {
          if (seen.has(parent)) throw new StarsOrganizationStoreError("REQUEST_CONFLICT");
          seen.add(parent);
          parent = nodes.get(parent)?.satellite_of ?? null;
        }
      }
      const at = new Date().toISOString();
      this.sqlite
        .prepare(
          `INSERT INTO stars_team_canvas(owner_id,team_scope,version,organization_version,canvas_json,changed_at)
        VALUES(?,?,?,?,?,?) ON CONFLICT(owner_id,team_scope) DO UPDATE SET version=excluded.version,organization_version=excluded.organization_version,canvas_json=excluded.canvas_json,changed_at=excluded.changed_at`
        )
        .run(
          ownerId,
          teamScope,
          current.version + 1,
          org.version,
          JSON.stringify(input.canvas),
          at
        );
      return this.organizationCanvas(teamScope, ownerId);
    });
  }

  current(teamScope: string, ownerId: string): StoredStarsOrg | null {
    if (isStarsOrganizationScope(teamScope)) return null;
    const row = this.sqlite
      .prepare(
        "SELECT state_json FROM stars_org_snapshots WHERE team_scope=? AND owner_id=? ORDER BY version DESC LIMIT 1"
      )
      .get(teamScope, ownerId) as { state_json: string } | undefined;
    return row ? (JSON.parse(row.state_json) as StoredStarsOrg) : null;
  }

  version(teamScope: string, ownerId: string, version: number): StoredStarsOrg | null {
    if (isStarsOrganizationScope(teamScope)) return null;
    const row = this.sqlite
      .prepare(
        "SELECT state_json FROM stars_org_snapshots WHERE team_scope=? AND owner_id=? AND version=?"
      )
      .get(teamScope, ownerId, version) as { state_json: string } | undefined;
    return row ? (JSON.parse(row.state_json) as StoredStarsOrg) : null;
  }

  /** Save only the exact next version. A failed insert writes nothing. */
  save(next: StoredStarsOrg, ownerId: string, expectedVersion: number): StoredStarsOrg {
    if (isStarsOrganizationScope(next.team_scope)) throw new StarsOrgStoreConflict("STALE_VERSION");
    const current = this.current(next.team_scope, ownerId);
    if ((current?.version ?? 0) !== expectedVersion || next.version !== expectedVersion + 1)
      throw new StarsOrgStoreConflict("STALE_VERSION");
    const at = new Date().toISOString();
    this.sqlite
      .prepare(
        "INSERT INTO stars_org_snapshots(team_scope,owner_id,version,state_json,created_at) VALUES(?,?,?,?,?)"
      )
      .run(next.team_scope, ownerId, next.version, JSON.stringify(next), at);
    return next;
  }

  #checkOrganizationFence(ownerId: string): void {
    if (
      this.sqlite
        .prepare("SELECT 1 FROM kosmora_owner_data_lifecycle WHERE owner_id=? AND state<>'active'")
        .get(ownerId)
    )
      throw new StarsOrganizationStoreError("OWNER_DATA_FENCED");
  }

  #organizationTransaction<T>(ownerId: string, run: () => T): T {
    return automationTransaction(this.sqlite, () => {
      this.#checkOrganizationFence(ownerId);
      return run();
    });
  }

  organization(teamScope: string, ownerId: string, version?: number): StarsOrganization | null {
    this.#checkOrganizationFence(ownerId);
    if (!isStarsOrganizationScope(teamScope)) return null;
    const row = (
      version === undefined
        ? this.sqlite
            .prepare(
              "SELECT state_json FROM stars_org_snapshots WHERE team_scope=? AND owner_id=? ORDER BY version DESC LIMIT 1"
            )
            .get(teamScope, ownerId)
        : this.sqlite
            .prepare(
              "SELECT state_json FROM stars_org_snapshots WHERE team_scope=? AND owner_id=? AND version=?"
            )
            .get(teamScope, ownerId, version)
    ) as { state_json: string } | undefined;
    if (!row) return null;
    const stored = JSON.parse(row.state_json) as StarsOrganization;
    if (stored.kind !== "organization_draft_v1" || stored.team_scope !== teamScope)
      throw new StarsOrganizationStoreError("REQUEST_CONFLICT");
    return stored;
  }

  organizationAgentHistory(
    teamScope: string,
    ownerId: string,
    participantId: string,
    before?: number
  ): OrganizationAgentHistoryPage {
    const current = this.organization(teamScope, ownerId);
    if (!current || !current.configuration.participants.some((p) => p.id === participantId))
      throw new StarsOrganizationStoreError("NOT_FOUND");
    const rows = this.sqlite
      .prepare(
        `SELECT state_json FROM stars_org_snapshots
        WHERE owner_id=? AND team_scope=? AND version<?
        ORDER BY version DESC LIMIT 21`
      )
      .all(ownerId, teamScope, before ?? current.version + 1) as Array<{ state_json: string }>;
    const records = rows.map((r) => JSON.parse(r.state_json) as StarsOrganization);
    const state = (record?: StarsOrganization): OrganizationAgentRevisionState | null => {
      const participant = record?.configuration.participants.find((p) => p.id === participantId);
      if (!record || !participant) return null;
      return {
        participant,
        assignments: record.configuration.assignments.filter(
          (a) => a.participant_id === participantId
        )
      };
    };
    const items: OrganizationAgentHistoryPage["items"] = [];
    for (const [index, record] of records.slice(0, 20).entries()) {
      const previous = state(records[index + 1]);
      const next = state(record);
      if (JSON.stringify(previous) === JSON.stringify(next)) continue;
      items.push({
        version: record.version,
        changed_by: record.changed_by,
        changed_at: record.changed_at,
        before: previous,
        after: next
      });
    }
    return {
      items,
      next_cursor: records.length > 20 ? records[19]!.version : null
    };
  }

  listOrganizations(ownerId: string, after = "") {
    this.#checkOrganizationFence(ownerId);
    const rows = this.sqlite
      .prepare(
        `SELECT s.team_scope, s.version,
        json_extract(s.state_json, '$.configuration.name') AS name,
        json_extract(s.state_json, '$.changed_at') AS changed_at
        FROM stars_org_snapshots s
        WHERE s.owner_id=? AND s.team_scope>? AND s.team_scope LIKE ?
          AND json_extract(s.state_json, '$.kind')='organization_draft_v1'
          AND s.version=(SELECT MAX(t.version) FROM stars_org_snapshots t
            WHERE t.owner_id=s.owner_id AND t.team_scope=s.team_scope)
        ORDER BY s.team_scope LIMIT 101`
      )
      .all(ownerId, after, STARS_ORGANIZATION_PREFIX + "%") as Array<{
      team_scope: string;
      version: number;
      name: string;
      changed_at: string;
    }>;
    const items = rows.slice(0, 100);
    return { items, next_cursor: rows.length > 100 ? items.at(-1)!.team_scope : null };
  }

  createOrganization(
    ownerId: string,
    actorId: string,
    clientRequestId: string,
    configuration: StarsOrganizationInput
  ): StarsOrganization {
    const teamScope =
      STARS_ORGANIZATION_PREFIX +
      createHash("sha256")
        .update(JSON.stringify([ownerId, clientRequestId]))
        .digest("hex");
    return this.#organizationTransaction(ownerId, () => {
      const first = this.organization(teamScope, ownerId, 1);
      if (first) {
        if (JSON.stringify(first.configuration) !== JSON.stringify(configuration))
          throw new StarsOrganizationStoreError("REQUEST_CONFLICT");
        return first;
      }
      return this.#insertOrganization(teamScope, ownerId, actorId, 1, configuration);
    });
  }

  /** Check every revision path in the same transaction as the roster update. */
  #openAgentTasks(
    current: StarsOrganization,
    next: StarsOrganizationInput,
    ownerId: string
  ): OrganizationOpenTask[] {
    const nextPeople = new Map(next.participants.map((p) => [p.id, p]));
    const unavailable = current.configuration.participants.filter((p) => {
      const updated = nextPeople.get(p.id);
      return (
        p.status !== "retired" &&
        (updated?.status === "retired" || (!p.archived && updated?.archived === true))
      );
    });
    if (!unavailable.length) return [];
    const participantIds = new Set(unavailable.map((p) => p.id));
    const assignments = new Map(
      current.configuration.assignments.map((a) => [a.id, a.participant_id])
    );
    // A plan report is not proof that a running execution has stopped.
    const work = this.sqlite
      .prepare(
        `SELECT DISTINCT COALESCE(
          json_extract(w.state_json,'$.dag_binding.organization_reassignment.participant_id'),
          json_extract(a.value,'$.participant_id')) AS participant_id
        FROM manager_work w JOIN work_dags d
          ON d.id=json_extract(w.state_json,'$.dag_binding.graph_id')
          AND d.owner_id=w.owner_id AND d.project_id=w.project_id
        JOIN json_each(d.state_json,'$.organization_stage.assignments') a
          ON json_extract(a.value,'$.node_id')=json_extract(w.state_json,'$.dag_binding.node_id')
        WHERE w.owner_id=? AND json_extract(d.state_json,'$.organization_stage.team_scope')=?
          AND json_extract(w.state_json,'$.status') NOT IN ('completed','failed','cancelled')`
      )
      .all(ownerId, current.team_scope) as Array<{ participant_id: string }>;
    if (work.some((row) => participantIds.has(row.participant_id)))
      throw new StarsOrganizationStoreError("AGENT_HAS_ACTIVE_WORK");

    const tasks: NonNullable<StarsOrganizationStoreError["tasks"]> = [];
    let cursor: string | undefined;
    do {
      const page = this.organizationTaskPlans(current.team_scope, ownerId, cursor);
      for (const plan of page.items) {
        const reported = new Set(plan.reports.map((report) => report.node_id));
        for (const node of plan.input.nodes) {
          const participantId = assignments.get(node.assignment_id);
          if (participantId && participantIds.has(participantId) && !reported.has(node.id))
            tasks.push({
              participant_id: participantId,
              plan_id: plan.id,
              plan_title: plan.input.title,
              plan_version: plan.version,
              node_id: node.id,
              title: node.title
            });
        }
      }
      cursor = page.next_cursor ?? undefined;
    } while (cursor);
    return tasks;
  }

  replaceOrganization(
    teamScope: string,
    ownerId: string,
    actorId: string,
    expectedVersion: number,
    configuration: StarsOrganizationInput,
    receipt?: StarsOrganization["management_receipt"],
    handover?: {
      input: OrganizationHandover;
      transfer: Parameters<StarsOrgStore["transferOrganizationTask"]>[5];
      rebase: Parameters<StarsOrgStore["rebaseOrganizationTaskPlan"]>[5];
    }
  ): StarsOrganization {
    return this.#organizationTransaction(ownerId, () => {
      const current = this.organization(teamScope, ownerId);
      if (!current) throw new StarsOrganizationStoreError("NOT_FOUND");
      if (current.version !== expectedVersion)
        throw new StarsOrganizationStoreError("STALE_VERSION");
      const tasks = this.#openAgentTasks(current, configuration, ownerId);
      if (tasks.length && !handover)
        throw new StarsOrganizationStoreError("AGENT_HAS_OPEN_TASKS", tasks);
      // The owner confirms the exact preview. New tasks, changed reports or a
      // staged graph invalidate the operation, including earlier transfers.
      const versions = new Map<string, number>();
      if (handover) {
        const { input, transfer } = handover;
        if (receipt || actorId !== ownerId || !input.confirm || !tasks.length)
          throw new StarsOrganizationStoreError("REQUEST_CONFLICT");
        const key = (t: OrganizationHandover["tasks"][number]) =>
          JSON.stringify([t.plan_id, t.node_id, t.plan_version]);
        const selected = new Set(input.tasks.map(key));
        if (tasks.length !== input.tasks.length || tasks.some((t) => !selected.has(key(t))))
          throw new StarsOrganizationStoreError("STALE_VERSION");
        for (const task of tasks) {
          const updated = this.transferOrganizationTask(
            teamScope,
            ownerId,
            actorId,
            task.plan_id,
            {
              expected_organization_version: expectedVersion,
              expected_plan_version: versions.get(task.plan_id) ?? task.plan_version,
              node_id: task.node_id,
              assignment_id: input.assignment_id,
              reason: "Owner-confirmed roster handover",
              confirm: true
            },
            transfer
          );
          versions.set(task.plan_id, updated.version);
        }
      }
      // A management/template proposal must not silently erase or expand an
      // owner-set budget; only an explicit organization edit may change it.
      if (
        receipt &&
        (JSON.stringify(current.configuration.resource_limits) !==
          JSON.stringify(configuration.resource_limits) ||
          current.configuration.participants.some(
            (old) =>
              JSON.stringify(old.resource_limits) !==
              JSON.stringify(
                configuration.participants.find((p) => p.id === old.id)?.resource_limits
              )
          ) ||
          configuration.participants.some(
            (p) =>
              p.resource_limits &&
              !current.configuration.participants.some((old) => old.id === p.id)
          ))
      )
        throw new StarsOrganizationStoreError("REQUEST_CONFLICT");
      const next = this.#insertOrganization(
        teamScope,
        ownerId,
        actorId,
        expectedVersion + 1,
        configuration,
        receipt
      );
      if (handover) {
        for (const [id, version] of versions)
          this.rebaseOrganizationTaskPlan(
            teamScope,
            ownerId,
            actorId,
            id,
            {
              expected_plan_version: version,
              expected_organization_version: next.version,
              confirm: true
            },
            handover.rebase
          );
      }
      return next;
    });
  }

  recordOrganizationMessage(
    teamScope: string,
    ownerId: string,
    actorId: string,
    input: OrganizationMessageInput,
    resolve: (
      organization: StarsOrganization,
      input: OrganizationMessageInput
    ) => OrganizationMessageRecipient[],
    internalMeetingResolution = false
  ): OrganizationMessage {
    return automationTransaction(this.sqlite, () => {
      this.#checkOrganizationFence(ownerId);
      const current = this.organization(teamScope, ownerId);
      if (!current) throw new StarsOrganizationStoreError("NOT_FOUND");
      const prior = this.sqlite
        .prepare(
          "SELECT request_json,message_json,sequence FROM stars_organization_messages WHERE owner_id=? AND team_scope=? AND client_request_id=?"
        )
        .get(ownerId, teamScope, input.client_request_id) as
        { request_json: string; message_json: string; sequence: number } | undefined;
      // Build the request explicitly from schema-validated fields. The actor is
      // trusted session identity, never an address supplied by the requester.
      if (
        input.client_request_id.startsWith("agent-msg-") ||
        input.client_request_id.startsWith("meeting-resolution-msg-") !== internalMeetingResolution
      )
        throw new StarsOrganizationStoreError("REQUEST_CONFLICT");
      const requestJson = JSON.stringify([
        actorId,
        input.expected_version,
        input.target,
        input.text
      ]);
      if (prior) {
        if (prior.request_json !== requestJson)
          throw new StarsOrganizationStoreError("REQUEST_CONFLICT");
        return {
          ...(JSON.parse(prior.message_json) as Omit<OrganizationMessage, "sequence">),
          sequence: prior.sequence
        };
      }
      if (current.version !== input.expected_version)
        throw new StarsOrganizationStoreError("STALE_VERSION");
      const message: Omit<OrganizationMessage, "sequence"> = {
        team_scope: teamScope,
        organization_version: current.version,
        client_request_id: input.client_request_id,
        author: { kind: "owner", actor_id: actorId },
        target: input.target,
        recipients: resolve(current, input),
        text: input.text,
        created_at: new Date().toISOString(),
        delivery_status: "recorded",
        execution_enabled: false
      };
      const result = this.sqlite
        .prepare(
          "INSERT INTO stars_organization_messages(owner_id,team_scope,client_request_id,organization_version,request_json,message_json,created_at) VALUES(?,?,?,?,?,?,?)"
        )
        .run(
          ownerId,
          teamScope,
          input.client_request_id,
          current.version,
          requestJson,
          JSON.stringify(message),
          message.created_at
        );
      return { ...message, sequence: Number(result.lastInsertRowid) };
    });
  }

  organizationMessages(
    teamScope: string,
    ownerId: string,
    before?: number
  ): OrganizationMessagePage {
    if (!this.organization(teamScope, ownerId)) throw new StarsOrganizationStoreError("NOT_FOUND");
    const rows = this.sqlite
      .prepare(
        "SELECT sequence,message_json FROM stars_organization_messages WHERE owner_id=? AND team_scope=? AND sequence<? ORDER BY sequence DESC LIMIT 51"
      )
      .all(ownerId, teamScope, before ?? Number.MAX_SAFE_INTEGER) as Array<{
      sequence: number;
      message_json: string;
    }>;
    const items = rows.slice(0, 50).map((row) => ({
      ...(JSON.parse(row.message_json) as Omit<OrganizationMessage, "sequence">),
      sequence: row.sequence
    }));
    return { items, next_cursor: rows.length > 50 ? items.at(-1)!.sequence : null };
  }

  createOrganizationTaskPlan(
    teamScope: string,
    ownerId: string,
    actorId: string,
    input: OrganizationTaskPlanInput,
    validate: (org: StarsOrganization, input: OrganizationTaskPlanInput) => void,
    origin?: NonNullable<OrganizationTaskPlan["manager_origin"]>,
    initiative?: NonNullable<OrganizationTaskPlan["initiative_origin"]>,
    meetingTurn?: NonNullable<OrganizationTaskPlan["meeting_turn_origin"]>
  ): OrganizationTaskPlan {
    return automationTransaction(this.sqlite, () => {
      this.#checkOrganizationFence(ownerId);
      if (
        input.client_request_id.startsWith("manager-plan-") !== Boolean(origin) ||
        input.client_request_id.startsWith("initiative-plan-") !== Boolean(initiative) ||
        input.client_request_id.startsWith("meeting-plan-") !== Boolean(meetingTurn) ||
        [origin, initiative, meetingTurn].filter(Boolean).length > 1
      )
        throw new StarsOrganizationStoreError("REQUEST_CONFLICT");
      const current = this.organization(teamScope, ownerId);
      if (!current) throw new StarsOrganizationStoreError("NOT_FOUND");
      const provenance = origin ?? initiative ?? meetingTurn;
      const fingerprint = JSON.stringify(
        provenance ? [actorId, input, provenance] : [actorId, input]
      );
      const prior = this.sqlite
        .prepare(
          "SELECT request_json,state_json FROM stars_organization_task_plans WHERE owner_id=? AND team_scope=? AND client_request_id=?"
        )
        .get(ownerId, teamScope, input.client_request_id) as
        { request_json: string; state_json: string } | undefined;
      if (prior) {
        if (prior.request_json !== fingerprint)
          throw new StarsOrganizationStoreError("REQUEST_CONFLICT");
        return JSON.parse(prior.state_json) as OrganizationTaskPlan;
      }
      if (current.version !== input.expected_version)
        throw new StarsOrganizationStoreError("STALE_VERSION");
      validate(current, input);
      const plan: OrganizationTaskPlan = {
        id: randomUUID(),
        team_scope: teamScope,
        organization_version: current.version,
        version: 1,
        input,
        created_by: actorId,
        ...(origin ? { manager_origin: origin } : {}),
        ...(initiative ? { initiative_origin: initiative } : {}),
        ...(meetingTurn ? { meeting_turn_origin: meetingTurn } : {}),
        created_at: new Date().toISOString(),
        reports: []
      };
      this.sqlite
        .prepare(
          "INSERT INTO stars_organization_task_plans(id,owner_id,team_scope,organization_version,client_request_id,version,request_json,state_json) VALUES(?,?,?,?,?,?,?,?)"
        )
        .run(
          plan.id,
          ownerId,
          teamScope,
          current.version,
          input.client_request_id,
          1,
          fingerprint,
          JSON.stringify(plan)
        );
      return plan;
    });
  }

  withOrganizationTaskPlan<T>(
    teamScope: string,
    ownerId: string,
    id: string,
    expectedOrganizationVersion: number,
    expectedPlanVersion: number,
    action: (plan: OrganizationTaskPlan, org: StarsOrganization) => T
  ): T {
    return this.#organizationTransaction(ownerId, () => {
      const org = this.organization(teamScope, ownerId);
      if (!org) throw new StarsOrganizationStoreError("NOT_FOUND");
      const row = this.sqlite
        .prepare(
          "SELECT state_json FROM stars_organization_task_plans WHERE owner_id=? AND team_scope=? AND id=?"
        )
        .get(ownerId, teamScope, id) as { state_json: string } | undefined;
      if (!row) throw new StarsOrganizationStoreError("NOT_FOUND");
      const plan = JSON.parse(row.state_json) as OrganizationTaskPlan;
      if (org.version !== expectedOrganizationVersion || plan.version !== expectedPlanVersion)
        throw new StarsOrganizationStoreError("STALE_VERSION");
      return action(plan, org);
    });
  }

  organizationTaskPlans(teamScope: string, ownerId: string, after = "") {
    if (!this.organization(teamScope, ownerId)) throw new StarsOrganizationStoreError("NOT_FOUND");
    const rows = this.sqlite
      .prepare(
        "SELECT id,state_json FROM stars_organization_task_plans WHERE owner_id=? AND team_scope=? AND id>? ORDER BY id LIMIT 21"
      )
      .all(ownerId, teamScope, after) as Array<{ id: string; state_json: string }>;
    return {
      items: rows.slice(0, 20).map((r) => JSON.parse(r.state_json) as OrganizationTaskPlan),
      next_cursor: rows.length > 20 ? rows[19]!.id : null
    };
  }

  #assertUnstagedTaskPlan(ownerId: string, teamScope: string, id: string): void {
    const staged = this.sqlite
      .prepare(
        `SELECT 1 FROM work_dags WHERE owner_id=?
          AND json_extract(state_json,'$.organization_stage.team_scope')=?
          AND json_extract(state_json,'$.organization_stage.plan_id')=? LIMIT 1`
      )
      .get(ownerId, teamScope, id);
    if (staged) throw new StarsOrganizationStoreError("TASK_PLAN_ALREADY_STAGED");
  }

  rebaseOrganizationTaskPlan(
    teamScope: string,
    ownerId: string,
    actorId: string,
    id: string,
    request: OrganizationTaskRebase,
    validate: (
      plan: OrganizationTaskPlan,
      org: StarsOrganization,
      request: OrganizationTaskRebase
    ) => void
  ): OrganizationTaskPlan {
    return this.withOrganizationTaskPlan(
      teamScope,
      ownerId,
      id,
      request.expected_organization_version,
      request.expected_plan_version,
      (plan, org) => {
        if (actorId !== ownerId) throw new StarsOrganizationStoreError("REQUEST_CONFLICT");
        validate(plan, org, request);
        this.#assertUnstagedTaskPlan(ownerId, teamScope, id);
        const next: OrganizationTaskPlan = {
          ...plan,
          version: plan.version + 1,
          organization_version: org.version,
          input: { ...plan.input, expected_version: org.version },
          rebases: [
            ...(plan.rebases ?? []),
            {
              from_organization_version: plan.organization_version,
              to_organization_version: org.version,
              plan_version: plan.version + 1,
              actor_id: actorId,
              at: new Date().toISOString()
            }
          ]
        };
        const result = this.sqlite
          .prepare(
            "UPDATE stars_organization_task_plans SET organization_version=?,version=?,state_json=? WHERE id=? AND owner_id=? AND team_scope=? AND version=?"
          )
          .run(
            org.version,
            next.version,
            JSON.stringify(next),
            id,
            ownerId,
            teamScope,
            plan.version
          );
        if (Number(result.changes) !== 1) throw new StarsOrganizationStoreError("STALE_VERSION");
        return next;
      }
    );
  }

  transferOrganizationTask(
    teamScope: string,
    ownerId: string,
    actorId: string,
    id: string,
    transfer: OrganizationTaskTransfer,
    validate: (
      plan: OrganizationTaskPlan,
      org: StarsOrganization,
      transfer: OrganizationTaskTransfer
    ) => void
  ): OrganizationTaskPlan {
    return this.withOrganizationTaskPlan(
      teamScope,
      ownerId,
      id,
      transfer.expected_organization_version,
      transfer.expected_plan_version,
      (plan, org) => {
        if (actorId !== ownerId) throw new StarsOrganizationStoreError("REQUEST_CONFLICT");
        validate(plan, org, transfer);
        // Do not mutate the assignment of any staged graph, even across projects.
        // The runtime has a separate fenced reassignment protocol.
        this.#assertUnstagedTaskPlan(ownerId, teamScope, id);
        const node = plan.input.nodes.find((n) => n.id === transfer.node_id);
        if (!node) throw new StarsOrganizationStoreError("NOT_FOUND");
        const next: OrganizationTaskPlan = {
          ...plan,
          version: plan.version + 1,
          input: {
            ...plan.input,
            nodes: plan.input.nodes.map((n) =>
              n.id === node.id ? { ...n, assignment_id: transfer.assignment_id } : n
            )
          },
          transfers: [
            ...(plan.transfers ?? []),
            {
              node_id: node.id,
              from_assignment_id: node.assignment_id,
              to_assignment_id: transfer.assignment_id,
              reason: transfer.reason,
              actor_id: actorId,
              at: new Date().toISOString(),
              organization_version: org.version,
              plan_version: plan.version + 1
            }
          ]
        };
        const result = this.sqlite
          .prepare(
            "UPDATE stars_organization_task_plans SET version=?,state_json=? WHERE id=? AND owner_id=? AND team_scope=? AND version=?"
          )
          .run(next.version, JSON.stringify(next), id, ownerId, teamScope, plan.version);
        if (Number(result.changes) !== 1) throw new StarsOrganizationStoreError("STALE_VERSION");
        return next;
      }
    );
  }

  updateOrganizationTaskPlan(
    teamScope: string,
    ownerId: string,
    actorId: string,
    id: string,
    update: OrganizationTaskUpdate,
    validate: (
      plan: OrganizationTaskPlan,
      org: StarsOrganization,
      update: OrganizationTaskUpdate
    ) => void
  ): OrganizationTaskPlan {
    return this.#organizationTransaction(ownerId, () => {
      const current = this.organization(teamScope, ownerId);
      if (!current) throw new StarsOrganizationStoreError("NOT_FOUND");
      const row = this.sqlite
        .prepare(
          "SELECT state_json FROM stars_organization_task_plans WHERE owner_id=? AND team_scope=? AND id=?"
        )
        .get(ownerId, teamScope, id) as { state_json: string } | undefined;
      if (!row) throw new StarsOrganizationStoreError("NOT_FOUND");
      const plan = JSON.parse(row.state_json) as OrganizationTaskPlan;
      if (
        plan.version !== update.expected_plan_version ||
        current.version !== update.expected_organization_version
      )
        throw new StarsOrganizationStoreError("STALE_VERSION");
      validate(plan, current, update);
      const next: OrganizationTaskPlan = {
        ...plan,
        version: plan.version + 1,
        reports: [
          ...plan.reports,
          {
            node_id: update.node_id,
            action: update.action,
            report: update.report,
            actor_id: actorId,
            at: new Date().toISOString(),
            organization_version: current.version
          }
        ]
      };
      const result = this.sqlite
        .prepare(
          "UPDATE stars_organization_task_plans SET version=?,state_json=? WHERE id=? AND owner_id=? AND team_scope=? AND version=?"
        )
        .run(next.version, JSON.stringify(next), id, ownerId, teamScope, plan.version);
      if (Number(result.changes) !== 1) throw new StarsOrganizationStoreError("STALE_VERSION");
      return next;
    });
  }

  createOrganizationMeeting(
    teamScope: string,
    ownerId: string,
    actorId: string,
    input: OrganizationMeetingInput,
    create: (
      id: string,
      org: StarsOrganization,
      actor: string,
      input: OrganizationMeetingInput,
      at: string
    ) => OrganizationMeeting
  ): OrganizationMeeting {
    return this.#organizationTransaction(ownerId, () => {
      const current = this.organization(teamScope, ownerId);
      if (!current) throw new StarsOrganizationStoreError("NOT_FOUND");
      const fingerprint = JSON.stringify([actorId, input]);
      const prior = this.sqlite
        .prepare(
          "SELECT request_json,state_json FROM stars_organization_meetings WHERE owner_id=? AND team_scope=? AND client_request_id=?"
        )
        .get(ownerId, teamScope, input.client_request_id) as
        { request_json: string; state_json: string } | undefined;
      if (prior) {
        if (prior.request_json !== fingerprint)
          throw new StarsOrganizationStoreError("REQUEST_CONFLICT");
        return JSON.parse(prior.state_json) as OrganizationMeeting;
      }
      if (current.version !== input.expected_version)
        throw new StarsOrganizationStoreError("STALE_VERSION");
      const next = create(randomUUID(), current, actorId, input, new Date().toISOString());
      this.sqlite
        .prepare(
          "INSERT INTO stars_organization_meetings(id,owner_id,team_scope,organization_version,client_request_id,version,request_json,state_json) VALUES(?,?,?,?,?,?,?,?)"
        )
        .run(
          next.id,
          ownerId,
          teamScope,
          current.version,
          input.client_request_id,
          next.version,
          fingerprint,
          JSON.stringify(next)
        );
      return next;
    });
  }

  organizationMeetings(teamScope: string, ownerId: string, after = ""): OrganizationMeetingPage {
    if (!this.organization(teamScope, ownerId)) throw new StarsOrganizationStoreError("NOT_FOUND");
    const rows = this.sqlite
      .prepare(
        "SELECT id,state_json FROM stars_organization_meetings WHERE owner_id=? AND team_scope=? AND id>? ORDER BY id LIMIT 21"
      )
      .all(ownerId, teamScope, after) as Array<{ id: string; state_json: string }>;
    return {
      items: rows.slice(0, 20).map((r) => JSON.parse(r.state_json) as OrganizationMeeting),
      next_cursor: rows.length > 20 ? rows[19]!.id : null
    };
  }

  #organizationMeeting(scope: string, owner: string, id: string): OrganizationMeeting {
    const row = this.sqlite
      .prepare(
        "SELECT state_json FROM stars_organization_meetings WHERE owner_id=? AND team_scope=? AND id=?"
      )
      .get(owner, scope, id) as { state_json: string } | undefined;
    if (!row) throw new StarsOrganizationStoreError("NOT_FOUND");
    return JSON.parse(row.state_json) as OrganizationMeeting;
  }

  #saveMeeting(owner: string, previous: OrganizationMeeting, next: OrganizationMeeting): void {
    const result = this.sqlite
      .prepare(
        "UPDATE stars_organization_meetings SET version=?,state_json=? WHERE id=? AND owner_id=? AND team_scope=? AND version=?"
      )
      .run(
        next.version,
        JSON.stringify(next),
        previous.id,
        owner,
        previous.team_scope,
        previous.version
      );
    if (Number(result.changes) !== 1) throw new StarsOrganizationStoreError("STALE_VERSION");
  }

  armOrganizationMeetingRound(
    scope: string,
    owner: string,
    id: string,
    input: OrganizationMeetingRoundRequest,
    validate: (
      meeting: OrganizationMeeting,
      org: StarsOrganization,
      input: OrganizationMeetingRoundRequest,
      now: string
    ) => void
  ): OrganizationMeeting {
    return this.#organizationTransaction(owner, () => {
      const org = this.organization(scope, owner);
      if (!org) throw new StarsOrganizationStoreError("NOT_FOUND");
      const meeting = this.#organizationMeeting(scope, owner, id);
      if (meeting.automatic_round) {
        if (JSON.stringify(meeting.automatic_round.input) !== JSON.stringify(input))
          throw new StarsOrganizationStoreError("REQUEST_CONFLICT");
        return meeting;
      }
      const now = new Date().toISOString();
      validate(meeting, org, input, now);
      const active = this.sqlite
        .prepare(
          "SELECT COUNT(*) AS n FROM stars_organization_meetings WHERE owner_id=? AND json_extract(state_json,'$.automatic_round.status')='running'"
        )
        .get(owner) as { n: number };
      if (active.n >= 8) throw new StarsOrganizationStoreError("REQUEST_CONFLICT");
      const next: OrganizationMeeting = {
        ...meeting,
        version: meeting.version + 1,
        automatic_round: {
          id: randomUUID(),
          input,
          authorized_by: owner,
          authorized_at: now,
          status: "running",
          completed_turns: 0,
          pending: null
        }
      };
      this.#saveMeeting(owner, meeting, next);
      return next;
    });
  }

  stopOrganizationMeetingRound(
    scope: string,
    owner: string,
    id: string,
    input: OrganizationMeetingRoundStop
  ): OrganizationMeeting {
    return this.#organizationTransaction(owner, () => {
      const meeting = this.#organizationMeeting(scope, owner, id);
      const round = meeting.automatic_round;
      if (!round || round.id !== input.round_id || input.confirm !== true)
        throw new StarsOrganizationStoreError("REQUEST_CONFLICT");
      if (
        round.status === "stopped" &&
        round.reason === "OWNER_STOPPED" &&
        meeting.version === input.expected_meeting_version + 1
      )
        return meeting;
      if (round.status !== "running" || meeting.version !== input.expected_meeting_version)
        throw new StarsOrganizationStoreError("STALE_VERSION");
      const next: OrganizationMeeting = {
        ...meeting,
        version: meeting.version + 1,
        automatic_round: { ...round, status: "stopped", reason: "OWNER_STOPPED" }
      };
      this.#saveMeeting(owner, meeting, next);
      return next;
    });
  }

  advanceOrganizationMeetingRounds(
    now: string,
    authorized: (meeting: OrganizationMeeting, org: StarsOrganization, owner: string) => boolean,
    admit: (
      meeting: OrganizationMeeting,
      org: StarsOrganization,
      owner: string
    ) => OrganizationMeetingRoundReceipt,
    settle: (
      meeting: OrganizationMeeting,
      org: StarsOrganization,
      owner: string
    ) => OrganizationMeeting | "pending" | "failed"
  ): number {
    const rows = this.sqlite
      .prepare(
        `SELECT id,owner_id,team_scope FROM stars_organization_meetings m
       WHERE json_extract(state_json,'$.automatic_round.status')='running'
       AND NOT EXISTS(SELECT 1 FROM kosmora_owner_data_lifecycle f WHERE f.owner_id=m.owner_id AND f.state<>'active')
       AND NOT EXISTS(SELECT 1 FROM work_owner_fences f WHERE f.owner_id=m.owner_id AND f.fenced=1)
       ORDER BY id LIMIT 50`
      )
      .all() as Array<{ id: string; owner_id: string; team_scope: string }>;
    let advanced = 0;
    for (const row of rows) {
      this.#organizationTransaction(row.owner_id, () => {
        const meeting = this.#organizationMeeting(row.team_scope, row.owner_id, row.id);
        const round = meeting.automatic_round;
        if (!round || round.status !== "running") return;
        const org = this.organization(row.team_scope, row.owner_id);
        const stop = (reason: "AUTHORITY_CHANGED" | "EXECUTION_FAILED") => {
          this.#saveMeeting(row.owner_id, meeting, {
            ...meeting,
            version: meeting.version + 1,
            automatic_round: { ...round, status: "stopped", reason }
          });
          advanced++;
        };
        if (
          !org ||
          org.version !== meeting.organization_version ||
          meeting.protocol.status !== "open" ||
          Date.parse(round.input.expires_at) <= Date.parse(now) ||
          !authorized(meeting, org, row.owner_id)
        ) {
          stop("AUTHORITY_CHANGED");
          return;
        }
        try {
          automationTransaction(this.sqlite, () => {
            if (!round.pending) {
              const pending = admit(meeting, org, row.owner_id);
              this.#saveMeeting(row.owner_id, meeting, {
                ...meeting,
                automatic_round: { ...round, pending }
              });
              advanced++;
              return;
            }
            const result = settle(meeting, org, row.owner_id);
            if (result === "pending") return;
            if (result === "failed") throw new StarsOrganizationStoreError("REQUEST_CONFLICT");
            const completed = round.completed_turns + 1;
            this.#saveMeeting(row.owner_id, meeting, {
              ...result,
              automatic_round: {
                ...round,
                pending: null,
                completed_turns: completed,
                status:
                  completed === round.input.assignment_ids.length * round.input.rounds
                    ? "completed"
                    : "running"
              }
            });
            advanced++;
          });
        } catch {
          stop("EXECUTION_FAILED");
        }
      });
    }
    return advanced;
  }

  withOrganizationMeeting<T>(
    scope: string,
    owner: string,
    id: string,
    version: number,
    orgVersion: number,
    action: (meeting: OrganizationMeeting, org: StarsOrganization) => T
  ): T {
    return this.#organizationTransaction(owner, () => {
      const org = this.organization(scope, owner);
      if (!org) throw new StarsOrganizationStoreError("NOT_FOUND");
      const meeting = this.#organizationMeeting(scope, owner, id);
      if (
        org.version !== orgVersion ||
        meeting.organization_version !== org.version ||
        meeting.version !== version
      )
        throw new StarsOrganizationStoreError("STALE_VERSION");
      if (meeting.protocol.status !== "open" || meeting.automatic_round?.status === "running")
        throw new StarsOrganizationStoreError("REQUEST_CONFLICT");
      return action(meeting, org);
    });
  }

  applyReviewedMeetingResolution(
    scope: string,
    owner: string,
    id: string,
    input: OrganizationMeetingResolutionApply,
    apply: (meeting: OrganizationMeeting, org: StarsOrganization) => OrganizationMeeting
  ): OrganizationMeeting {
    return this.#organizationTransaction(owner, () => {
      const org = this.organization(scope, owner);
      if (!org) throw new StarsOrganizationStoreError("NOT_FOUND");
      const meeting = this.#organizationMeeting(scope, owner, id);
      if (
        org.version !== input.expected_organization_version ||
        meeting.organization_version !== org.version
      )
        throw new StarsOrganizationStoreError("STALE_VERSION");
      if (meeting.resolution) {
        const { receipt, prepare_tasks } = meeting.resolution;
        if (
          receipt.work_id !== input.work_id ||
          receipt.artifact_sha256 !== input.artifact_sha256 ||
          receipt.project_id !== input.project_id ||
          receipt.meeting_version !== input.expected_meeting_version ||
          prepare_tasks !== input.prepare_tasks
        )
          throw new StarsOrganizationStoreError("REQUEST_CONFLICT");
        return meeting;
      }
      if (meeting.version !== input.expected_meeting_version)
        throw new StarsOrganizationStoreError("STALE_VERSION");
      if (meeting.protocol.status !== "open" || meeting.automatic_round?.status === "running")
        throw new StarsOrganizationStoreError("REQUEST_CONFLICT");
      const next = apply(meeting, org);
      this.#saveMeeting(owner, meeting, next);
      return next;
    });
  }

  applyReviewedMeetingTurn(
    scope: string,
    owner: string,
    id: string,
    input: OrganizationMeetingTurnApply,
    apply: (meeting: OrganizationMeeting, org: StarsOrganization) => OrganizationMeeting
  ): OrganizationMeeting {
    return this.#organizationTransaction(owner, () => {
      const org = this.organization(scope, owner);
      if (!org) throw new StarsOrganizationStoreError("NOT_FOUND");
      const meeting = this.#organizationMeeting(scope, owner, id);
      if (
        org.version !== input.expected_organization_version ||
        meeting.organization_version !== org.version
      )
        throw new StarsOrganizationStoreError("STALE_VERSION");
      const prior = meeting.agent_turns?.find((turn) => turn.work_id === input.work_id);
      if (prior) {
        if (
          prior.artifact_sha256 !== input.artifact_sha256 ||
          prior.project_id !== input.project_id ||
          prior.meeting_version !== input.expected_meeting_version
        )
          throw new StarsOrganizationStoreError("REQUEST_CONFLICT");
        return meeting;
      }
      if (meeting.version !== input.expected_meeting_version)
        throw new StarsOrganizationStoreError("STALE_VERSION");
      if (meeting.protocol.status !== "open" || meeting.automatic_round?.status === "running")
        throw new StarsOrganizationStoreError("REQUEST_CONFLICT");
      const next = apply(meeting, org);
      const result = this.sqlite
        .prepare(
          "UPDATE stars_organization_meetings SET version=?,state_json=? WHERE id=? AND owner_id=? AND team_scope=? AND version=?"
        )
        .run(next.version, JSON.stringify(next), id, owner, scope, meeting.version);
      if (Number(result.changes) !== 1) throw new StarsOrganizationStoreError("STALE_VERSION");
      return next;
    });
  }

  updateOrganizationMeeting(
    teamScope: string,
    ownerId: string,
    actorId: string,
    id: string,
    event: OrganizationMeetingEvent,
    apply: (
      meeting: OrganizationMeeting,
      org: StarsOrganization,
      actor: string,
      event: OrganizationMeetingEvent,
      at: string
    ) => OrganizationMeeting
  ): OrganizationMeeting {
    return this.#organizationTransaction(ownerId, () => {
      const current = this.organization(teamScope, ownerId);
      if (!current) throw new StarsOrganizationStoreError("NOT_FOUND");
      const row = this.sqlite
        .prepare(
          "SELECT state_json FROM stars_organization_meetings WHERE owner_id=? AND team_scope=? AND id=?"
        )
        .get(ownerId, teamScope, id) as { state_json: string } | undefined;
      if (!row) throw new StarsOrganizationStoreError("NOT_FOUND");
      const meeting = JSON.parse(row.state_json) as OrganizationMeeting;
      const prior = meeting.audit.find(
        (entry) => entry.request.client_request_id === event.client_request_id
      );
      if (prior) {
        if (prior.actor_id !== actorId || JSON.stringify(prior.request) !== JSON.stringify(event))
          throw new StarsOrganizationStoreError("REQUEST_CONFLICT");
        return meeting;
      }
      if (
        meeting.version !== event.expected_meeting_version ||
        current.version !== event.expected_organization_version ||
        meeting.organization_version !== current.version
      )
        throw new StarsOrganizationStoreError("STALE_VERSION");
      const next = apply(meeting, current, actorId, event, new Date().toISOString());
      const result = this.sqlite
        .prepare(
          "UPDATE stars_organization_meetings SET version=?,state_json=? WHERE id=? AND owner_id=? AND team_scope=? AND version=?"
        )
        .run(next.version, JSON.stringify(next), id, ownerId, teamScope, meeting.version);
      if (Number(result.changes) !== 1) throw new StarsOrganizationStoreError("STALE_VERSION");
      return next;
    });
  }

  #memberById(id: string):
    | (OrganizationMembership & {
        owner_id: string;
        participant_id: string;
        accepted_after_sequence: number | null;
      })
    | undefined {
    return this.sqlite.prepare("SELECT * FROM stars_organization_members WHERE id=?").get(id) as
      | (OrganizationMembership & {
          owner_id: string;
          participant_id: string;
          accepted_after_sequence: number | null;
        })
      | undefined;
  }

  #memberView(row: OrganizationMembership): OrganizationMembership {
    return {
      id: row.id,
      team_scope: row.team_scope,
      account_id: row.account_id,
      invited_by: row.invited_by,
      organization_name: row.organization_name,
      assignment_title: row.assignment_title,
      assignment_id: row.assignment_id,
      organization_version: row.organization_version,
      status: row.status,
      invited_at: row.invited_at,
      expires_at: row.expires_at,
      accepted_at: row.accepted_at,
      revoked_at: row.revoked_at
    };
  }

  #activeAccount(account: string): void {
    this.#checkOrganizationFence(account);
    if (
      !this.sqlite
        .prepare(
          "SELECT 1 FROM identity_actors WHERE actor_id=? AND owner_id=? AND kind='owner' AND status='active'"
        )
        .get(account, account)
    )
      throw new StarsOrganizationStoreError("NOT_FOUND");
  }

  inviteOrganizationMember(
    teamScope: string,
    ownerId: string,
    input: OrganizationMemberInvite,
    available: (org: StarsOrganization, assignment: string) => boolean
  ): OrganizationMembership {
    return this.#organizationTransaction(ownerId, () => {
      const org = this.organization(teamScope, ownerId);
      if (!org || input.account_id === ownerId) throw new StarsOrganizationStoreError("NOT_FOUND");
      if (org.version !== input.expected_version)
        throw new StarsOrganizationStoreError("STALE_VERSION");
      this.#activeAccount(input.account_id);
      const assignment = org.configuration.assignments.find((a) => a.id === input.assignment_id);
      if (
        !assignment ||
        !available(org, assignment.id) ||
        org.configuration.participants.find((p) => p.id === assignment.participant_id)?.kind !==
          "human"
      )
        throw new StarsOrganizationStoreError("NOT_FOUND");
      const at = new Date().toISOString();
      // An expired invitation is inert and may be replaced. Active membership
      // is never replaced implicitly, and one person has a single account.
      this.sqlite
        .prepare(
          "UPDATE stars_organization_members SET status='revoked',revoked_at=? WHERE owner_id=? AND team_scope=? AND status='invited' AND expires_at<=?"
        )
        .run(at, ownerId, teamScope, at);
      const existing = this.sqlite
        .prepare(
          "SELECT id,account_id,assignment_id FROM stars_organization_members WHERE owner_id=? AND team_scope=? AND status IN ('invited','active') AND (assignment_id=? OR participant_id=?)"
        )
        .all(ownerId, teamScope, assignment.id, assignment.participant_id) as Array<{
        id: string;
        account_id: string;
        assignment_id: string;
      }>;
      if (existing.some((r) => r.account_id !== input.account_id))
        throw new StarsOrganizationStoreError("REQUEST_CONFLICT");
      const prior = existing.find((r) => r.assignment_id === assignment.id);
      if (prior) return this.#memberView(this.#memberById(prior.id)!);
      const id = randomUUID();
      this.sqlite
        .prepare(
          "INSERT INTO stars_organization_members(id,owner_id,team_scope,account_id,assignment_id,participant_id,invited_by,organization_name,assignment_title,organization_version,status,invited_at,expires_at) VALUES(?,?,?,?,?,?,?,?,?,?,'invited',?,?)"
        )
        .run(
          id,
          ownerId,
          teamScope,
          input.account_id,
          assignment.id,
          assignment.participant_id,
          ownerId,
          org.configuration.name,
          assignment.title,
          org.version,
          at,
          new Date(Date.parse(at) + 7 * 86400000).toISOString()
        );
      return this.#memberView(this.#memberById(id)!);
    });
  }

  listOrganizationMembers(teamScope: string, ownerId: string, after = ""): OrganizationMemberPage {
    if (!this.organization(teamScope, ownerId)) throw new StarsOrganizationStoreError("NOT_FOUND");
    const rows = this.sqlite
      .prepare(
        "SELECT * FROM stars_organization_members WHERE owner_id=? AND team_scope=? AND id>? ORDER BY id LIMIT 101"
      )
      .all(ownerId, teamScope, after) as unknown as OrganizationMembership[];
    return {
      items: rows.slice(0, 100).map((r) => this.#memberView(r)),
      next_cursor: rows.length > 100 ? rows[99]!.id : null
    };
  }

  myOrganizationMemberships(account: string, after = ""): OrganizationMemberPage {
    this.#activeAccount(account);
    const rows = this.sqlite
      .prepare(
        "SELECT m.* FROM stars_organization_members m WHERE m.account_id=? AND m.id>? AND m.status IN ('invited','active') AND (m.status='active' OR m.expires_at>?) AND NOT EXISTS(SELECT 1 FROM kosmora_owner_data_lifecycle f WHERE f.owner_id=m.owner_id AND f.state<>'active') ORDER BY m.id LIMIT 101"
      )
      .all(account, after, new Date().toISOString()) as unknown as OrganizationMembership[];
    return {
      items: rows.slice(0, 100).map((r) => this.#memberView(r)),
      next_cursor: rows.length > 100 ? rows[99]!.id : null
    };
  }

  acceptOrganizationMembership(
    id: string,
    account: string,
    available: (org: StarsOrganization, assignment: string) => boolean
  ): OrganizationMembership {
    return this.#organizationTransaction(account, () => {
      this.#activeAccount(account);
      const row = this.#memberById(id);
      if (!row || row.account_id !== account || row.status === "revoked")
        throw new StarsOrganizationStoreError("NOT_FOUND");
      const org = this.organization(row.team_scope, row.owner_id);
      if (!org || org.version !== row.organization_version || !available(org, row.assignment_id))
        throw new StarsOrganizationStoreError("STALE_VERSION");
      if (row.status === "active") return this.#memberView(row);
      const at = new Date().toISOString();
      if (row.expires_at <= at) throw new StarsOrganizationStoreError("NOT_FOUND");
      // No messages from before consent can become visible to a newly bound account.
      const last = this.sqlite
        .prepare(
          "SELECT COALESCE(MAX(sequence),0) AS sequence FROM stars_organization_messages WHERE owner_id=? AND team_scope=?"
        )
        .get(row.owner_id, row.team_scope) as { sequence: number };
      this.sqlite
        .prepare(
          "UPDATE stars_organization_members SET status='active',accepted_at=?,accepted_after_sequence=? WHERE id=? AND status='invited'"
        )
        .run(at, last.sequence, id);
      return this.#memberView(this.#memberById(id)!);
    });
  }

  revokeOrganizationMembership(
    id: string,
    account: string,
    teamScope?: string
  ): OrganizationMembership {
    return this.#organizationTransaction(account, () => {
      const row = this.#memberById(id);
      if (
        !row ||
        (teamScope !== undefined
          ? row.owner_id !== account || row.team_scope !== teamScope
          : row.account_id !== account)
      )
        throw new StarsOrganizationStoreError("NOT_FOUND");
      if (row.status !== "revoked")
        this.sqlite
          .prepare("UPDATE stars_organization_members SET status='revoked',revoked_at=? WHERE id=?")
          .run(new Date().toISOString(), id);
      return this.#memberView(this.#memberById(id)!);
    });
  }

  organizationMemberWorkspace(
    id: string,
    account: string,
    before: number | undefined,
    available: (org: StarsOrganization, assignment: string) => boolean
  ): OrganizationMemberWorkspace {
    return this.#organizationTransaction(account, () => {
      this.#activeAccount(account);
      const row = this.#memberById(id);
      if (
        !row ||
        row.account_id !== account ||
        row.status !== "active" ||
        row.accepted_after_sequence === null
      )
        throw new StarsOrganizationStoreError("NOT_FOUND");
      const org = this.organization(row.team_scope, row.owner_id);
      if (!org || org.version !== row.organization_version || !available(org, row.assignment_id))
        throw new StarsOrganizationStoreError("NOT_FOUND");
      const assignment = org.configuration.assignments.find(
        (a) => a.id === row.assignment_id && a.participant_id === row.participant_id
      );
      if (!assignment) throw new StarsOrganizationStoreError("NOT_FOUND");
      const department = org.configuration.departments.find(
        (d) => d.id === assignment.department_id
      );
      if (!department) throw new StarsOrganizationStoreError("NOT_FOUND");
      const messages = this.sqlite
        .prepare(
          `SELECT m.sequence,json_extract(m.message_json,'$.text') AS text,m.created_at
        FROM stars_organization_messages m WHERE m.owner_id=? AND m.team_scope=?
          AND m.organization_version=? AND m.sequence>? AND m.sequence<?
          AND EXISTS(SELECT 1 FROM json_each(m.message_json,'$.recipients') r
            WHERE json_extract(r.value,'$.assignment_id')=?)
        ORDER BY m.sequence DESC LIMIT 51`
        )
        .all(
          row.owner_id,
          row.team_scope,
          row.organization_version,
          row.accepted_after_sequence,
          before ?? Number.MAX_SAFE_INTEGER,
          row.assignment_id
        ) as OrganizationMemberWorkspace["messages"];
      return {
        membership: this.#memberView(row),
        organization_name: org.configuration.name,
        department_name: department.name,
        assignment_title: assignment.title,
        messages: messages.slice(0, 50),
        next_cursor: messages.length > 50 ? messages[49]!.sequence : null,
        execution_enabled: false
      };
    });
  }

  #memoryView(row: { state_json: string }): OrganizationMemoryEntry {
    const entry = JSON.parse(row.state_json) as Omit<
      OrganizationMemoryEntry,
      "shared_membership_ids"
    >;
    const grants = this.sqlite
      .prepare(
        "SELECT g.membership_id FROM stars_organization_memory_grants g JOIN stars_organization_members m ON m.id=g.membership_id WHERE g.memory_id=? AND m.status='active' ORDER BY g.membership_id"
      )
      .all(entry.id) as Array<{ membership_id: string }>;
    return { ...entry, shared_membership_ids: grants.map((g) => g.membership_id) };
  }

  #memoryRow(teamScope: string, owner: string, id: string): { state_json: string } {
    const row = this.sqlite
      .prepare(
        "SELECT state_json FROM stars_organization_memory WHERE id=? AND owner_id=? AND team_scope=?"
      )
      .get(id, owner, teamScope) as { state_json: string } | undefined;
    if (!row) throw new StarsOrganizationStoreError("NOT_FOUND");
    return row;
  }

  #memoryScopeAllows(
    org: StarsOrganization,
    scope: OrganizationMemoryScope,
    assignmentId: string
  ): boolean {
    const assignment = org.configuration.assignments.find((a) => a.id === assignmentId);
    return Boolean(
      assignment &&
      (scope.kind === "organization" ||
        (scope.kind === "department" && assignment.department_id === scope.department_id) ||
        (scope.kind === "assignment" && assignment.id === scope.assignment_id))
    );
  }

  #validateMemory(
    org: StarsOrganization,
    owner: string,
    scope: OrganizationMemoryScope,
    input: OrganizationMemoryCreate | OrganizationMemoryUpdate,
    available: (org: StarsOrganization, assignment: string) => boolean
  ): void {
    if (org.version !== input.expected_organization_version)
      throw new StarsOrganizationStoreError("STALE_VERSION");
    if (
      !input.title.trim() ||
      !input.content.trim() ||
      memoryContainsCredential(input.title + "\n" + input.content) ||
      (scope.kind === "department" &&
        !org.configuration.departments.some((d) => d.id === scope.department_id)) ||
      (scope.kind === "assignment" &&
        !org.configuration.assignments.some((a) => a.id === scope.assignment_id)) ||
      input.shared_membership_ids.length > 32 ||
      new Set(input.shared_membership_ids).size !== input.shared_membership_ids.length
    )
      throw new StarsOrganizationStoreError("REQUEST_CONFLICT");
    for (const id of input.shared_membership_ids) {
      const row = this.#memberById(id);
      if (
        !row ||
        row.owner_id !== owner ||
        row.team_scope !== org.team_scope ||
        row.organization_version !== org.version ||
        row.status !== "active" ||
        !available(org, row.assignment_id) ||
        !this.#memoryScopeAllows(org, scope, row.assignment_id)
      )
        throw new StarsOrganizationStoreError("REQUEST_CONFLICT");
      this.#activeAccount(row.account_id);
    }
  }

  #setMemoryGrants(id: string, owner: string, grants: string[]): void {
    this.sqlite
      .prepare("DELETE FROM stars_organization_memory_grants WHERE memory_id=? AND owner_id=?")
      .run(id, owner);
    for (const member of grants)
      this.sqlite
        .prepare(
          "INSERT INTO stars_organization_memory_grants(memory_id,membership_id,owner_id) VALUES(?,?,?)"
        )
        .run(id, member, owner);
  }

  createOrganizationMemory(
    teamScope: string,
    owner: string,
    actor: string,
    input: OrganizationMemoryCreate,
    available: (org: StarsOrganization, assignment: string) => boolean
  ): OrganizationMemoryEntry {
    return this.#organizationTransaction(owner, () => {
      const org = this.organization(teamScope, owner);
      if (!org) throw new StarsOrganizationStoreError("NOT_FOUND");
      const fingerprint = createHash("sha256")
        .update(JSON.stringify([actor, input]))
        .digest("hex");
      const prior = this.sqlite
        .prepare(
          "SELECT request_json,state_json FROM stars_organization_memory WHERE owner_id=? AND team_scope=? AND client_request_id=?"
        )
        .get(owner, teamScope, input.client_request_id) as
        { request_json: string; state_json: string } | undefined;
      if (prior) {
        if (prior.request_json !== JSON.stringify(fingerprint))
          throw new StarsOrganizationStoreError("REQUEST_CONFLICT");
        return this.#memoryView(prior);
      }
      this.#validateMemory(org, owner, input.scope, input, available);
      const at = new Date().toISOString();
      const entry: Omit<OrganizationMemoryEntry, "shared_membership_ids"> = {
        id: randomUUID(),
        team_scope: teamScope,
        scope: input.scope,
        kind: input.kind,
        title: input.title,
        content: input.content,
        version: 1,
        organization_version: org.version,
        provenance: { kind: "owner_recorded", actor_id: actor, created_at: at },
        updated_by: actor,
        updated_at: at
      };
      this.sqlite
        .prepare(
          "INSERT INTO stars_organization_memory(id,owner_id,team_scope,organization_version,client_request_id,request_json,version,state_json) VALUES(?,?,?,?,?,?,?,?)"
        )
        .run(
          entry.id,
          owner,
          teamScope,
          org.version,
          input.client_request_id,
          JSON.stringify(fingerprint),
          1,
          JSON.stringify(entry)
        );
      this.#setMemoryGrants(entry.id, owner, input.shared_membership_ids);
      return this.#memoryView({ state_json: JSON.stringify(entry) });
    });
  }

  organizationMemory(teamScope: string, owner: string, after = ""): OrganizationMemoryPage {
    if (!this.organization(teamScope, owner)) throw new StarsOrganizationStoreError("NOT_FOUND");
    const rows = this.sqlite
      .prepare(
        "SELECT id,state_json FROM stars_organization_memory WHERE owner_id=? AND team_scope=? AND id>? ORDER BY id LIMIT 51"
      )
      .all(owner, teamScope, after) as Array<{ id: string; state_json: string }>;
    return {
      items: rows.slice(0, 50).map((r) => this.#memoryView(r)),
      next_cursor: rows.length > 50 ? rows[49]!.id : null
    };
  }

  updateOrganizationMemory(
    teamScope: string,
    owner: string,
    actor: string,
    id: string,
    input: OrganizationMemoryUpdate,
    available: (org: StarsOrganization, assignment: string) => boolean
  ): OrganizationMemoryEntry {
    return this.#organizationTransaction(owner, () => {
      const org = this.organization(teamScope, owner);
      if (!org) throw new StarsOrganizationStoreError("NOT_FOUND");
      const prior = JSON.parse(this.#memoryRow(teamScope, owner, id).state_json) as Omit<
        OrganizationMemoryEntry,
        "shared_membership_ids"
      >;
      if (prior.version !== input.expected_version)
        throw new StarsOrganizationStoreError("STALE_VERSION");
      this.#validateMemory(org, owner, prior.scope, input, available);
      const next = {
        ...prior,
        version: prior.version + 1,
        organization_version: org.version,
        kind: input.kind,
        title: input.title,
        content: input.content,
        updated_by: actor,
        updated_at: new Date().toISOString()
      };
      const changed = this.sqlite
        .prepare(
          "UPDATE stars_organization_memory SET version=?,state_json=?,organization_version=? WHERE owner_id=? AND team_scope=? AND id=? AND version=?"
        )
        .run(next.version, JSON.stringify(next), org.version, owner, teamScope, id, prior.version);
      if (Number(changed.changes) !== 1) throw new StarsOrganizationStoreError("STALE_VERSION");
      this.#setMemoryGrants(id, owner, input.shared_membership_ids);
      return this.#memoryView({ state_json: JSON.stringify(next) });
    });
  }

  deleteOrganizationMemory(
    teamScope: string,
    owner: string,
    id: string,
    input: OrganizationMemoryDelete
  ): void {
    this.#organizationTransaction(owner, () => {
      const org = this.organization(teamScope, owner);
      if (!org) throw new StarsOrganizationStoreError("NOT_FOUND");
      if (org.version !== input.expected_organization_version)
        throw new StarsOrganizationStoreError("STALE_VERSION");
      const prior = this.#memoryView(this.#memoryRow(teamScope, owner, id));
      if (prior.version !== input.expected_version)
        throw new StarsOrganizationStoreError("STALE_VERSION");
      this.sqlite
        .prepare(
          "DELETE FROM stars_organization_memory WHERE id=? AND owner_id=? AND team_scope=? AND version=?"
        )
        .run(id, owner, teamScope, input.expected_version);
    });
  }

  sharedOrganizationMemory(
    memberId: string,
    account: string,
    after: string,
    available: (org: StarsOrganization, assignment: string) => boolean
  ): SharedOrganizationMemoryPage {
    return this.#organizationTransaction(account, () => {
      this.#activeAccount(account);
      const member = this.#memberById(memberId);
      if (!member || member.account_id !== account || member.status !== "active")
        throw new StarsOrganizationStoreError("NOT_FOUND");
      const org = this.organization(member.team_scope, member.owner_id);
      if (
        !org ||
        org.version !== member.organization_version ||
        !available(org, member.assignment_id)
      )
        throw new StarsOrganizationStoreError("NOT_FOUND");
      const rows = this.sqlite
        .prepare(
          "SELECT e.id,e.state_json FROM stars_organization_memory e JOIN stars_organization_memory_grants g ON g.memory_id=e.id AND g.owner_id=e.owner_id WHERE g.membership_id=? AND e.owner_id=? AND e.team_scope=? AND e.organization_version=? AND e.id>? ORDER BY e.id LIMIT 51"
        )
        .all(memberId, member.owner_id, member.team_scope, org.version, after) as Array<{
        id: string;
        state_json: string;
      }>;
      const items = rows
        .slice(0, 50)
        .map((r) => JSON.parse(r.state_json) as OrganizationMemoryEntry)
        .filter((e) => this.#memoryScopeAllows(org, e.scope, member.assignment_id))
        .map((e) => ({
          id: e.id,
          scope: e.scope,
          kind: e.kind,
          title: e.title,
          content: e.content,
          version: e.version,
          updated_at: e.updated_at,
          provenance: "owner_recorded" as const
        }));
      return { items, next_cursor: rows.length > 50 ? rows[49]!.id : null };
    });
  }

  dueWatches(now: string) {
    return this.sqlite
      .prepare(
        `
      SELECT owner_id, team_scope FROM stars_watch r
      WHERE cadence<>'off' AND next_check<=?
      AND NOT EXISTS(SELECT 1 FROM work_owner_fences f WHERE f.owner_id=r.owner_id AND f.fenced=1)
      AND NOT EXISTS(SELECT 1 FROM kosmora_owner_data_lifecycle l WHERE l.owner_id=r.owner_id AND l.state<>'active')
      ORDER BY next_check,owner_id,team_scope LIMIT 25`
      )
      .all(now) as Array<{ owner_id: string; team_scope: string }>;
  }

  withWatch<T>(
    owner: string,
    scope: string,
    write: boolean,
    action: (
      org: StarsOrganization,
      context: ReturnType<typeof watchContext>
    ) => { value: T; save?: WatchRecord }
  ): T {
    const run = () => {
      const org = this.organization(scope, owner);
      if (!org) throw new StarsOrganizationStoreError("NOT_FOUND");
      if (
        this.sqlite
          .prepare("SELECT 1 FROM work_owner_fences WHERE owner_id=? AND fenced=1")
          .get(owner)
      )
        throw new StarsOrganizationStoreError("OWNER_DATA_FENCED");
      const result = action(org, watchContext(this.sqlite, owner, scope, org.version));
      if (write && result.save) saveWatch(this.sqlite, owner, scope, result.save);
      return result.value;
    };
    if (write) return this.#organizationTransaction(owner, run);
    this.sqlite.exec("BEGIN");
    try {
      const value = run();
      this.sqlite.exec("COMMIT");
      return value;
    } catch (error) {
      this.sqlite.exec("ROLLBACK");
      throw error;
    }
  }

  #proactiveRow(owner: string, scope: string, id: string): StarsProactiveRule {
    const row = this.sqlite
      .prepare(
        "SELECT state_json FROM stars_proactive_rules WHERE owner_id=? AND team_scope=? AND id=?"
      )
      .get(owner, scope, id) as { state_json: string } | undefined;
    if (!row) throw new StarsOrganizationStoreError("NOT_FOUND");
    return JSON.parse(row.state_json) as StarsProactiveRule;
  }

  #saveProactive(owner: string, previous: StarsProactiveRule, next: StarsProactiveRule): void {
    const result = this.sqlite
      .prepare(
        "UPDATE stars_proactive_rules SET version=?,due_at=?,status=?,state_json=? WHERE id=? AND owner_id=? AND team_scope=? AND version=?"
      )
      .run(
        next.version,
        next.due_at,
        next.status,
        JSON.stringify(next),
        next.id,
        owner,
        next.team_scope,
        previous.version
      );
    if (Number(result.changes) !== 1) throw new StarsOrganizationStoreError("STALE_VERSION");
  }

  createProactiveRule(
    scope: string,
    owner: string,
    actor: string,
    input: StarsProactiveInput,
    eligible: (org: StarsOrganization, assignment: string) => boolean,
    now = new Date().toISOString()
  ): StarsProactiveRule {
    return this.#organizationTransaction(owner, () => {
      const org = this.organization(scope, owner);
      if (!org) throw new StarsOrganizationStoreError("NOT_FOUND");
      const fingerprint = JSON.stringify([actor, input]);
      const prior = this.sqlite
        .prepare(
          "SELECT request_json,state_json FROM stars_proactive_rules WHERE owner_id=? AND team_scope=? AND client_request_id=?"
        )
        .get(owner, scope, input.client_request_id) as
        { request_json: string; state_json: string } | undefined;
      if (prior) {
        if (prior.request_json !== fingerprint)
          throw new StarsOrganizationStoreError("REQUEST_CONFLICT");
        return JSON.parse(prior.state_json) as StarsProactiveRule;
      }
      if (org.version !== input.expected_organization_version)
        throw new StarsOrganizationStoreError("STALE_VERSION");
      const date = Date.parse(input.due_at);
      if (
        !Number.isFinite(date) ||
        new Date(date).toISOString() !== input.due_at ||
        date <= Date.parse(now) ||
        !input.title.trim() ||
        !input.goal.trim() ||
        !eligible(org, input.assignment_id)
      )
        throw new StarsOrganizationStoreError("REQUEST_CONFLICT");
      const automatic = input.automatic_evaluation;
      if (
        automatic &&
        (automatic.confirm !== true ||
          automatic.acknowledge_cost !== true ||
          !automatic.project_id ||
          automatic.project_id.length > 160 ||
          typeof automatic.context !== "string" ||
          automatic.context.length > 8000 ||
          (automatic.dynamic_sources !== undefined &&
            (!Array.isArray(automatic.dynamic_sources) ||
              !automatic.dynamic_sources.length ||
              automatic.dynamic_sources.length > 4 ||
              new Set(automatic.dynamic_sources.map((s) => JSON.stringify([s.graph_id, s.node_id])))
                .size !== automatic.dynamic_sources.length ||
              automatic.dynamic_sources.some(
                (s) =>
                  !s.graph_id ||
                  s.graph_id.length > 160 ||
                  !/^[A-Za-z0-9_-]{1,60}$/.test(s.node_id) ||
                  !Array.isArray(s.artifact_names) ||
                  s.artifact_names.length > 2 ||
                  new Set(s.artifact_names).size !== s.artifact_names.length ||
                  s.artifact_names.some(
                    (n) =>
                      typeof n !== "string" ||
                      !n.trim() ||
                      n.length > 160 ||
                      n.toLowerCase().startsWith("organization_") ||
                      n.includes("/") ||
                      n.includes("\\")
                  )
              ))) ||
          (automatic.autonomous_cycle !== undefined &&
            (input.mode !== "once" ||
              automatic.max_runs !== 1 ||
              automatic.autonomous_cycle.confirm !== true ||
              typeof automatic.autonomous_cycle.execute_tasks !== "boolean" ||
              !/^[A-Za-z0-9_-]{1,80}$/.test(automatic.autonomous_cycle.manager_assignment_id) ||
              !Array.isArray(automatic.autonomous_cycle.candidate_assignment_ids) ||
              automatic.autonomous_cycle.candidate_assignment_ids.length < 1 ||
              automatic.autonomous_cycle.candidate_assignment_ids.length > 4 ||
              new Set(automatic.autonomous_cycle.candidate_assignment_ids).size !==
                automatic.autonomous_cycle.candidate_assignment_ids.length ||
              automatic.autonomous_cycle.candidate_assignment_ids.some(
                (id) => !/^[A-Za-z0-9_-]{1,80}$/.test(id)
              ) ||
              !Number.isInteger(automatic.autonomous_cycle.max_tasks) ||
              automatic.autonomous_cycle.max_tasks < 1 ||
              automatic.autonomous_cycle.max_tasks > 4 ||
              Date.parse(automatic.expires_at) > date + 3600000)) ||
          !Number.isSafeInteger(automatic.expected_policy_version) ||
          automatic.expected_policy_version < 1 ||
          !Number.isInteger(automatic.max_runs) ||
          automatic.max_runs < 1 ||
          automatic.max_runs > 7 ||
          (input.mode === "once" && automatic.max_runs !== 1) ||
          !Number.isFinite(Date.parse(automatic.expires_at)) ||
          new Date(automatic.expires_at).toISOString() !== automatic.expires_at ||
          Date.parse(automatic.expires_at) <= date ||
          Date.parse(automatic.expires_at) > Date.parse(now) + 30 * 86400000)
      )
        throw new StarsOrganizationStoreError("REQUEST_CONFLICT");
      const count = this.sqlite
        .prepare(
          "SELECT COUNT(*) AS n FROM stars_proactive_rules WHERE owner_id=? AND status IN ('scheduled','pending_review')"
        )
        .get(owner) as { n: number };
      if (count.n >= 128) throw new StarsOrganizationStoreError("REQUEST_CONFLICT");
      const rule: StarsProactiveRule = {
        id: randomUUID(),
        team_scope: scope,
        organization_version: org.version,
        version: 1,
        input,
        due_at: input.due_at,
        status: "scheduled",
        occurrence: null,
        recorded_count: 0,
        created_by: actor,
        created_at: now,
        execution_enabled: false
      };
      this.sqlite
        .prepare(
          "INSERT INTO stars_proactive_rules(id,owner_id,team_scope,organization_version,client_request_id,request_json,version,due_at,status,state_json) VALUES(?,?,?,?,?,?,?,?,?,?)"
        )
        .run(
          rule.id,
          owner,
          scope,
          org.version,
          input.client_request_id,
          fingerprint,
          1,
          rule.due_at,
          rule.status,
          JSON.stringify(rule)
        );
      return rule;
    });
  }

  listProactiveRules(
    scope: string,
    owner: string,
    after = "",
    participantId?: string
  ): StarsProactivePage {
    const org = this.organization(scope, owner);
    if (
      !org ||
      (participantId && !org.configuration.participants.some((p) => p.id === participantId))
    )
      throw new StarsOrganizationStoreError("NOT_FOUND");
    const ids = org.configuration.assignments
      .filter((a) => a.participant_id === participantId)
      .map((a) => a.id);
    const rows = this.sqlite
      .prepare(
        `SELECT id,state_json FROM stars_proactive_rules
         WHERE owner_id=? AND team_scope=? AND id>?
           AND (? IS NULL OR json_extract(state_json,'$.input.assignment_id') IN
             (SELECT value FROM json_each(?)))
         ORDER BY id LIMIT 51`
      )
      .all(owner, scope, after, participantId ?? null, JSON.stringify(ids)) as Array<{
      id: string;
      state_json: string;
    }>;
    return {
      items: rows.slice(0, 50).map((r) => JSON.parse(r.state_json) as StarsProactiveRule),
      next_cursor: rows.length > 50 ? rows[49]!.id : null
    };
  }

  /** Called by the canonical AutomationScheduler, never a separate timer.
   * Each due occurrence becomes one reviewable proposal, not a model run. */
  collectProactiveRules(
    now: string,
    eligible: (org: StarsOrganization, assignment: string) => boolean
  ): number {
    const due = this.sqlite
      .prepare(
        "SELECT id,owner_id,team_scope FROM stars_proactive_rules r WHERE status='scheduled' AND due_at<=? AND NOT EXISTS(SELECT 1 FROM kosmora_owner_data_lifecycle f WHERE f.owner_id=r.owner_id AND f.state<>'active') AND NOT EXISTS(SELECT 1 FROM work_owner_fences f WHERE f.owner_id=r.owner_id AND f.fenced=1) ORDER BY due_at,id LIMIT 50"
      )
      .all(now) as Array<{ id: string; owner_id: string; team_scope: string }>;
    let collected = 0;
    for (const item of due) {
      this.#organizationTransaction(item.owner_id, () => {
        const rule = this.#proactiveRow(item.owner_id, item.team_scope, item.id);
        if (rule.status !== "scheduled" || rule.due_at > now) return;
        if (
          this.sqlite
            .prepare("SELECT 1 FROM work_owner_fences WHERE owner_id=? AND fenced=1")
            .get(item.owner_id)
        )
          return;
        const org = this.organization(item.team_scope, item.owner_id);
        if (
          !org ||
          org.version !== rule.organization_version ||
          !eligible(org, rule.input.assignment_id)
        ) {
          this.#saveProactive(item.owner_id, rule, {
            ...rule,
            version: rule.version + 1,
            status: "blocked"
          });
          return;
        }
        this.#saveProactive(item.owner_id, rule, {
          ...rule,
          version: rule.version + 1,
          status: "pending_review",
          occurrence: { due_at: rule.due_at, recorded_at: now },
          recorded_count: rule.recorded_count + 1,
          ...(rule.input.automatic_evaluation ? { automatic_run: null } : {})
        });
        collected++;
      });
    }
    return collected;
  }

  /** Only the canonical scheduler calls this method. The pending occurrence,
   * admission and durable receipt are checked under the same owner transaction.
   * Failed admissions roll back their staged graph and never retry automatically. */
  advanceAutomaticInitiatives(
    now: string,
    authorized: (rule: StarsProactiveRule, org: StarsOrganization, owner: string) => boolean,
    admit: (
      rule: StarsProactiveRule,
      org: StarsOrganization,
      owner: string
    ) => StarsAutomaticEvaluationReceipt,
    settle: (rule: StarsProactiveRule, owner: string) => "pending" | "completed" | "failed",
    nextDaily: (due: string, now: string) => string | null
  ): number {
    const rows = this.sqlite
      .prepare(
        `SELECT id,owner_id,team_scope FROM stars_proactive_rules r
       WHERE status='pending_review' AND json_type(state_json,'$.input.automatic_evaluation')='object'
       AND NOT EXISTS(SELECT 1 FROM kosmora_owner_data_lifecycle f WHERE f.owner_id=r.owner_id AND f.state<>'active')
       AND NOT EXISTS(SELECT 1 FROM work_owner_fences f WHERE f.owner_id=r.owner_id AND f.fenced=1)
       ORDER BY due_at,id LIMIT 50`
      )
      .all() as Array<{ id: string; owner_id: string; team_scope: string }>;
    let advanced = 0;
    for (const row of rows) {
      this.#organizationTransaction(row.owner_id, () => {
        const rule = this.#proactiveRow(row.owner_id, row.team_scope, row.id);
        const grant = rule.input.automatic_evaluation;
        if (!grant || rule.status !== "pending_review") return;
        const org = this.organization(row.team_scope, row.owner_id);
        const block = (reason: NonNullable<StarsProactiveRule["automatic_block_reason"]>) => {
          this.#saveProactive(row.owner_id, rule, {
            ...rule,
            version: rule.version + 1,
            status: "blocked",
            automatic_block_reason: reason
          });
          advanced++;
        };
        if (
          !org ||
          org.version !== rule.organization_version ||
          !rule.occurrence ||
          Date.parse(grant.expires_at) <= Date.parse(now) ||
          rule.recorded_count > grant.max_runs ||
          !authorized(rule, org, row.owner_id)
        ) {
          block("AUTHORITY_CHANGED");
          return;
        }
        if (rule.automatic_run) {
          const outcome = settle(rule, row.owner_id);
          if (outcome === "pending") return;
          if (outcome === "failed") {
            block("RUN_FAILED");
            return;
          }
          const next =
            rule.input.mode === "daily" && rule.recorded_count < grant.max_runs
              ? nextDaily(rule.due_at, now)
              : null;
          const continues = Boolean(next && next > now && next < grant.expires_at);
          this.#saveProactive(row.owner_id, rule, {
            ...rule,
            version: rule.version + 1,
            status: continues ? "scheduled" : "completed",
            due_at: continues ? next! : rule.due_at,
            ...(grant.autonomous_cycle
              ? { autonomous_cycle: { phase: "awaiting_manager" as const } }
              : {})
          });
          advanced++;
          return;
        }
        try {
          automationTransaction(this.sqlite, () => {
            const admitted = { ...rule, version: rule.version + 1 };
            this.#saveProactive(row.owner_id, rule, admitted);
            const receipt = admit(admitted, org, row.owner_id);
            // The new occurrence version and its receipt become visible together.
            this.#saveProactive(row.owner_id, admitted, { ...admitted, automatic_run: receipt });
          });
          advanced++;
        } catch {
          block("ADMISSION_FAILED");
        }
      });
    }
    return advanced;
  }

  /** One finite cycle, using the existing evaluation receipt and Work DAG.
   * Each transition, including admission and plan arming, commits atomically. */
  recoverOrganizationAutomation(): { initiatives: number; rounds: number; cycles: number } {
    const counts = { initiatives: 0, rounds: 0, cycles: 0 };
    // Startup-only, before scheduling or queued Work execution. Keep future
    // scheduled grants and all completed receipts; revoke interrupted occurrences.
    return automationTransaction(this.sqlite, () => {
      const rules = this.sqlite
        .prepare(
          `SELECT id,owner_id,team_scope FROM stars_proactive_rules r
         WHERE ((status='pending_review' AND json_type(state_json,'$.input.automatic_evaluation')='object')
         OR (status='completed' AND json_extract(state_json,'$.autonomous_cycle.phase') IN ('awaiting_manager','reviewing','executing')))
         AND NOT EXISTS(SELECT 1 FROM kosmora_owner_data_lifecycle f WHERE f.owner_id=r.owner_id AND f.state<>'active')
         AND NOT EXISTS(SELECT 1 FROM work_owner_fences f WHERE f.owner_id=r.owner_id AND f.fenced=1)`
        )
        .all() as Array<{ id: string; owner_id: string; team_scope: string }>;
      for (const row of rules) {
        const rule = this.#proactiveRow(row.owner_id, row.team_scope, row.id);
        if (rule.status === "pending_review" && rule.input.automatic_evaluation) {
          this.#saveProactive(row.owner_id, rule, {
            ...rule,
            version: rule.version + 1,
            status: "blocked",
            automatic_block_reason: "RESTART_REQUIRES_NEW_GRANT"
          });
          counts.initiatives++;
        } else if (
          rule.status === "completed" &&
          rule.autonomous_cycle &&
          ["awaiting_manager", "reviewing", "executing"].includes(rule.autonomous_cycle.phase)
        ) {
          this.#saveProactive(row.owner_id, rule, {
            ...rule,
            version: rule.version + 1,
            autonomous_cycle: {
              ...rule.autonomous_cycle,
              phase: "stopped",
              reason: "RESTART_REQUIRES_NEW_GRANT"
            }
          });
          counts.cycles++;
        }
      }
      const meetings = this.sqlite
        .prepare(
          `SELECT id,owner_id,team_scope FROM stars_organization_meetings m
         WHERE json_extract(state_json,'$.automatic_round.status')='running'
         AND NOT EXISTS(SELECT 1 FROM kosmora_owner_data_lifecycle f WHERE f.owner_id=m.owner_id AND f.state<>'active')
         AND NOT EXISTS(SELECT 1 FROM work_owner_fences f WHERE f.owner_id=m.owner_id AND f.fenced=1)`
        )
        .all() as Array<{ id: string; owner_id: string; team_scope: string }>;
      for (const row of meetings) {
        const meeting = this.#organizationMeeting(row.team_scope, row.owner_id, row.id);
        if (meeting.automatic_round?.status !== "running") continue;
        this.#saveMeeting(row.owner_id, meeting, {
          ...meeting,
          version: meeting.version + 1,
          automatic_round: {
            ...meeting.automatic_round,
            status: "stopped",
            reason: "RESTART_REQUIRES_NEW_GRANT"
          }
        });
        counts.rounds++;
      }
      return counts;
    });
  }

  advanceAutonomousOrganizationCycles(
    now: string,
    authorized: (rule: StarsProactiveRule, org: StarsOrganization, owner: string) => boolean,
    step: (
      rule: StarsProactiveRule,
      org: StarsOrganization,
      owner: string
    ) => StarsProactiveRule | null
  ): number {
    const rows = this.sqlite
      .prepare(
        `SELECT id,owner_id,team_scope FROM stars_proactive_rules r
       WHERE status='completed' AND json_extract(state_json,'$.autonomous_cycle.phase') IN ('awaiting_manager','reviewing','executing')
       AND NOT EXISTS(SELECT 1 FROM kosmora_owner_data_lifecycle f WHERE f.owner_id=r.owner_id AND f.state<>'active')
       AND NOT EXISTS(SELECT 1 FROM work_owner_fences f WHERE f.owner_id=r.owner_id AND f.fenced=1)
       ORDER BY due_at,id LIMIT 50`
      )
      .all() as Array<{ id: string; owner_id: string; team_scope: string }>;
    let advanced = 0;
    for (const row of rows) {
      this.#organizationTransaction(row.owner_id, () => {
        const rule = this.#proactiveRow(row.owner_id, row.team_scope, row.id);
        const cycle = rule.autonomous_cycle;
        const grant = rule.input.automatic_evaluation;
        if (
          !cycle ||
          !grant?.autonomous_cycle ||
          rule.status !== "completed" ||
          !["awaiting_manager", "reviewing", "executing"].includes(cycle.phase)
        )
          return;
        const org = this.organization(row.team_scope, row.owner_id);
        const stop = (reason: string) => {
          this.#saveProactive(row.owner_id, rule, {
            ...rule,
            version: rule.version + 1,
            autonomous_cycle: { ...cycle, phase: "stopped", reason }
          });
          advanced++;
        };
        if (
          !org ||
          org.version !== rule.organization_version ||
          Date.parse(grant.expires_at) <= Date.parse(now) ||
          !authorized(rule, org, row.owner_id)
        ) {
          stop("AUTHORITY_CHANGED");
          return;
        }
        try {
          automationTransaction(this.sqlite, () => {
            const next = step(rule, org, row.owner_id);
            if (!next) return;
            this.#saveProactive(row.owner_id, rule, next);
            advanced++;
          });
        } catch {
          stop("CYCLE_FAILED");
        }
      });
    }
    return advanced;
  }

  withProactiveOccurrence<T>(
    scope: string,
    owner: string,
    id: string,
    version: number,
    organizationVersion: number,
    eligible: (org: StarsOrganization, assignment: string) => boolean,
    action: (rule: StarsProactiveRule, org: StarsOrganization) => T
  ): T {
    return this.#organizationTransaction(owner, () => {
      const org = this.organization(scope, owner);
      if (!org) throw new StarsOrganizationStoreError("NOT_FOUND");
      const rule = this.#proactiveRow(owner, scope, id);
      if (
        rule.version !== version ||
        org.version !== organizationVersion ||
        rule.organization_version !== org.version
      )
        throw new StarsOrganizationStoreError("STALE_VERSION");
      if (
        rule.status !== "pending_review" ||
        !rule.occurrence ||
        !eligible(org, rule.input.assignment_id)
      )
        throw new StarsOrganizationStoreError("REQUEST_CONFLICT");
      return action(rule, org);
    });
  }

  withInitiativeActionReview<T>(
    scope: string,
    owner: string,
    id: string,
    version: number,
    orgVersion: number,
    action: (rule: StarsProactiveRule, org: StarsOrganization) => T
  ): T {
    return this.#organizationTransaction(owner, () => {
      const org = this.organization(scope, owner);
      if (!org) throw new StarsOrganizationStoreError("NOT_FOUND");
      const rule = this.#proactiveRow(owner, scope, id);
      if (
        rule.version !== version ||
        org.version !== orgVersion ||
        rule.organization_version !== org.version
      )
        throw new StarsOrganizationStoreError("STALE_VERSION");
      this.#checkInitiativeActionOccurrence(rule);
      return action(rule, org);
    });
  }

  #checkInitiativeActionOccurrence(rule: StarsProactiveRule): void {
    if (
      rule.input.automatic_evaluation?.autonomous_cycle ||
      !rule.occurrence ||
      (rule.action_history?.length ?? 0) >= 32 ||
      rule.action_history?.some((entry) => entry.due_at === rule.occurrence?.due_at) ||
      (rule.input.automatic_evaluation
        ? !["scheduled", "completed"].includes(rule.status) || !rule.automatic_run
        : rule.status !== "pending_review")
    )
      throw new StarsOrganizationStoreError("REQUEST_CONFLICT");
  }

  applyInitiativeAction(
    scope: string,
    owner: string,
    id: string,
    input: OrganizationInitiativeActionApply,
    apply: (
      rule: StarsProactiveRule,
      org: StarsOrganization
    ) => OrganizationInitiativeActionReceipt,
    nextDaily: (due: string, now: string) => string | null
  ): OrganizationInitiativeActionReceipt {
    return this.#organizationTransaction(owner, () => {
      const org = this.organization(scope, owner);
      if (!org) throw new StarsOrganizationStoreError("NOT_FOUND");
      const rule = this.#proactiveRow(owner, scope, id);
      const prior = rule.action_history?.find((entry) => entry.request.work_id === input.work_id);
      if (prior) {
        if (JSON.stringify(prior.request) !== JSON.stringify(input))
          throw new StarsOrganizationStoreError("REQUEST_CONFLICT");
        return prior;
      }
      if (
        rule.version !== input.expected_version ||
        org.version !== input.expected_organization_version ||
        rule.organization_version !== org.version
      )
        throw new StarsOrganizationStoreError("STALE_VERSION");
      this.#checkInitiativeActionOccurrence(rule);
      const receipt = apply(rule, org);
      const next: StarsProactiveRule = {
        ...rule,
        version: rule.version + 1,
        action_history: [...(rule.action_history ?? []), receipt]
      };
      if (!rule.input.automatic_evaluation) {
        next.status = "completed";
        if (rule.input.mode === "daily") {
          const due = nextDaily(rule.due_at, receipt.accepted_at);
          if (!due || due <= receipt.accepted_at)
            throw new StarsOrganizationStoreError("REQUEST_CONFLICT");
          next.due_at = due;
          next.status = "scheduled";
        }
      }
      this.#saveProactive(owner, rule, next);
      return receipt;
    });
  }

  reviewProactiveRule(
    scope: string,
    owner: string,
    id: string,
    input: StarsProactiveAction,
    eligible: (org: StarsOrganization, assignment: string) => boolean,
    nextDaily: (due: string, now: string) => string | null,
    now = new Date().toISOString()
  ): StarsProactiveRule {
    return this.#organizationTransaction(owner, () => {
      const org = this.organization(scope, owner);
      if (!org) throw new StarsOrganizationStoreError("NOT_FOUND");
      const rule = this.#proactiveRow(owner, scope, id);
      if (rule.version !== input.expected_version)
        throw new StarsOrganizationStoreError("STALE_VERSION");
      if (
        rule.status === "cancelled" ||
        (rule.status === "completed" &&
          !(
            input.action === "cancel" &&
            rule.autonomous_cycle &&
            ["awaiting_manager", "reviewing", "executing"].includes(rule.autonomous_cycle.phase)
          )) ||
        (input.action === "dismiss" &&
          (rule.status !== "pending_review" || Boolean(rule.input.automatic_evaluation)))
      )
        throw new StarsOrganizationStoreError("REQUEST_CONFLICT");
      let status: StarsProactiveRule["status"] = "cancelled";
      let due = rule.due_at;
      if (input.action === "dismiss") {
        status = "completed";
        if (rule.input.mode === "daily") {
          if (org.version !== rule.organization_version || !eligible(org, rule.input.assignment_id))
            status = "blocked";
          else {
            const next = nextDaily(rule.due_at, now);
            if (!next || next <= now) throw new StarsOrganizationStoreError("REQUEST_CONFLICT");
            due = next;
            status = "scheduled";
          }
        }
      }
      const next: StarsProactiveRule = {
        ...rule,
        version: rule.version + 1,
        status,
        due_at: due,
        ...(input.action === "cancel" && rule.autonomous_cycle
          ? {
              autonomous_cycle: {
                ...rule.autonomous_cycle,
                phase: "stopped",
                reason: "OWNER_STOPPED"
              }
            }
          : {})
      };
      this.#saveProactive(owner, rule, next);
      return next;
    });
  }

  #insertOrganization(
    teamScope: string,
    ownerId: string,
    actorId: string,
    version: number,
    configuration: StarsOrganizationInput,
    receipt?: StarsOrganization["management_receipt"]
  ): StarsOrganization {
    this.assertAgentCapacity(ownerId, teamScope, configuration);
    const next: StarsOrganization = {
      kind: "organization_draft_v1",
      team_scope: teamScope,
      version,
      configuration,
      changed_by: actorId,
      changed_at: new Date().toISOString(),
      ...(receipt ? { management_receipt: receipt } : {})
    };
    this.sqlite
      .prepare(
        "INSERT INTO stars_org_snapshots(team_scope,owner_id,version,state_json,created_at) VALUES(?,?,?,?,?)"
      )
      .run(teamScope, ownerId, version, JSON.stringify(next), next.changed_at);
    if (version > 1)
      this.sqlite
        .prepare(
          "UPDATE stars_organization_members SET status='revoked',revoked_at=? WHERE owner_id=? AND team_scope=? AND status IN ('invited','active')"
        )
        .run(next.changed_at, ownerId, teamScope);
    return next;
  }
}
