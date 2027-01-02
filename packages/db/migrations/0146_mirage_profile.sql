CREATE TABLE kosmora_execution_preferences_new (
  owner_id TEXT PRIMARY KEY,
  version INTEGER NOT NULL CHECK(version>=1),
  model_profile TEXT NOT NULL CHECK(model_profile IN ('mercurius','mars','jupiter','saturnus','mirage')),
  autonomy INTEGER NOT NULL CHECK(autonomy BETWEEN 0 AND 6),
  turbo INTEGER NOT NULL CHECK(turbo IN (0,1)),
  updated_at TEXT NOT NULL
);
--> statement-breakpoint
INSERT INTO kosmora_execution_preferences_new(owner_id,version,model_profile,autonomy,turbo,updated_at)
SELECT owner_id,version,model_profile,autonomy,turbo,updated_at FROM kosmora_execution_preferences;
--> statement-breakpoint
DROP TABLE kosmora_execution_preferences;
--> statement-breakpoint
ALTER TABLE kosmora_execution_preferences_new RENAME TO kosmora_execution_preferences;
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS execution_preferences_insert BEFORE INSERT ON kosmora_execution_preferences BEGIN
  SELECT RAISE(ABORT,'OWNER_DATA_FENCED') WHERE EXISTS (
    SELECT 1 FROM kosmora_owner_data_lifecycle WHERE owner_id=NEW.owner_id AND state<>'active'
  );
END;
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS execution_preferences_update BEFORE UPDATE ON kosmora_execution_preferences BEGIN
  SELECT RAISE(ABORT,'OWNER_DATA_FENCED') WHERE NEW.owner_id<>OLD.owner_id OR EXISTS (
    SELECT 1 FROM kosmora_owner_data_lifecycle WHERE owner_id=NEW.owner_id AND state<>'active'
  );
END;
--> statement-breakpoint
ALTER TABLE kosmora_entitlement_admissions ADD COLUMN profile TEXT CHECK(profile IS NULL OR profile='mirage');
--> statement-breakpoint
CREATE INDEX mirage_admissions_owner_idx ON kosmora_entitlement_admissions(owner_id,month_utc) WHERE profile='mirage';
