CREATE TABLE presentation_references (
  id TEXT PRIMARY KEY,
  owner_id TEXT NOT NULL,
  presentation_id TEXT NOT NULL,
  name TEXT NOT NULL,
  mime TEXT NOT NULL CHECK (mime IN ('image/png','image/jpeg')),
  sha256 TEXT NOT NULL CHECK (length(sha256)=64),
  size_bytes INTEGER NOT NULL CHECK (size_bytes BETWEEN 1 AND 1000000),
  bytes BLOB NOT NULL CHECK (length(bytes)=size_bytes),
  created_at TEXT NOT NULL,
  UNIQUE (presentation_id,sha256),
  FOREIGN KEY (presentation_id,owner_id) REFERENCES presentations(id,owner_id) ON DELETE CASCADE
);
--> statement-breakpoint
CREATE INDEX presentation_references_owner ON presentation_references(owner_id,presentation_id);
--> statement-breakpoint
CREATE TRIGGER presentation_references_fence_insert BEFORE INSERT ON presentation_references BEGIN
  SELECT RAISE(ABORT, 'OWNER_DATA_FENCED') WHERE EXISTS
    (SELECT 1 FROM kosmora_owner_data_lifecycle WHERE owner_id=NEW.owner_id AND state<>'active');
END;
--> statement-breakpoint
CREATE TRIGGER presentation_references_immutable BEFORE UPDATE ON presentation_references BEGIN
  SELECT RAISE(ABORT, 'PRESENTATION_REFERENCE_IMMUTABLE');
END;
