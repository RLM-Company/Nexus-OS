-- User-managed MCP connections. No secrets in catalogs or policy receipts.
CREATE TABLE kosmora_custom_mcp_connections (
  owner_id TEXT NOT NULL,
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  connector_id TEXT NOT NULL,
  endpoint TEXT NOT NULL,
  generation TEXT NOT NULL UNIQUE,
  revision INTEGER NOT NULL CHECK(revision>0),
  bearer_ciphertext TEXT,
  catalog_json TEXT CHECK(catalog_json IS NULL OR json_valid(catalog_json)),
  approved_json TEXT NOT NULL CHECK(json_valid(approved_json)),
  expires_at INTEGER NOT NULL,
  max_calls INTEGER NOT NULL CHECK(max_calls BETWEEN 1 AND 100),
  calls_admitted INTEGER NOT NULL DEFAULT 0 CHECK(calls_admitted BETWEEN 0 AND max_calls),
  PRIMARY KEY(owner_id,project_id,connector_id)
);
--> statement-breakpoint
CREATE INDEX kosmora_custom_mcp_project ON kosmora_custom_mcp_connections(project_id);
--> statement-breakpoint
CREATE TRIGGER kosmora_custom_mcp_owner_insert BEFORE INSERT ON kosmora_custom_mcp_connections
WHEN NOT EXISTS(SELECT 1 FROM projects WHERE id=NEW.project_id AND owner_id=NEW.owner_id)
 OR EXISTS(SELECT 1 FROM kosmora_owner_data_lifecycle WHERE owner_id=NEW.owner_id AND state<>'active')
BEGIN SELECT RAISE(ABORT,'CUSTOM_OWNER_FENCED'); END;
--> statement-breakpoint
CREATE TRIGGER kosmora_custom_mcp_owner_update BEFORE UPDATE ON kosmora_custom_mcp_connections
WHEN NEW.owner_id<>OLD.owner_id OR NEW.project_id<>OLD.project_id OR NEW.connector_id<>OLD.connector_id
 OR NOT EXISTS(SELECT 1 FROM projects WHERE id=NEW.project_id AND owner_id=NEW.owner_id)
 OR EXISTS(SELECT 1 FROM kosmora_owner_data_lifecycle WHERE owner_id=NEW.owner_id AND state<>'active')
BEGIN SELECT RAISE(ABORT,'CUSTOM_OWNER_FENCED'); END;
