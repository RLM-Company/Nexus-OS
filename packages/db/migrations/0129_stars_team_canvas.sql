CREATE TABLE stars_team_canvas (
  owner_id TEXT NOT NULL,
  team_scope TEXT NOT NULL,
  version INTEGER NOT NULL CHECK(version>=1),
  organization_version INTEGER NOT NULL,
  canvas_json TEXT NOT NULL CHECK(json_valid(canvas_json) AND length(CAST(canvas_json AS BLOB))<=262144),
  changed_at TEXT NOT NULL,
  PRIMARY KEY(owner_id,team_scope),
  FOREIGN KEY(team_scope,owner_id,organization_version)
    REFERENCES stars_org_snapshots(team_scope,owner_id,version) ON DELETE CASCADE
);
