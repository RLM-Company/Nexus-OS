CREATE TABLE presentation_manifests (
  presentation_id TEXT NOT NULL,
  owner_id TEXT NOT NULL,
  version INTEGER NOT NULL CHECK (version > 0),
  deck_version INTEGER NOT NULL CHECK (deck_version > 0),
  manifest_json TEXT NOT NULL CHECK (length(manifest_json) <= 200000),
  created_at TEXT NOT NULL,
  PRIMARY KEY (presentation_id,version),
  FOREIGN KEY (presentation_id,owner_id) REFERENCES presentations(id,owner_id) ON DELETE CASCADE
);
--> statement-breakpoint
CREATE INDEX presentation_manifests_owner ON presentation_manifests(owner_id,presentation_id,version DESC);
--> statement-breakpoint
CREATE TRIGGER presentation_manifests_fence_insert BEFORE INSERT ON presentation_manifests BEGIN
  SELECT RAISE(ABORT, 'OWNER_DATA_FENCED') WHERE EXISTS
    (SELECT 1 FROM kosmora_owner_data_lifecycle WHERE owner_id=NEW.owner_id AND state<>'active');
END;
--> statement-breakpoint
CREATE TRIGGER presentation_manifests_immutable BEFORE UPDATE ON presentation_manifests BEGIN
  SELECT RAISE(ABORT, 'PRESENTATION_MANIFEST_IMMUTABLE');
END;
