CREATE TABLE presentation_renders (
  id TEXT PRIMARY KEY,
  owner_id TEXT NOT NULL,
  presentation_id TEXT NOT NULL,
  slide_id TEXT NOT NULL,
  source_version INTEGER NOT NULL CHECK (source_version > 0),
  mime TEXT NOT NULL CHECK (mime IN ('image/png','image/jpeg')),
  width INTEGER NOT NULL CHECK (width BETWEEN 1 AND 4096),
  height INTEGER NOT NULL CHECK (height BETWEEN 1 AND 4096),
  sha256 TEXT NOT NULL CHECK (length(sha256)=64),
  size_bytes INTEGER NOT NULL CHECK (size_bytes BETWEEN 1 AND 8388608),
  bytes BLOB NOT NULL CHECK (length(bytes)=size_bytes),
  created_at TEXT NOT NULL,
  UNIQUE (presentation_id,slide_id,source_version,sha256),
  FOREIGN KEY (presentation_id,owner_id) REFERENCES presentations(id,owner_id) ON DELETE CASCADE
);
--> statement-breakpoint
CREATE INDEX presentation_renders_owner ON presentation_renders(owner_id,presentation_id,slide_id);
--> statement-breakpoint
CREATE TRIGGER presentation_renders_fence_insert BEFORE INSERT ON presentation_renders BEGIN
  SELECT RAISE(ABORT, 'OWNER_DATA_FENCED') WHERE EXISTS
    (SELECT 1 FROM kosmora_owner_data_lifecycle WHERE owner_id=NEW.owner_id AND state<>'active');
END;
--> statement-breakpoint
CREATE TRIGGER presentation_renders_immutable BEFORE UPDATE ON presentation_renders BEGIN
  SELECT RAISE(ABORT, 'PRESENTATION_RENDER_IMMUTABLE');
END;
