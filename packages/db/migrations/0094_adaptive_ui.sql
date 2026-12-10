CREATE TABLE adaptive_ui_profiles (
  owner_id TEXT PRIMARY KEY NOT NULL,
  version INTEGER NOT NULL,
  settings_json TEXT NOT NULL,
  previous_json TEXT,
  updated_at TEXT NOT NULL
);
--> statement-breakpoint
CREATE TRIGGER adaptive_ui_owner_insert BEFORE INSERT ON adaptive_ui_profiles
WHEN EXISTS(SELECT 1 FROM kosmora_owner_data_lifecycle WHERE owner_id=NEW.owner_id AND state<>'active')
BEGIN SELECT RAISE(ABORT,'OWNER_DATA_FENCED'); END;
--> statement-breakpoint
CREATE TRIGGER adaptive_ui_owner_update BEFORE UPDATE ON adaptive_ui_profiles
WHEN NEW.owner_id<>OLD.owner_id OR EXISTS(SELECT 1 FROM kosmora_owner_data_lifecycle WHERE owner_id=NEW.owner_id AND state<>'active')
BEGIN SELECT RAISE(ABORT,'OWNER_DATA_FENCED'); END;
