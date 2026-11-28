--> statement-breakpoint
CREATE TABLE IF NOT EXISTS kosmora_service_connections (
  owner_id TEXT NOT NULL,
  service TEXT NOT NULL CHECK(service IN ('gmail','calendar')),
  connection_id TEXT,
  grant_ciphertext TEXT,
  grant_version INTEGER NOT NULL DEFAULT 0,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (owner_id, service)
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS kosmora_service_operations (
  operation_id TEXT PRIMARY KEY NOT NULL,
  owner_id TEXT NOT NULL,
  service TEXT NOT NULL CHECK(service IN ('gmail','calendar')),
  client_request_id TEXT NOT NULL,
  kind TEXT NOT NULL,
  summary TEXT NOT NULL,
  state TEXT NOT NULL CHECK(state IN ('reserved','completed','uncertain','failed')),
  result_json TEXT CHECK(result_json IS NULL OR json_valid(result_json)),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE(owner_id, service, client_request_id)
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS kosmora_service_operations_owner_idx
  ON kosmora_service_operations(owner_id, service, created_at);
