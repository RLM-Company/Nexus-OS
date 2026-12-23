import type { DatabaseSync } from "node:sqlite";
import type { StarsWatchCadence, StarsWatchItem } from "@cosmora/contracts";
import { NotificationStore } from "./notification-store.js";

export type WatchReceipt = {
  id: string;
  kind: StarsWatchItem["kind"];
  emitted_at: string;
  dismissed?: true;
  snoozed_until?: string;
};
export type WatchRecord = {
  version: number;
  organization_version: number;
  cadence: StarsWatchCadence;
  next_check: string;
  receipts: WatchReceipt[];
};

export type StarsWatchContext = ReturnType<typeof watchContext>;

/** A projection of existing state. Only receipt digests and schedule settings persist. */
export function watchContext(sql: DatabaseSync, owner: string, scope: string, version: number) {
  const row = sql
    .prepare(
      "SELECT version,organization_version,cadence,next_check,receipts FROM stars_watch WHERE owner_id=? AND team_scope=?"
    )
    .get(owner, scope) as (Omit<WatchRecord, "receipts"> & { receipts: string }) | undefined;
  const record: WatchRecord = row
    ? { ...row, receipts: JSON.parse(row.receipts) as WatchReceipt[] }
    : { version: 0, organization_version: version, cadence: "off", receipts: [], next_check: "" };
  return {
    record,
    notifications: new NotificationStore(sql).preferences(owner),
    reminders: () =>
      sql
        .prepare(
          `
     SELECT id, due_at, json_extract(state_json,'$.input.title') AS title,
       json_extract(state_json,'$.input.assignment_id') AS assignment_id
     FROM stars_proactive_rules
     WHERE owner_id=? AND team_scope=? AND organization_version=? AND status='pending_review'
       AND json_extract(state_json,'$.input.automatic_evaluation') IS NULL
       AND json_extract(state_json,'$.occurrence.due_at')=due_at
     ORDER BY due_at,id`
        )
        .all(owner, scope, version) as Array<{
        id: string;
        due_at: string;
        title: string;
        assignment_id: string;
      }>,
    // No scheduler reconciliation here. A superseded attempt and a new assignee
    // must never inherit the original worker's alert.
    jobs: () =>
      sql
        .prepare(
          `
     SELECT w.id, w.project_id, json_extract(w.state_json,'$.status') AS status,
       json_extract(a.value,'$.assignment_id') AS assignment_id,
       json_extract(a.value,'$.participant_id') AS participant_id
     FROM work_dags d
     JOIN projects p ON p.id=d.project_id AND p.owner_id=d.owner_id AND p.status='ACTIVE'
     LEFT JOIN work_project_controls ctl ON ctl.project_id=d.project_id AND ctl.owner_id=d.owner_id
     JOIN json_each(d.state_json,'$.nodes') n
     JOIN manager_work w ON w.id=json_extract(n.value,'$.attempts[#-1].work_id')
        AND w.owner_id=d.owner_id AND w.project_id=d.project_id
     JOIN json_each(d.state_json,'$.organization_stage.assignments') a
       ON json_extract(a.value,'$.node_id')=json_extract(n.value,'$.id')
     WHERE d.owner_id=? AND json_extract(d.state_json,'$.organization_stage.team_scope')=?
       AND json_extract(d.state_json,'$.organization_stage.organization_version')=?
       AND json_extract(d.state_json,'$.mode')='active' AND json_extract(d.state_json,'$.archived_at') IS NULL
       AND coalesce(ctl.mode,'active')='active'
       AND json_extract(n.value,'$.status') NOT IN ('cancelled','completed')
       AND json_extract(w.state_json,'$.dag_binding.organization_dispatch')=1
       AND json_extract(w.state_json,'$.dag_binding.bound')=1
       AND json_extract(w.state_json,'$.dag_binding.graph_id')=d.id
       AND json_extract(w.state_json,'$.dag_binding.node_id')=json_extract(n.value,'$.id')
       AND json_extract(w.state_json,'$.dag_binding.attempt')=json_extract(n.value,'$.attempts[#-1].number')
       AND json_extract(w.state_json,'$.dag_binding.organization_reassignment') IS NULL
       AND json_extract(n.value,'$.attempts[#-1].organization_reassignment') IS NULL
       AND json_extract(w.state_json,'$.status') IN ('failed','blocked','awaiting_approval','queued','running')
     ORDER BY w.rowid ASC`
        )
        .iterate(owner, scope, version) as Iterable<{
        id: string;
        project_id: string;
        assignment_id: string;
        participant_id: string;
        status: "failed" | "blocked" | "awaiting_approval" | "queued" | "running";
      }>
  };
}
export function saveWatch(sql: DatabaseSync, owner: string, scope: string, row: WatchRecord) {
  sql
    .prepare(
      `INSERT INTO stars_watch(owner_id,team_scope,organization_version,version,cadence,next_check,receipts)
 VALUES(?,?,?,?,?,?,?) ON CONFLICT(owner_id,team_scope) DO UPDATE SET
 organization_version=excluded.organization_version,version=excluded.version,cadence=excluded.cadence,
 next_check=excluded.next_check,receipts=excluded.receipts`
    )
    .run(
      owner,
      scope,
      row.organization_version,
      row.version,
      row.cadence,
      row.next_check,
      JSON.stringify(row.receipts)
    );
}
