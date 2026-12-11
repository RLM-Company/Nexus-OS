DROP TRIGGER documents_v2_generation_insert_guard;
--> statement-breakpoint
DROP TRIGGER documents_v2_generation_update_guard;
--> statement-breakpoint
ALTER TABLE documents_v2_generation_jobs RENAME TO documents_v2_generation_jobs_previous;
--> statement-breakpoint
CREATE TABLE documents_v2_generation_jobs (
  id TEXT PRIMARY KEY,
  document_id TEXT NOT NULL,
  revision INTEGER NOT NULL,
  owner_id TEXT NOT NULL,
  project_id TEXT NOT NULL,
  kind TEXT NOT NULL CHECK(kind IN ('plan','section','selection','review')),
  block_id TEXT,
  input_sha256 TEXT NOT NULL CHECK(length(input_sha256)=64),
  status TEXT NOT NULL CHECK(status IN ('running','cancelling','succeeded','failed','cancelled')),
  result_json TEXT CHECK(result_json IS NULL OR (json_valid(result_json) AND length(CAST(result_json AS BLOB))<=128000)),
  result_sha256 TEXT,
  error_code TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  CHECK((kind IN ('plan','review') AND block_id IS NULL) OR (kind IN ('section','selection') AND block_id IS NOT NULL)),
  CHECK((status='succeeded' AND result_json IS NOT NULL AND length(result_sha256)=64) OR (status<>'succeeded' AND result_json IS NULL AND result_sha256 IS NULL)),
  FOREIGN KEY(document_id,revision) REFERENCES documents_v2_revisions(document_id,revision) ON DELETE CASCADE,
  FOREIGN KEY(project_id,owner_id) REFERENCES projects(id,owner_id) ON DELETE CASCADE
);

--> statement-breakpoint
INSERT INTO documents_v2_generation_jobs SELECT * FROM documents_v2_generation_jobs_previous;
--> statement-breakpoint
DROP TABLE documents_v2_generation_jobs_previous;
--> statement-breakpoint
CREATE INDEX documents_v2_generation_scope ON documents_v2_generation_jobs(owner_id,project_id,document_id,created_at);
--> statement-breakpoint
CREATE UNIQUE INDEX documents_v2_generation_active_owner ON documents_v2_generation_jobs(owner_id) WHERE status IN ('running','cancelling');
--> statement-breakpoint
CREATE TRIGGER documents_v2_generation_insert_guard BEFORE INSERT ON documents_v2_generation_jobs BEGIN
  SELECT RAISE(ABORT,'INVALID_GENERATION_SCOPE') WHERE NOT EXISTS (SELECT 1 FROM documents_v2 d WHERE d.id=NEW.document_id AND d.owner_id=NEW.owner_id AND d.project_id=NEW.project_id AND d.current_revision=NEW.revision);
  SELECT RAISE(ABORT,'OWNER_DATA_FENCED') WHERE EXISTS (SELECT 1 FROM kosmora_owner_data_lifecycle WHERE owner_id=NEW.owner_id AND state<>'active');
END;
--> statement-breakpoint
CREATE TRIGGER documents_v2_generation_update_guard BEFORE UPDATE ON documents_v2_generation_jobs BEGIN
  SELECT RAISE(ABORT,'IMMUTABLE_GENERATION_BINDING') WHERE NEW.id<>OLD.id OR NEW.owner_id<>OLD.owner_id OR NEW.project_id<>OLD.project_id OR NEW.document_id<>OLD.document_id OR NEW.revision<>OLD.revision OR NEW.kind<>OLD.kind OR NEW.block_id IS NOT OLD.block_id OR NEW.input_sha256<>OLD.input_sha256 OR NEW.created_at<>OLD.created_at OR OLD.status IN ('succeeded','failed','cancelled');
  SELECT RAISE(ABORT,'OWNER_DATA_FENCED') WHERE NEW.status='succeeded' AND EXISTS (SELECT 1 FROM kosmora_owner_data_lifecycle WHERE owner_id=NEW.owner_id AND state<>'active');
END;
