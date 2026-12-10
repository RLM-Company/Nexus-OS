CREATE TABLE documents_v2_drafts (
  document_id TEXT PRIMARY KEY REFERENCES documents_v2(id) ON DELETE CASCADE,
  project_id TEXT NOT NULL,
  owner_id TEXT NOT NULL,
  base_revision INTEGER NOT NULL CHECK(base_revision > 0),
  token TEXT NOT NULL CHECK(length(token)=36),
  content_json TEXT NOT NULL CHECK(json_valid(content_json)),
  sha256 TEXT NOT NULL CHECK(length(sha256)=64),
  bytes INTEGER NOT NULL CHECK(bytes BETWEEN 1 AND 20000000),
  updated_at TEXT NOT NULL,
  FOREIGN KEY(project_id,owner_id) REFERENCES projects(id,owner_id) ON DELETE CASCADE
);
--> statement-breakpoint
CREATE INDEX documents_v2_drafts_owner ON documents_v2_drafts(owner_id,project_id);
--> statement-breakpoint
CREATE TRIGGER documents_v2_drafts_insert_guard BEFORE INSERT ON documents_v2_drafts BEGIN
  SELECT RAISE(ABORT,'INVALID_DRAFT_SCOPE') WHERE NOT EXISTS (SELECT 1 FROM documents_v2 d WHERE d.id=NEW.document_id AND d.owner_id=NEW.owner_id AND d.project_id=NEW.project_id);
  SELECT RAISE(ABORT,'OWNER_DATA_FENCED') WHERE EXISTS (SELECT 1 FROM kosmora_owner_data_lifecycle WHERE owner_id=NEW.owner_id AND state<>'active');
END;
--> statement-breakpoint
CREATE TRIGGER documents_v2_drafts_update_guard BEFORE UPDATE ON documents_v2_drafts BEGIN
  SELECT RAISE(ABORT,'INVALID_DRAFT_SCOPE') WHERE NEW.owner_id<>OLD.owner_id OR NEW.project_id<>OLD.project_id OR NEW.document_id<>OLD.document_id;
  SELECT RAISE(ABORT,'OWNER_DATA_FENCED') WHERE EXISTS (SELECT 1 FROM kosmora_owner_data_lifecycle WHERE owner_id=NEW.owner_id AND state<>'active');
END;
