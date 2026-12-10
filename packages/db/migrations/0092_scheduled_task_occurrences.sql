CREATE TABLE scheduled_task_occurrences (
  id TEXT PRIMARY KEY NOT NULL,
  schedule_id TEXT NOT NULL REFERENCES scheduled_dispatches(id) ON DELETE CASCADE,
  owner_id TEXT NOT NULL,
  due_at TEXT NOT NULL,
  state TEXT NOT NULL CHECK(state IN ('pending','dispatched','reminded','failed')),
  run_id TEXT REFERENCES general_chat_runs(id) ON DELETE SET NULL,
  error_code TEXT,
  mail_state TEXT CHECK(mail_state IN ('submitting','submitted','uncertain','unavailable')),
  mail_updated_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE(schedule_id,due_at)
);
--> statement-breakpoint
CREATE INDEX scheduled_task_occurrences_owner_idx ON scheduled_task_occurrences(owner_id,updated_at);
--> statement-breakpoint
CREATE TRIGGER scheduled_task_occurrences_owner_insert
BEFORE INSERT ON scheduled_task_occurrences
WHEN NOT EXISTS (SELECT 1 FROM scheduled_dispatches d WHERE d.id=NEW.schedule_id AND d.owner_id=NEW.owner_id)
  OR EXISTS (SELECT 1 FROM kosmora_owner_data_lifecycle l WHERE l.owner_id=NEW.owner_id AND l.state<>'active')
BEGIN SELECT RAISE(ABORT,'OWNER_DATA_FENCED'); END;
--> statement-breakpoint
CREATE TRIGGER scheduled_task_occurrences_owner_update
BEFORE UPDATE ON scheduled_task_occurrences
WHEN NEW.owner_id<>OLD.owner_id OR NEW.schedule_id<>OLD.schedule_id
  OR EXISTS (SELECT 1 FROM kosmora_owner_data_lifecycle l WHERE l.owner_id=NEW.owner_id AND l.state<>'active')
BEGIN SELECT RAISE(ABORT,'OWNER_DATA_FENCED'); END;
