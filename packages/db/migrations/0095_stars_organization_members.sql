CREATE TABLE stars_organization_members (
  id TEXT PRIMARY KEY NOT NULL,
  owner_id TEXT NOT NULL,
  team_scope TEXT NOT NULL,
  account_id TEXT NOT NULL,
  assignment_id TEXT NOT NULL,
  participant_id TEXT NOT NULL,
  invited_by TEXT NOT NULL,
  organization_name TEXT NOT NULL,
  assignment_title TEXT NOT NULL,
  organization_version INTEGER NOT NULL,
  status TEXT NOT NULL CHECK(status IN ('invited','active','revoked')),
  invited_at TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  accepted_at TEXT,
  revoked_at TEXT,
  accepted_after_sequence INTEGER,
  FOREIGN KEY(team_scope, owner_id, organization_version)
    REFERENCES stars_org_snapshots(team_scope, owner_id, version) ON DELETE CASCADE
);
--> statement-breakpoint
CREATE UNIQUE INDEX stars_organization_members_position_idx
 ON stars_organization_members(owner_id,team_scope,assignment_id)
 WHERE status IN ('invited','active');
--> statement-breakpoint
CREATE INDEX stars_organization_members_account_idx
 ON stars_organization_members(account_id,id);
--> statement-breakpoint
CREATE INDEX stars_organization_members_owner_idx
 ON stars_organization_members(owner_id,team_scope,id);
