import { randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import type {
  ProjectMemberRoleChange,
  StarsConflictDecision,
  StarsConflictDecisionView
} from "@cosmora/contracts";

export class CollaborationError extends Error {
  constructor(readonly code: string) {
    super(code);
  }
}

type MemberRow = {
  project_id: string;
  account_id: string;
  owner_id: string;
  role: string;
  status: string;
  invited_at: string;
  accepted_at: string | null;
};
type DecisionRow = {
  id: string;
  mission_id: string;
  owner_id: string;
  project_id: string;
  conflict_index: number;
  chosen_from: string;
  decision: string;
  client_request_id: string;
  resolved_by: string;
  created_at: string;
};

/**
 * Additive collaboration operations on top of the existing membership and
 * mission stores. Every write is owner/project scoped and CAS-guarded; identity
 * always comes from the authenticated session, never from a request body.
 */
export class StarsCollaborationStore {
  constructor(private readonly db: DatabaseSync) {}

  private active(owner: string): void {
    const row = this.db
      .prepare("SELECT state FROM kosmora_owner_data_lifecycle WHERE owner_id=?")
      .get(owner) as { state: string } | undefined;
    if (row && row.state !== "active") throw new CollaborationError("OWNER_DATA_FENCED");
  }

  private owned(projectId: string, owner: string): void {
    const row = this.db
      .prepare("SELECT 1 FROM projects WHERE id=? AND owner_id=?")
      .get(projectId, owner);
    if (!row) throw new CollaborationError("NOT_FOUND");
  }

  member(projectId: string, accountId: string): MemberRow | null {
    return (
      (this.db
        .prepare(
          "SELECT project_id,account_id,owner_id,role,status,invited_at,accepted_at FROM project_members WHERE project_id=? AND account_id=?"
        )
        .get(projectId, accountId) as MemberRow | undefined) ?? null
    );
  }

  /** Owner-only viewer↔editor change. `expected_token` is the previous
   * `accepted_at`; the token is rotated so every editor grant under the old
   * role stops immediately (downgrade) or requires explicit re-acceptance
   * (upgrade). Returns the new member with the acceptance token reset. */
  changeRole(
    projectId: string,
    owner: string,
    accountId: string,
    input: ProjectMemberRoleChange,
    changedBy: string
  ): MemberRow {
    this.active(owner);
    this.owned(projectId, owner);
    if (!["editor", "viewer"].includes(input.role)) throw new CollaborationError("INVALID_ROLE");
    const member = this.member(projectId, accountId);
    if (!member || member.role === "owner" || member.owner_id !== owner)
      throw new CollaborationError("NOT_FOUND");
    const previous = member.accepted_at ?? member.invited_at;
    if (previous !== input.expected_token) throw new CollaborationError("STALE_MEMBER");
    const next = new Date().toISOString();
    this.db.exec("BEGIN IMMEDIATE");
    try {
      const result = this.db
        .prepare(
          `UPDATE project_members SET role=?, status='invited', accepted_at=NULL
           WHERE project_id=? AND account_id=? AND owner_id=? AND accepted_at IS ? AND role=?`
        )
        .run(input.role, projectId, accountId, owner, member.accepted_at, member.role);
      if (Number(result.changes) !== 1) throw new CollaborationError("STALE_MEMBER");
      this.db
        .prepare(
          `INSERT INTO project_member_role_changes
           (id,project_id,owner_id,account_id,from_role,to_role,previous_token,next_token,changed_by,reason,created_at)
           VALUES(?,?,?,?,?,?,?,?,?,?,?)`
        )
        .run(
          randomUUID(),
          projectId,
          owner,
          accountId,
          member.role,
          input.role,
          previous,
          next,
          changedBy,
          input.reason.slice(0, 500),
          next
        );
      this.db.exec("COMMIT");
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }
    return this.member(projectId, accountId)!;
  }

  roleChanges(projectId: string, owner: string, accountId: string) {
    this.active(owner);
    this.owned(projectId, owner);
    return this.db
      .prepare(
        `SELECT from_role,to_role,changed_by,reason,created_at FROM project_member_role_changes
         WHERE project_id=? AND owner_id=? AND account_id=? ORDER BY created_at DESC, id DESC LIMIT 100`
      )
      .all(projectId, owner, accountId) as Array<{
      from_role: string;
      to_role: string;
      changed_by: string;
      reason: string;
      created_at: string;
    }>;
  }

  /** Owner of a mission by id — needed for arbitration by an accepted member. */
  missionOwner(missionId: string): string | null {
    const row = this.db
      .prepare("SELECT owner_id FROM stars_missions WHERE mission_id=? LIMIT 1")
      .get(missionId) as { owner_id: string } | undefined;
    return row?.owner_id ?? null;
  }

  /** Idempotent decision receipt. `resolvedBy` is the authenticated actor; the
   * caller must have already checked it equals the mission's responsible. */
  recordDecision(
    input: StarsConflictDecision & {
      missionId: string;
      owner: string;
      projectId: string;
      resolvedBy: string;
    }
  ): StarsConflictDecisionView {
    this.active(input.owner);
    const existing = this.db
      .prepare("SELECT * FROM stars_conflict_decisions WHERE owner_id=? AND client_request_id=?")
      .get(input.owner, input.client_request_id) as DecisionRow | undefined;
    if (existing) {
      if (
        existing.mission_id !== input.missionId ||
        existing.conflict_index !== input.conflict_index ||
        existing.chosen_from !== input.chosen_from ||
        existing.decision !== input.decision ||
        existing.resolved_by !== input.resolvedBy
      )
        throw new CollaborationError("REQUEST_CONFLICT");
      return this.view(existing);
    }
    const at = new Date().toISOString();
    this.db
      .prepare(
        `INSERT INTO stars_conflict_decisions
         (id,mission_id,owner_id,project_id,conflict_index,chosen_from,decision,client_request_id,resolved_by,created_at)
         VALUES(?,?,?,?,?,?,?,?,?,?)`
      )
      .run(
        randomUUID(),
        input.missionId,
        input.owner,
        input.projectId,
        input.conflict_index,
        input.chosen_from,
        input.decision.slice(0, 2000),
        input.client_request_id,
        input.resolvedBy,
        at
      );
    return this.view(
      this.db
        .prepare("SELECT * FROM stars_conflict_decisions WHERE owner_id=? AND client_request_id=?")
        .get(input.owner, input.client_request_id) as DecisionRow
    );
  }

  private view(row: DecisionRow): StarsConflictDecisionView {
    return {
      id: row.id,
      mission_id: row.mission_id,
      conflict_index: row.conflict_index,
      chosen_from: row.chosen_from,
      decision: row.decision,
      resolved_by: row.resolved_by,
      created_at: row.created_at
    };
  }

  decisions(owner: string, missionId: string): StarsConflictDecisionView[] {
    this.active(owner);
    return (
      this.db
        .prepare(
          `SELECT * FROM stars_conflict_decisions WHERE owner_id=? AND mission_id=? ORDER BY conflict_index, created_at LIMIT 100`
        )
        .all(owner, missionId) as DecisionRow[]
    ).map((row) => this.view(row));
  }
}
