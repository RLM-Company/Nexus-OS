CREATE TABLE stars_organization_memory (
  id TEXT PRIMARY KEY NOT NULL,
  owner_id TEXT NOT NULL,
  team_scope TEXT NOT NULL,
  organization_version INTEGER NOT NULL,
  client_request_id TEXT NOT NULL,
  request_json TEXT NOT NULL CHECK(json_valid(request_json)),
  version INTEGER NOT NULL CHECK(version>=1),
  state_json TEXT NOT NULL CHECK(json_valid(state_json)),
  UNIQUE(owner_id,team_scope,client_request_id),
  FOREIGN KEY(team_scope,owner_id,organization_version)
    REFERENCES stars_org_snapshots(team_scope,owner_id,version) ON DELETE CASCADE
);
--> statement-breakpoint
CREATE INDEX stars_organization_memory_scope_idx
 ON stars_organization_memory(owner_id,team_scope,id);
--> statement-breakpoint
CREATE TABLE stars_organization_memory_grants (
  memory_id TEXT NOT NULL REFERENCES stars_organization_memory(id) ON DELETE CASCADE,
  membership_id TEXT NOT NULL REFERENCES stars_organization_members(id) ON DELETE CASCADE,
  owner_id TEXT NOT NULL,
  PRIMARY KEY(memory_id,membership_id)
);
--> statement-breakpoint
CREATE INDEX stars_organization_memory_grants_member_idx
 ON stars_organization_memory_grants(membership_id,memory_id);
