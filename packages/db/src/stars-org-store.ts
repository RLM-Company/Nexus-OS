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
    if (version > 1)
      this.sqlite
        .prepare(
          "UPDATE stars_organization_members SET status='revoked',revoked_at=? WHERE owner_id=? AND team_scope=? AND status IN ('invited','active')"
        )
        .run(next.changed_at, ownerId, teamScope);
    return next;
  }
}
