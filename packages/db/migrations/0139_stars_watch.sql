CREATE TABLE stars_watch (
  owner_id TEXT NOT NULL,
  team_scope TEXT NOT NULL,
  organization_version INTEGER NOT NULL,
  version INTEGER NOT NULL CHECK(version>=1),
  cadence TEXT NOT NULL CHECK(cadence IN ('off','normal','quiet')),
  next_check TEXT NOT NULL,
  receipts TEXT NOT NULL CHECK(json_valid(receipts) AND json_type(receipts)='array'),
  PRIMARY KEY(owner_id,team_scope),
  FOREIGN KEY(team_scope,owner_id,organization_version)
    REFERENCES stars_org_snapshots(team_scope,owner_id,version) ON DELETE CASCADE
);
--> statement-breakpoint
CREATE INDEX stars_watch_due_idx ON stars_watch(next_check) WHERE cadence<>'off';
