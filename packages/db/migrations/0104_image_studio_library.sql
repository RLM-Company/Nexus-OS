CREATE TABLE image_studio_references (
  id TEXT PRIMARY KEY,
  owner_id TEXT NOT NULL,
  name TEXT NOT NULL,
  mime TEXT NOT NULL CHECK(mime IN ('image/png','image/jpeg')),
  sha256 TEXT NOT NULL CHECK(length(sha256)=64),
  size_bytes INTEGER NOT NULL CHECK(size_bytes BETWEEN 1 AND 1000000),
  bytes BLOB NOT NULL CHECK(length(bytes)=size_bytes),
  created_at TEXT NOT NULL,
  UNIQUE(owner_id,sha256),
  UNIQUE(id,owner_id)
);
--> statement-breakpoint
CREATE TABLE image_studio_profiles (
  id TEXT PRIMARY KEY,
  owner_id TEXT NOT NULL,
  kind TEXT NOT NULL CHECK(kind IN ('character','style','brand')),
  name TEXT NOT NULL,
  description TEXT NOT NULL,
  locks_json TEXT NOT NULL,
  version INTEGER NOT NULL CHECK(version>0),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE(id,owner_id)
);
--> statement-breakpoint
CREATE TABLE image_studio_profile_references (
  profile_id TEXT NOT NULL,
  owner_id TEXT NOT NULL,
  reference_id TEXT NOT NULL,
  position INTEGER NOT NULL CHECK(position BETWEEN 0 AND 1),
  PRIMARY KEY(profile_id,position),
  UNIQUE(profile_id,reference_id),
  FOREIGN KEY(profile_id,owner_id) REFERENCES image_studio_profiles(id,owner_id) ON DELETE CASCADE,
  FOREIGN KEY(reference_id,owner_id) REFERENCES image_studio_references(id,owner_id) ON DELETE RESTRICT
);
--> statement-breakpoint
CREATE INDEX image_studio_references_owner ON image_studio_references(owner_id);
--> statement-breakpoint
CREATE INDEX image_studio_profiles_owner ON image_studio_profiles(owner_id);
--> statement-breakpoint
CREATE TRIGGER image_studio_reference_fence BEFORE INSERT ON image_studio_references BEGIN
  SELECT RAISE(ABORT,'OWNER_DATA_FENCED') WHERE EXISTS (SELECT 1 FROM kosmora_owner_data_lifecycle WHERE owner_id=NEW.owner_id AND state<>'active');
END;
--> statement-breakpoint
CREATE TRIGGER image_studio_reference_immutable BEFORE UPDATE ON image_studio_references BEGIN
  SELECT RAISE(ABORT,'IMAGE_REFERENCE_IMMUTABLE');
END;
--> statement-breakpoint
CREATE TRIGGER image_studio_profile_insert_fence BEFORE INSERT ON image_studio_profiles BEGIN
  SELECT RAISE(ABORT,'OWNER_DATA_FENCED') WHERE EXISTS (SELECT 1 FROM kosmora_owner_data_lifecycle WHERE owner_id=NEW.owner_id AND state<>'active');
END;
--> statement-breakpoint
CREATE TRIGGER image_studio_profile_update_fence BEFORE UPDATE ON image_studio_profiles BEGIN
  SELECT RAISE(ABORT,'OWNER_DATA_FENCED') WHERE EXISTS (SELECT 1 FROM kosmora_owner_data_lifecycle WHERE owner_id=NEW.owner_id AND state<>'active');
END;
