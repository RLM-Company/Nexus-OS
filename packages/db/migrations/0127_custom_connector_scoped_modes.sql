-- Preserve all existing Chat grants and proposals. New modes require exact subjects.
CREATE TABLE kosmora_custom_connector_mode_grants_v2 (
  owner_id TEXT NOT NULL,
  project_id TEXT NOT NULL,
  connector_id TEXT NOT NULL,
  mode TEXT NOT NULL CHECK(mode IN ('chat','project_chat','work','koscode','stars','automation')),
  subject_id TEXT NOT NULL CHECK(
    (mode IN ('chat','project_chat') AND subject_id='') OR
    (mode IN ('work','koscode','stars','automation') AND length(subject_id) BETWEEN 1 AND 256)
  ),
  revision INTEGER NOT NULL,
  generation TEXT NOT NULL UNIQUE,
  operation_ids_json TEXT NOT NULL CHECK(json_valid(operation_ids_json)),
  expires_at INTEGER NOT NULL,
  PRIMARY KEY(owner_id,project_id,connector_id,mode,subject_id),
  FOREIGN KEY(owner_id,project_id,connector_id,revision)
    REFERENCES kosmora_custom_connector_revisions(owner_id,project_id,connector_id,revision) ON DELETE CASCADE
);
--> statement-breakpoint
INSERT INTO kosmora_custom_connector_mode_grants_v2(owner_id,project_id,connector_id,mode,subject_id,revision,generation,operation_ids_json,expires_at)
SELECT owner_id,project_id,connector_id,mode,'',revision,generation,operation_ids_json,expires_at FROM kosmora_custom_connector_mode_grants;
--> statement-breakpoint
CREATE TABLE kosmora_custom_connector_mode_proposals_v2 (
  generation TEXT NOT NULL REFERENCES kosmora_custom_connector_mode_grants_v2(generation) ON DELETE CASCADE,
  proposal_id TEXT NOT NULL,
  operation_id TEXT NOT NULL,
  arguments_json TEXT NOT NULL CHECK(json_valid(arguments_json)),
  plan_sha256 TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  PRIMARY KEY(generation,proposal_id)
);
--> statement-breakpoint
INSERT INTO kosmora_custom_connector_mode_proposals_v2 SELECT * FROM kosmora_custom_connector_mode_proposals;
--> statement-breakpoint
DROP TRIGGER kosmora_custom_connector_mode_grant_invalidate;
--> statement-breakpoint
DROP TABLE kosmora_custom_connector_mode_proposals;
--> statement-breakpoint
DROP TABLE kosmora_custom_connector_mode_grants;
--> statement-breakpoint
ALTER TABLE kosmora_custom_connector_mode_grants_v2 RENAME TO kosmora_custom_connector_mode_grants;
--> statement-breakpoint
ALTER TABLE kosmora_custom_connector_mode_proposals_v2 RENAME TO kosmora_custom_connector_mode_proposals;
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
