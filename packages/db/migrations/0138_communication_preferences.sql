CREATE TABLE kosmora_communication_preferences (
  owner_id TEXT PRIMARY KEY NOT NULL,
  version INTEGER NOT NULL CHECK(version>=1),
  adaptive INTEGER NOT NULL CHECK(adaptive IN (0,1)),
  address TEXT NOT NULL CHECK(address IN ('auto','informal','formal')),
  tone TEXT NOT NULL CHECK(tone IN ('auto','neutral','friendly','professional','direct','analytic','creative','ironic')),
  emoji TEXT NOT NULL CHECK(emoji IN ('auto','none','moderate')),
  structure TEXT NOT NULL CHECK(structure IN ('auto','prose','structured'))
);
--> statement-breakpoint
CREATE TRIGGER kosmora_communication_preferences_insert_fence
BEFORE INSERT ON kosmora_communication_preferences
WHEN EXISTS (SELECT 1 FROM kosmora_owner_data_lifecycle l WHERE l.owner_id=NEW.owner_id AND l.state<>'active')
BEGIN SELECT RAISE(ABORT,'OWNER_DATA_FENCED'); END;
--> statement-breakpoint
CREATE TRIGGER kosmora_communication_preferences_update_fence
BEFORE UPDATE ON kosmora_communication_preferences
WHEN EXISTS (SELECT 1 FROM kosmora_owner_data_lifecycle l WHERE l.owner_id=NEW.owner_id AND l.state<>'active')
BEGIN SELECT RAISE(ABORT,'OWNER_DATA_FENCED'); END;
