CREATE TABLE documents_v2_image_assets (
  id TEXT PRIMARY KEY,
  document_id TEXT NOT NULL REFERENCES documents_v2(id) ON DELETE CASCADE,
  project_id TEXT NOT NULL,
  owner_id TEXT NOT NULL,
  mime TEXT NOT NULL CHECK(mime IN ('image/png','image/jpeg','image/webp')),
  width INTEGER NOT NULL CHECK(width BETWEEN 1 AND 4096),
  height INTEGER NOT NULL CHECK(height BETWEEN 1 AND 4096),
  bytes INTEGER NOT NULL CHECK(bytes BETWEEN 1 AND 8000000),
  sha256 TEXT NOT NULL CHECK(length(sha256)=64),
  data BLOB NOT NULL CHECK(length(data)=bytes),
  created_at TEXT NOT NULL,
  FOREIGN KEY(project_id,owner_id) REFERENCES projects(id,owner_id) ON DELETE CASCADE,
  UNIQUE(document_id,sha256)
);
--> statement-breakpoint
CREATE INDEX documents_v2_image_owner ON documents_v2_image_assets(owner_id,project_id,document_id);
--> statement-breakpoint
CREATE TRIGGER documents_v2_image_insert_guard BEFORE INSERT ON documents_v2_image_assets BEGIN
  SELECT RAISE(ABORT,'INVALID_IMAGE_SCOPE') WHERE NOT EXISTS (SELECT 1 FROM documents_v2 d WHERE d.id=NEW.document_id AND d.owner_id=NEW.owner_id AND d.project_id=NEW.project_id);
  SELECT RAISE(ABORT,'OWNER_DATA_FENCED') WHERE EXISTS (SELECT 1 FROM kosmora_owner_data_lifecycle WHERE owner_id=NEW.owner_id AND state<>'active');
END;
--> statement-breakpoint
CREATE TRIGGER documents_v2_image_immutable BEFORE UPDATE ON documents_v2_image_assets BEGIN
  SELECT RAISE(ABORT,'IMMUTABLE_IMAGE_ASSET');
END;
