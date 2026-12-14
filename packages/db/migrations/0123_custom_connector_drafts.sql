-- Inert custom integration drafts only; no executable grants or credentials.
CREATE TABLE kosmora_custom_connector_revisions (
  owner_id TEXT NOT NULL,
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  connector_id TEXT NOT NULL,
  revision INTEGER NOT NULL CHECK(revision>0),
  draft_sha256 TEXT NOT NULL,
  draft_json TEXT NOT NULL CHECK(json_valid(draft_json)),
  created_at TEXT NOT NULL,
  PRIMARY KEY(owner_id,project_id,connector_id,revision)
);
--> statement-breakpoint
CREATE TABLE kosmora_custom_connector_heads (
  owner_id TEXT NOT NULL,
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  connector_id TEXT NOT NULL,
  revision INTEGER NOT NULL CHECK(revision>0),
  state TEXT NOT NULL CHECK(state IN ('draft','revoked')),
  updated_at TEXT NOT NULL,
  PRIMARY KEY(owner_id,project_id,connector_id),
  FOREIGN KEY(owner_id,project_id,connector_id,revision)
    REFERENCES kosmora_custom_connector_revisions(owner_id,project_id,connector_id,revision)
);
--> statement-breakpoint
CREATE INDEX kosmora_custom_connector_revisions_project ON kosmora_custom_connector_revisions(project_id);
--> statement-breakpoint
CREATE INDEX kosmora_custom_connector_heads_project ON kosmora_custom_connector_heads(project_id);
--> statement-breakpoint
CREATE TRIGGER kosmora_custom_connector_revision_immutable BEFORE UPDATE ON kosmora_custom_connector_revisions
BEGIN SELECT RAISE(ABORT,'CUSTOM_REVISION_IMMUTABLE'); END;
--> statement-breakpoint
CREATE TRIGGER kosmora_custom_connector_revision_owner BEFORE INSERT ON kosmora_custom_connector_revisions
WHEN NOT EXISTS(SELECT 1 FROM projects WHERE id=NEW.project_id AND owner_id=NEW.owner_id)
 OR EXISTS(SELECT 1 FROM kosmora_owner_data_lifecycle WHERE owner_id=NEW.owner_id AND state<>'active')
BEGIN SELECT RAISE(ABORT,'CUSTOM_OWNER_FENCED'); END;
--> statement-breakpoint
CREATE TRIGGER kosmora_custom_connector_head_owner_insert BEFORE INSERT ON kosmora_custom_connector_heads
WHEN NOT EXISTS(SELECT 1 FROM projects WHERE id=NEW.project_id AND owner_id=NEW.owner_id)
 OR EXISTS(SELECT 1 FROM kosmora_owner_data_lifecycle WHERE owner_id=NEW.owner_id AND state<>'active')
BEGIN SELECT RAISE(ABORT,'CUSTOM_OWNER_FENCED'); END;
--> statement-breakpoint
CREATE TRIGGER kosmora_custom_connector_head_owner_update BEFORE UPDATE ON kosmora_custom_connector_heads
WHEN NEW.owner_id<>OLD.owner_id OR NEW.project_id<>OLD.project_id OR NEW.connector_id<>OLD.connector_id
 OR NOT EXISTS(SELECT 1 FROM projects WHERE id=NEW.project_id AND owner_id=NEW.owner_id)
 OR EXISTS(SELECT 1 FROM kosmora_owner_data_lifecycle WHERE owner_id=NEW.owner_id AND state<>'active')
BEGIN SELECT RAISE(ABORT,'CUSTOM_OWNER_FENCED'); END;
