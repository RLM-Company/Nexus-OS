CREATE TABLE documents_v2_jobs (
  source_id TEXT PRIMARY KEY REFERENCES documents_v2_sources(id) ON DELETE CASCADE,
  status TEXT NOT NULL CHECK(status IN ('queued','running','cancelling','cancelled','failed','done')),
  attempt INTEGER NOT NULL CHECK(attempt BETWEEN 0 AND 20),
  claim_token TEXT,
  error_code TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  CHECK((status IN ('running','cancelling') AND claim_token IS NOT NULL) OR (status NOT IN ('running','cancelling') AND claim_token IS NULL))
);
--> statement-breakpoint
CREATE INDEX documents_v2_jobs_queue ON documents_v2_jobs(status,updated_at,source_id);
--> statement-breakpoint
CREATE TRIGGER documents_v2_jobs_insert_guard BEFORE INSERT ON documents_v2_jobs BEGIN
  SELECT RAISE(ABORT,'INVALID_SOURCE') WHERE NOT EXISTS (SELECT 1 FROM documents_v2_sources s WHERE s.id=NEW.source_id AND s.sealed=1);
  SELECT RAISE(ABORT,'OWNER_DATA_FENCED') WHERE EXISTS (SELECT 1 FROM documents_v2_sources s JOIN kosmora_owner_data_lifecycle l ON l.owner_id=s.owner_id WHERE s.id=NEW.source_id AND l.state<>'active');
END;
--> statement-breakpoint
CREATE TRIGGER documents_v2_jobs_admission_guard BEFORE UPDATE ON documents_v2_jobs WHEN NEW.status IN ('queued','running') BEGIN
  SELECT RAISE(ABORT,'OWNER_DATA_FENCED') WHERE EXISTS (SELECT 1 FROM documents_v2_sources s JOIN kosmora_owner_data_lifecycle l ON l.owner_id=s.owner_id WHERE s.id=NEW.source_id AND l.state<>'active');
END;
