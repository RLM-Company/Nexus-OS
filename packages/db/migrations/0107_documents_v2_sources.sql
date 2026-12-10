CREATE TABLE documents_v2_sources (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL,
  owner_id TEXT NOT NULL,
  name TEXT NOT NULL,
  format TEXT NOT NULL CHECK(format IN ('pdf','docx','txt','csv')),
  bytes INTEGER NOT NULL CHECK(bytes BETWEEN 1 AND 100000000),
  sha256 TEXT NOT NULL CHECK(length(sha256)=64),
  received INTEGER NOT NULL DEFAULT 0 CHECK(received BETWEEN 0 AND bytes),
  sealed INTEGER NOT NULL DEFAULT 0 CHECK(sealed IN (0,1)),
  created_at TEXT NOT NULL,
  CHECK(sealed=0 OR received=bytes),
  FOREIGN KEY(project_id,owner_id) REFERENCES projects(id,owner_id) ON DELETE CASCADE
);
--> statement-breakpoint
CREATE INDEX documents_v2_sources_scope ON documents_v2_sources(owner_id,project_id);
--> statement-breakpoint
CREATE TABLE documents_v2_source_chunks (
  source_id TEXT NOT NULL REFERENCES documents_v2_sources(id) ON DELETE CASCADE,
  offset_bytes INTEGER NOT NULL CHECK(offset_bytes>=0),
  sha256 TEXT NOT NULL CHECK(length(sha256)=64),
  data BLOB NOT NULL CHECK(length(data) BETWEEN 1 AND 1000000),
  PRIMARY KEY(source_id,offset_bytes)
);
--> statement-breakpoint
CREATE TRIGGER documents_v2_source_insert_fence BEFORE INSERT ON documents_v2_sources BEGIN
  SELECT RAISE(ABORT,'OWNER_DATA_FENCED') WHERE EXISTS (SELECT 1 FROM kosmora_owner_data_lifecycle WHERE owner_id=NEW.owner_id AND state<>'active');
END;
--> statement-breakpoint
CREATE TRIGGER documents_v2_source_update_fence BEFORE UPDATE ON documents_v2_sources BEGIN
  SELECT RAISE(ABORT,'OWNER_DATA_FENCED') WHERE EXISTS (SELECT 1 FROM kosmora_owner_data_lifecycle WHERE owner_id=NEW.owner_id AND state<>'active');
  SELECT RAISE(ABORT,'IMMUTABLE_SOURCE') WHERE OLD.sealed=1 OR NEW.id<>OLD.id OR NEW.owner_id<>OLD.owner_id OR NEW.project_id<>OLD.project_id OR NEW.name<>OLD.name OR NEW.format<>OLD.format OR NEW.bytes<>OLD.bytes OR NEW.sha256<>OLD.sha256 OR NEW.created_at<>OLD.created_at OR NEW.received<OLD.received;
END;
--> statement-breakpoint
CREATE TRIGGER documents_v2_source_chunk_fence BEFORE INSERT ON documents_v2_source_chunks BEGIN
  SELECT RAISE(ABORT,'OWNER_DATA_FENCED') WHERE EXISTS (SELECT 1 FROM documents_v2_sources s JOIN kosmora_owner_data_lifecycle l ON l.owner_id=s.owner_id WHERE s.id=NEW.source_id AND l.state<>'active');
  SELECT RAISE(ABORT,'IMMUTABLE_SOURCE') WHERE EXISTS (SELECT 1 FROM documents_v2_sources s WHERE s.id=NEW.source_id AND s.sealed=1);
END;
--> statement-breakpoint
CREATE TRIGGER documents_v2_source_chunk_immutable BEFORE UPDATE ON documents_v2_source_chunks BEGIN
  SELECT RAISE(ABORT,'IMMUTABLE_SOURCE_CHUNK');
END;
