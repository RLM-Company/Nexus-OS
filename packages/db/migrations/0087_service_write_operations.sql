CREATE TABLE kosmora_service_write_operations (
  id TEXT PRIMARY KEY NOT NULL,
  owner_id TEXT NOT NULL,
  project_id TEXT NOT NULL,
  service TEXT NOT NULL,
  request_id TEXT NOT NULL,
  connection_id TEXT NOT NULL,
  owner_epoch INTEGER NOT NULL,
  argument_version INTEGER NOT NULL,
  arguments_json TEXT NOT NULL,
  snapshot_json TEXT NOT NULL,
  status TEXT NOT NULL CHECK(status IN ('preview','running','uncertain','completed','observed','rejected','cancelled')),
  reason TEXT,
  provider_acknowledged INTEGER NOT NULL DEFAULT 0 CHECK(provider_acknowledged IN (0,1)),
  inbox_id TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE(owner_id,project_id,service,request_id),
  FOREIGN KEY(owner_id,project_id,service)
    REFERENCES kosmora_service_accounts(owner_id,project_id,service) ON DELETE CASCADE
);
--> statement-breakpoint
CREATE INDEX kosmora_service_write_operations_journal
  ON kosmora_service_write_operations(owner_id,project_id,service,updated_at DESC);
--> statement-breakpoint
CREATE TABLE kosmora_mcp_connection_state (
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  owner_id TEXT NOT NULL,
  generation INTEGER NOT NULL,
  enabled INTEGER NOT NULL CHECK(enabled IN (0,1)),
  PRIMARY KEY(project_id,owner_id)
);
