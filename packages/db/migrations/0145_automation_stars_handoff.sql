-- Odd generations grant consent. A new decision invalidates every older run.
ALTER TABLE automation_triggers ADD COLUMN stars_generation INTEGER NOT NULL DEFAULT 0;
--> statement-breakpoint
ALTER TABLE automation_runs ADD COLUMN stars_generation INTEGER NOT NULL DEFAULT 0;
--> statement-breakpoint
ALTER TABLE automation_runs ADD COLUMN stars_mission_id TEXT;
--> statement-breakpoint
ALTER TABLE automation_runs ADD COLUMN stars_unavailable INTEGER NOT NULL DEFAULT 0;
