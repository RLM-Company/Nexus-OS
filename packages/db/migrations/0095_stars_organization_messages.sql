CREATE TABLE stars_organization_messages (
  sequence INTEGER PRIMARY KEY AUTOINCREMENT,
  owner_id TEXT NOT NULL,
  team_scope TEXT NOT NULL,
  client_request_id TEXT NOT NULL,
  organization_version INTEGER NOT NULL,
  request_json TEXT NOT NULL CHECK(json_valid(request_json)),
  message_json TEXT NOT NULL CHECK(json_valid(message_json)),
  created_at TEXT NOT NULL,
  UNIQUE(owner_id, team_scope, client_request_id),
  FOREIGN KEY(team_scope, owner_id, organization_version)
    REFERENCES stars_org_snapshots(team_scope, owner_id, version) ON DELETE CASCADE
);
--> statement-breakpoint
CREATE INDEX stars_organization_messages_history_idx
  ON stars_organization_messages(owner_id, team_scope, sequence DESC);
