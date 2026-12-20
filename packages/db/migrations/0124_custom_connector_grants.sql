-- Credentials are sealed in application code, never copied into draft exports.
CREATE TABLE kosmora_custom_connector_grants (
  owner_id TEXT NOT NULL,
  project_id TEXT NOT NULL,
  connector_id TEXT NOT NULL,
  revision INTEGER NOT NULL,
  generation TEXT NOT NULL UNIQUE,
  operation_ids_json TEXT NOT NULL CHECK(json_valid(operation_ids_json)),
  credential_ciphertext TEXT,
  expires_at INTEGER NOT NULL,
  max_calls INTEGER NOT NULL CHECK(max_calls BETWEEN 1 AND 100),
  calls_admitted INTEGER NOT NULL DEFAULT 0 CHECK(calls_admitted>=0 AND calls_admitted<=max_calls),
  created_at TEXT NOT NULL,
  PRIMARY KEY(owner_id,project_id,connector_id),
  FOREIGN KEY(owner_id,project_id,connector_id,revision)
    REFERENCES kosmora_custom_connector_revisions(owner_id,project_id,connector_id,revision) ON DELETE CASCADE
);
--> statement-breakpoint
CREATE INDEX kosmora_custom_connector_grants_owner ON kosmora_custom_connector_grants(owner_id);
--> statement-breakpoint
CREATE TRIGGER kosmora_custom_connector_grant_owner_insert BEFORE INSERT ON kosmora_custom_connector_grants
WHEN NOT EXISTS(SELECT 1 FROM projects WHERE id=NEW.project_id AND owner_id=NEW.owner_id)
 OR EXISTS(SELECT 1 FROM kosmora_owner_data_lifecycle WHERE owner_id=NEW.owner_id AND state<>'active')
BEGIN SELECT RAISE(ABORT,'CUSTOM_OWNER_FENCED'); END;
--> statement-breakpoint
CREATE TRIGGER kosmora_custom_connector_grant_owner_update BEFORE UPDATE ON kosmora_custom_connector_grants
WHEN NEW.owner_id<>OLD.owner_id OR NEW.project_id<>OLD.project_id OR NEW.connector_id<>OLD.connector_id
 OR NOT EXISTS(SELECT 1 FROM projects WHERE id=NEW.project_id AND owner_id=NEW.owner_id)
 OR EXISTS(SELECT 1 FROM kosmora_owner_data_lifecycle WHERE owner_id=NEW.owner_id AND state<>'active')
BEGIN SELECT RAISE(ABORT,'CUSTOM_OWNER_FENCED'); END;
--> statement-breakpoint
CREATE TRIGGER kosmora_custom_connector_grant_invalidate AFTER UPDATE OF revision,state ON kosmora_custom_connector_heads
WHEN NEW.revision<>OLD.revision OR NEW.state='revoked'
BEGIN
  DELETE FROM kosmora_custom_connector_grants WHERE owner_id=NEW.owner_id AND project_id=NEW.project_id AND connector_id=NEW.connector_id;
END;
