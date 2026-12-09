CREATE TABLE stars_proactive_rules (
  id TEXT PRIMARY KEY NOT NULL,
  owner_id TEXT NOT NULL,
  team_scope TEXT NOT NULL,
  organization_version INTEGER NOT NULL,
  client_request_id TEXT NOT NULL,
  request_json TEXT NOT NULL CHECK(json_valid(request_json)),
  version INTEGER NOT NULL CHECK(version>=1),
  due_at TEXT NOT NULL,
  status TEXT NOT NULL CHECK(status IN ('scheduled','pending_review','completed','cancelled','blocked')),
  state_json TEXT NOT NULL CHECK(json_valid(state_json)),
  UNIQUE(owner_id,team_scope,client_request_id),
  FOREIGN KEY(team_scope,owner_id,organization_version)
    REFERENCES stars_org_snapshots(team_scope,owner_id,version) ON DELETE CASCADE
);
--> statement-breakpoint
CREATE INDEX stars_proactive_due_idx ON stars_proactive_rules(status,due_at,id);
--> statement-breakpoint
CREATE INDEX stars_proactive_owner_idx ON stars_proactive_rules(owner_id,team_scope,id);
