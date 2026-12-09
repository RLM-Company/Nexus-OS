import type {
  OrganizationMeeting,
  OrganizationMeetingInput,
  OrganizationMeetingEvent,
  OrganizationMeetingPage
} from "@cosmora/contracts";
import type {
  OrganizationTaskPlan,
  OrganizationTaskPlanInput,
  OrganizationTaskUpdate
} from "@cosmora/contracts";
import { createHash, randomUUID } from "node:crypto";
import {
  isStarsOrganizationScope,
  STARS_ORGANIZATION_PREFIX,
  type StarsOrganization,
  type StarsOrganizationInput,
  type OrganizationMessage,
  type OrganizationMessageInput,
  type OrganizationMessagePage,
  type OrganizationMessageRecipient
} from "@cosmora/contracts";
import type { DatabaseSync } from "node:sqlite";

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
    readonly code: "OWNER_DATA_FENCED" | "STALE_VERSION" | "NOT_FOUND" | "REQUEST_CONFLICT"
  ) {
    super(code);
  }
}
export class StarsOrgStore {
  constructor(private readonly sqlite: DatabaseSync) {}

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
    this.sqlite.exec("BEGIN IMMEDIATE");
    try {
      this.#checkOrganizationFence(ownerId);
      const result = run();
      this.sqlite.exec("COMMIT");
      return result;
    } catch (error) {
      this.sqlite.exec("ROLLBACK");
      throw error;
    }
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

  replaceOrganization(
    teamScope: string,
    ownerId: string,
    actorId: string,
    expectedVersion: number,
    configuration: StarsOrganizationInput,
    receipt?: StarsOrganization["management_receipt"]
  ): StarsOrganization {
    return this.#organizationTransaction(ownerId, () => {
      const current = this.organization(teamScope, ownerId);
      if (!current) throw new StarsOrganizationStoreError("NOT_FOUND");
      if (current.version !== expectedVersion)
        throw new StarsOrganizationStoreError("STALE_VERSION");
      return this.#insertOrganization(
        teamScope,
        ownerId,
        actorId,
        expectedVersion + 1,
        configuration,
        receipt
      );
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
    ) => OrganizationMessageRecipient[]
  ): OrganizationMessage {
    return this.#organizationTransaction(ownerId, () => {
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
    validate: (org: StarsOrganization, input: OrganizationTaskPlanInput) => void
  ): OrganizationTaskPlan {
    return this.#organizationTransaction(ownerId, () => {
      const current = this.organization(teamScope, ownerId);
      if (!current) throw new StarsOrganizationStoreError("NOT_FOUND");
      const fingerprint = JSON.stringify([actorId, input]);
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

  #insertOrganization(
    teamScope: string,
    ownerId: string,
    actorId: string,
    version: number,
    configuration: StarsOrganizationInput,
    receipt?: StarsOrganization["management_receipt"]
  ): StarsOrganization {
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
    return next;
  }
}
