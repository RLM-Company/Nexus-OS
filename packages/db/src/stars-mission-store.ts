import { automationTransaction } from "./project-automation-store.js";
import type { DatabaseSync } from "node:sqlite";

/** Minimal structural mirror of @cosmora/core StarsMission. Kept local so the
 * DB package does not gain a runtime dependency on core. */
export type StoredStarsMission = {
  id: string;
  team_scope: string;
  version: number;
  [key: string]: unknown;
};

export class StarsMissionConflict extends Error {}

/** Durable Stars missions. State lives as an immutable-on-version JSON blob;
 * team scope and owner are indexed for the Stars map and event triggers. */
export class StarsMissionStore {
  constructor(private readonly db: DatabaseSync) {}

  get(missionId: string, ownerId: string): StoredStarsMission | null {
    const row = this.db
      .prepare("SELECT state_json FROM stars_missions WHERE mission_id=? AND owner_id=?")
      .get(missionId, ownerId) as { state_json: string } | undefined;
    return row ? (JSON.parse(row.state_json) as StoredStarsMission) : null;
  }

  list(ownerId: string, teamScope?: string): StoredStarsMission[] {
    const rows = (
      teamScope
        ? this.db
            .prepare(
              "SELECT state_json FROM stars_missions WHERE owner_id=? AND team_scope=? ORDER BY updated_at DESC"
            )
            .all(ownerId, teamScope)
        : this.db
            .prepare(
              "SELECT state_json FROM stars_missions WHERE owner_id=? ORDER BY updated_at DESC"
            )
            .all(ownerId)
    ) as { state_json: string }[];
    return rows.map((row) => JSON.parse(row.state_json) as StoredStarsMission);
  }

  /** Owner ids with stored missions. Used by the canonical automation tick to
   * scan only real mission owners; never a grant or an identity assertion. */
  listActiveOwnerIds(): string[] {
    const rows = this.db
      .prepare("SELECT DISTINCT owner_id FROM stars_missions ORDER BY owner_id")
      .all() as { owner_id: string }[];
    return rows.map((row) => row.owner_id);
  }

  listPublished(ownerId: string, projectId: string): StoredStarsMission[] {
    const rows = this.db
      .prepare(
        `SELECT state_json FROM stars_missions
       WHERE owner_id=? AND team_scope=? AND json_extract(state_json, '$.project_sharing.enabled')=1
       ORDER BY updated_at DESC`
      )
      .all(ownerId, projectId) as { state_json: string }[];
    return rows.map(({ state_json }) => JSON.parse(state_json) as StoredStarsMission);
  }

  /** A rejected mission version must also roll back its Work input grant. */
  bindExecution(
    next: StoredStarsMission,
    owner: string,
    expectedVersion: number,
    bind: () => void
  ) {
    return automationTransaction(this.db, () => {
      bind();
      return this.save(next, owner, expectedVersion);
    });
  }

  /** A failed launch or stale mission must leave neither a receipt nor an orphaned plan. */
  continueInWork(
    mission: StoredStarsMission,
    owner: string,
    launch: () => { graph_id: string; goal: string; sha256: string }
  ) {
    return automationTransaction(this.db, () => {
      const work_continuation = launch();
      return this.save(
        { ...mission, version: mission.version + 1, work_continuation },
        owner,
        mission.version
      );
    });
  }

  /** CAS by mission version. A stale write is rejected before any mutation. */
  save(
    next: StoredStarsMission,
    ownerId: string,
    expectedVersion: number,
    editingAccount?: string
  ): StoredStarsMission {
    if (
      expectedVersion < 0 ||
      next.version !== expectedVersion + 1 ||
      (expectedVersion === 0 && editingAccount)
    )
      throw new StarsMissionConflict("STALE_MISSION_VERSION");
    const now = new Date().toISOString();
    const json = JSON.stringify(next);
    const result =
      expectedVersion === 0
        ? this.db
            .prepare(
              "INSERT INTO stars_missions(mission_id,owner_id,team_scope,version,state_json,created_at,updated_at) " +
                "VALUES(?,?,?,?,?,?,?) ON CONFLICT(mission_id,owner_id) DO NOTHING"
            )
            .run(next.id, ownerId, next.team_scope, next.version, json, now, now)
        : this.db
            .prepare(
              "UPDATE stars_missions SET version=?,state_json=?,updated_at=? " +
                `WHERE mission_id=? AND owner_id=? AND team_scope=? AND version=?
                 AND (? IS NULL OR (
                   json_extract(state_json, '$.project_sharing.enabled')=1
                   AND EXISTS (SELECT 1 FROM project_members
                     WHERE project_id=stars_missions.team_scope AND owner_id=stars_missions.owner_id
                       AND account_id=? AND role='editor' AND status='active')
                   AND NOT EXISTS (SELECT 1 FROM kosmora_owner_data_lifecycle
                     WHERE owner_id IN (stars_missions.owner_id, ?) AND state<>'active')
                 ))`
            )
            .run(
              next.version,
              json,
              now,
              next.id,
              ownerId,
              next.team_scope,
              expectedVersion,
              editingAccount ?? null,
              editingAccount ?? null,
              editingAccount ?? null
            );
    if (!result.changes) throw new StarsMissionConflict("STALE_MISSION_VERSION");
    return next;
  }
}
