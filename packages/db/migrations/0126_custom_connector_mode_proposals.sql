-- Scoped model access is proposal-only; it never grants external execution.
CREATE TABLE kosmora_custom_connector_mode_grants (
  owner_id TEXT NOT NULL,
  project_id TEXT NOT NULL,
  connector_id TEXT NOT NULL,
  mode TEXT NOT NULL CHECK(mode IN ('chat','project_chat')),
  revision INTEGER NOT NULL,
  generation TEXT NOT NULL UNIQUE,
  operation_ids_json TEXT NOT NULL CHECK(json_valid(operation_ids_json)),
  expires_at INTEGER NOT NULL,
  PRIMARY KEY(owner_id,project_id,connector_id,mode),
  FOREIGN KEY(owner_id,project_id,connector_id,revision)
    REFERENCES kosmora_custom_connector_revisions(owner_id,project_id,connector_id,revision) ON DELETE CASCADE
);
--> statement-breakpoint
CREATE TABLE kosmora_custom_connector_mode_proposals (
  generation TEXT NOT NULL REFERENCES kosmora_custom_connector_mode_grants(generation) ON DELETE CASCADE,
  proposal_id TEXT NOT NULL,
  operation_id TEXT NOT NULL,
  arguments_json TEXT NOT NULL CHECK(json_valid(arguments_json)),
  plan_sha256 TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  PRIMARY KEY(generation,proposal_id)
);
--> statement-breakpoint
CREATE TRIGGER kosmora_custom_connector_mode_grant_owner BEFORE INSERT ON kosmora_custom_connector_mode_grants
WHEN NOT EXISTS(SELECT 1 FROM projects WHERE id=NEW.project_id AND owner_id=NEW.owner_id)
 OR EXISTS(SELECT 1 FROM kosmora_owner_data_lifecycle WHERE owner_id=NEW.owner_id AND state<>'active')
BEGIN SELECT RAISE(ABORT,'CUSTOM_OWNER_FENCED'); END;
--> statement-breakpoint
CREATE TRIGGER kosmora_custom_connector_mode_grant_invalidate AFTER UPDATE OF revision,state ON kosmora_custom_connector_heads
WHEN NEW.revision<>OLD.revision OR NEW.state='revoked'
BEGIN
  DELETE FROM kosmora_custom_connector_mode_grants WHERE owner_id=NEW.owner_id AND project_id=NEW.project_id AND connector_id=NEW.connector_id;
END;
