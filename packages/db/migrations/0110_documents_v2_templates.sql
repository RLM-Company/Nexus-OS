CREATE TABLE documents_v2_templates (
  id TEXT NOT NULL,
  revision INTEGER NOT NULL CHECK(revision BETWEEN 1 AND 100),
  project_id TEXT NOT NULL,
  owner_id TEXT NOT NULL,
  content_json TEXT NOT NULL CHECK(length(CAST(content_json AS BLOB))<=64000),
  sha256 TEXT NOT NULL CHECK(length(sha256)=64),
  created_at TEXT NOT NULL,
  PRIMARY KEY(id,revision),
  FOREIGN KEY(project_id,owner_id) REFERENCES projects(id,owner_id) ON DELETE CASCADE
);
--> statement-breakpoint
CREATE INDEX documents_v2_templates_scope ON documents_v2_templates(owner_id,project_id,id,revision);
--> statement-breakpoint
CREATE TRIGGER documents_v2_template_fence BEFORE INSERT ON documents_v2_templates BEGIN
  SELECT RAISE(ABORT,'OWNER_DATA_FENCED') WHERE EXISTS (SELECT 1 FROM kosmora_owner_data_lifecycle WHERE owner_id=NEW.owner_id AND state<>'active');
  SELECT RAISE(ABORT,'TEMPLATE_SCOPE_CHANGED') WHERE EXISTS (SELECT 1 FROM documents_v2_templates t WHERE t.id=NEW.id AND (t.owner_id<>NEW.owner_id OR t.project_id<>NEW.project_id));
END;
--> statement-breakpoint
CREATE TRIGGER documents_v2_template_immutable BEFORE UPDATE ON documents_v2_templates BEGIN
  SELECT RAISE(ABORT,'IMMUTABLE_TEMPLATE_REVISION');
END;
