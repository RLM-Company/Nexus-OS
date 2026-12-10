CREATE TABLE documents_v2 (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL,
  owner_id TEXT NOT NULL,
  current_revision INTEGER NOT NULL CHECK(current_revision > 0),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  FOREIGN KEY(project_id,owner_id) REFERENCES projects(id,owner_id) ON DELETE CASCADE
);
--> statement-breakpoint
CREATE INDEX documents_v2_owner_project ON documents_v2(owner_id,project_id);
--> statement-breakpoint
CREATE TABLE documents_v2_revisions (
  document_id TEXT NOT NULL REFERENCES documents_v2(id) ON DELETE CASCADE,
  revision INTEGER NOT NULL CHECK(revision > 0),
  content_json TEXT NOT NULL CHECK(json_valid(content_json)),
  sha256 TEXT NOT NULL CHECK(length(sha256)=64),
  bytes INTEGER NOT NULL CHECK(bytes > 0),
  restored_from INTEGER,
  created_at TEXT NOT NULL,
  PRIMARY KEY(document_id,revision)
);
--> statement-breakpoint
CREATE TABLE documents_v2_checkpoints (
  project_id TEXT NOT NULL,
  owner_id TEXT NOT NULL,
  run_id TEXT NOT NULL,
  source_id TEXT NOT NULL,
  source_revision INTEGER NOT NULL CHECK(source_revision > 0),
  ordinal INTEGER NOT NULL CHECK(ordinal >= 0),
  input_sha256 TEXT NOT NULL CHECK(length(input_sha256)=64),
  result_json TEXT NOT NULL CHECK(json_valid(result_json)),
  created_at TEXT NOT NULL,
  PRIMARY KEY(project_id,owner_id,run_id,source_id,source_revision,ordinal),
  FOREIGN KEY(project_id,owner_id) REFERENCES projects(id,owner_id) ON DELETE CASCADE
);
--> statement-breakpoint
CREATE TRIGGER documents_v2_insert_fence BEFORE INSERT ON documents_v2 BEGIN
  SELECT RAISE(ABORT,'OWNER_DATA_FENCED') WHERE EXISTS (SELECT 1 FROM kosmora_owner_data_lifecycle WHERE owner_id=NEW.owner_id AND state<>'active');
END;
--> statement-breakpoint
CREATE TRIGGER documents_v2_update_fence BEFORE UPDATE ON documents_v2 BEGIN
  SELECT RAISE(ABORT,'OWNER_DATA_FENCED') WHERE EXISTS (SELECT 1 FROM kosmora_owner_data_lifecycle WHERE owner_id=NEW.owner_id AND state<>'active');
END;
--> statement-breakpoint
CREATE TRIGGER documents_v2_revision_fence BEFORE INSERT ON documents_v2_revisions BEGIN
  SELECT RAISE(ABORT,'OWNER_DATA_FENCED') WHERE EXISTS (SELECT 1 FROM documents_v2 d JOIN kosmora_owner_data_lifecycle l ON l.owner_id=d.owner_id WHERE d.id=NEW.document_id AND l.state<>'active');
END;
--> statement-breakpoint
CREATE TRIGGER documents_v2_revision_immutable BEFORE UPDATE ON documents_v2_revisions BEGIN
  SELECT RAISE(ABORT,'IMMUTABLE_DOCUMENT_REVISION');
END;
--> statement-breakpoint
CREATE TRIGGER documents_v2_checkpoint_fence BEFORE INSERT ON documents_v2_checkpoints BEGIN
  SELECT RAISE(ABORT,'OWNER_DATA_FENCED') WHERE EXISTS (SELECT 1 FROM kosmora_owner_data_lifecycle WHERE owner_id=NEW.owner_id AND state<>'active');
END;
--> statement-breakpoint
CREATE TRIGGER documents_v2_checkpoint_immutable BEFORE UPDATE ON documents_v2_checkpoints BEGIN
  SELECT RAISE(ABORT,'IMMUTABLE_DOCUMENT_CHECKPOINT');
END;
