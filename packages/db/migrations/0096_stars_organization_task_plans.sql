CREATE TABLE stars_organization_task_plans (
  id TEXT PRIMARY KEY NOT NULL,
  owner_id TEXT NOT NULL,
  team_scope TEXT NOT NULL,
  organization_version INTEGER NOT NULL,
  client_request_id TEXT NOT NULL,
  version INTEGER NOT NULL CHECK(version >= 1),
  request_json TEXT NOT NULL CHECK(json_valid(request_json)),
  state_json TEXT NOT NULL CHECK(json_valid(state_json)),
  UNIQUE(owner_id, team_scope, client_request_id),
  FOREIGN KEY(team_scope, owner_id, organization_version)
    REFERENCES stars_org_snapshots(team_scope, owner_id, version) ON DELETE CASCADE
);
--> statement-breakpoint
CREATE INDEX stars_organization_task_plans_owner_scope_idx
 ON stars_organization_task_plans(owner_id, team_scope, id);
