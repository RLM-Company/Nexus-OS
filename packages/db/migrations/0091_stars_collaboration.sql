--> statement-breakpoint
-- Role changes for live project members, with CAS by the member's accepted/revision token.
-- This table is additive: existing project_members rows are untouched.
CREATE TABLE IF NOT EXISTS project_member_role_changes (
  id TEXT PRIMARY KEY NOT NULL,
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  owner_id TEXT NOT NULL,
  account_id TEXT NOT NULL,
  from_role TEXT NOT NULL CHECK(from_role IN ('owner','editor','viewer')),
  to_role TEXT NOT NULL CHECK(to_role IN ('editor','viewer')),
  previous_token TEXT NOT NULL,
  next_token TEXT NOT NULL,
  changed_by TEXT NOT NULL,
  reason TEXT NOT NULL,
  created_at TEXT NOT NULL
);
--> statement-breakpoint
CREATE INDEX project_member_role_changes_scope
  ON project_member_role_changes(owner_id, project_id, account_id, created_at);
--> statement-breakpoint
-- Stars conflict arbitration receipts: one event per recorded conflict, with an
-- explicit responsible actor and an immutable decision. Never trusts body owner/from/role.
CREATE TABLE IF NOT EXISTS stars_conflict_decisions (
  id TEXT PRIMARY KEY NOT NULL,
  mission_id TEXT NOT NULL,
  owner_id TEXT NOT NULL,
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  conflict_index INTEGER NOT NULL CHECK(conflict_index>=0),
  chosen_from TEXT NOT NULL,
  decision TEXT NOT NULL,
  client_request_id TEXT NOT NULL,
  resolved_by TEXT NOT NULL,
  created_at TEXT NOT NULL,
  UNIQUE(owner_id, client_request_id),
  UNIQUE(owner_id, mission_id, conflict_index)
);
--> statement-breakpoint
CREATE INDEX stars_conflict_decisions_mission
  ON stars_conflict_decisions(owner_id, mission_id, created_at);
