CREATE TABLE documents_v2_layout_samples (
  source_id TEXT PRIMARY KEY REFERENCES documents_v2_sources(id) ON DELETE CASCADE,
  original_sha256 TEXT NOT NULL CHECK(length(original_sha256)=64),
  reader_version TEXT NOT NULL,
  sample_json TEXT NOT NULL CHECK(length(CAST(sample_json AS BLOB))<=4096)
);
--> statement-breakpoint
CREATE TRIGGER documents_v2_layout_sample_guard BEFORE INSERT ON documents_v2_layout_samples BEGIN
  SELECT RAISE(ABORT,'INVALID_LAYOUT_SOURCE') WHERE NOT EXISTS (SELECT 1 FROM documents_v2_sources s WHERE s.id=NEW.source_id AND s.sealed=1 AND s.sha256=NEW.original_sha256);
  SELECT RAISE(ABORT,'OWNER_DATA_FENCED') WHERE EXISTS (SELECT 1 FROM documents_v2_sources s JOIN kosmora_owner_data_lifecycle l ON l.owner_id=s.owner_id WHERE s.id=NEW.source_id AND l.state<>'active');
END;
--> statement-breakpoint
CREATE TRIGGER documents_v2_layout_sample_immutable BEFORE UPDATE ON documents_v2_layout_samples BEGIN
  SELECT RAISE(ABORT,'IMMUTABLE_LAYOUT_SAMPLE');
END;
