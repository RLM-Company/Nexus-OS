CREATE TABLE documents_v2_extractions (
  source_id TEXT PRIMARY KEY REFERENCES documents_v2_sources(id) ON DELETE CASCADE,
  original_sha256 TEXT NOT NULL CHECK(length(original_sha256)=64),
  total_pages INTEGER NOT NULL CHECK(total_pages BETWEEN 1 AND 10000),
  reader_version TEXT NOT NULL
);
--> statement-breakpoint
CREATE TABLE documents_v2_pages (
  source_id TEXT NOT NULL REFERENCES documents_v2_extractions(source_id) ON DELETE CASCADE,
  page INTEGER NOT NULL CHECK(page BETWEEN 1 AND 10000),
  state TEXT NOT NULL CHECK(state IN ('text','ocr','blank','unreadable','failed')),
  text TEXT,
  sha256 TEXT,
  bytes INTEGER NOT NULL CHECK(bytes BETWEEN 0 AND 2000000),
  CHECK((state IN ('text','ocr') AND text IS NOT NULL AND length(sha256)=64 AND sha256 IS NOT NULL AND bytes>0) OR (state IN ('blank','unreadable','failed') AND text IS NULL AND sha256 IS NULL AND bytes=0)),
  PRIMARY KEY(source_id,page)
);
--> statement-breakpoint
CREATE TRIGGER documents_v2_extraction_guard BEFORE INSERT ON documents_v2_extractions BEGIN
  SELECT RAISE(ABORT,'INVALID_SOURCE') WHERE NOT EXISTS (SELECT 1 FROM documents_v2_sources s WHERE s.id=NEW.source_id AND s.sealed=1 AND s.sha256=NEW.original_sha256);
  SELECT RAISE(ABORT,'OWNER_DATA_FENCED') WHERE EXISTS (SELECT 1 FROM documents_v2_sources s JOIN kosmora_owner_data_lifecycle l ON l.owner_id=s.owner_id WHERE s.id=NEW.source_id AND l.state<>'active');
END;
--> statement-breakpoint
CREATE TRIGGER documents_v2_page_guard BEFORE INSERT ON documents_v2_pages BEGIN
  SELECT RAISE(ABORT,'INVALID_PAGE') WHERE NOT EXISTS (SELECT 1 FROM documents_v2_extractions e WHERE e.source_id=NEW.source_id AND NEW.page<=e.total_pages);
  SELECT RAISE(ABORT,'OWNER_DATA_FENCED') WHERE EXISTS (SELECT 1 FROM documents_v2_sources s JOIN kosmora_owner_data_lifecycle l ON l.owner_id=s.owner_id WHERE s.id=NEW.source_id AND l.state<>'active');
END;
--> statement-breakpoint
CREATE TRIGGER documents_v2_extraction_immutable BEFORE UPDATE ON documents_v2_extractions BEGIN
  SELECT RAISE(ABORT,'IMMUTABLE_EXTRACTION');
END;
--> statement-breakpoint
CREATE TRIGGER documents_v2_page_immutable BEFORE UPDATE ON documents_v2_pages BEGIN
  SELECT RAISE(ABORT,'IMMUTABLE_PAGE');
END;
