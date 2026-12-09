CREATE TABLE image_studio_collections (
  id TEXT PRIMARY KEY,
  owner_id TEXT NOT NULL,
  name TEXT NOT NULL,
  job_ids_json TEXT NOT NULL CHECK(length(job_ids_json)<=10000),
  version INTEGER NOT NULL CHECK(version>0),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
--> statement-breakpoint
CREATE INDEX image_studio_collections_owner ON image_studio_collections(owner_id);
--> statement-breakpoint
CREATE TRIGGER image_studio_collection_insert_fence BEFORE INSERT ON image_studio_collections BEGIN
  SELECT RAISE(ABORT,'OWNER_DATA_FENCED') WHERE EXISTS (SELECT 1 FROM kosmora_owner_data_lifecycle WHERE owner_id=NEW.owner_id AND state<>'active');
END;
--> statement-breakpoint
CREATE TRIGGER image_studio_collection_update_fence BEFORE UPDATE ON image_studio_collections BEGIN
  SELECT RAISE(ABORT,'OWNER_DATA_FENCED') WHERE EXISTS (SELECT 1 FROM kosmora_owner_data_lifecycle WHERE owner_id=NEW.owner_id AND state<>'active');
END;
