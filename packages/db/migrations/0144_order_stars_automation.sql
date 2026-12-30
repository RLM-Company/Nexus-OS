-- Existing channels are never opted in. A multipart upload belongs to
-- the decision in force when its first authenticated bytes arrived.
ALTER TABLE kosmora_order_feeds ADD COLUMN stars_enabled INTEGER NOT NULL DEFAULT 0 CHECK(stars_enabled IN (0,1));
--> statement-breakpoint
ALTER TABLE kosmora_order_feeds ADD COLUMN stars_version INTEGER NOT NULL DEFAULT 0 CHECK(stars_version>=0);
--> statement-breakpoint
ALTER TABLE kosmora_order_files ADD COLUMN stars_start_version INTEGER;
--> statement-breakpoint
ALTER TABLE kosmora_order_files ADD COLUMN stars_mission_id TEXT;
--> statement-breakpoint
ALTER TABLE kosmora_order_files ADD COLUMN stars_fallback TEXT CHECK(stars_fallback IN ('too_long','unavailable'));
