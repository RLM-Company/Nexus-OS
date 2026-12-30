CREATE TABLE kosmora_work_mail_meetings (
  id TEXT PRIMARY KEY NOT NULL,
  owner_id TEXT NOT NULL,
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  source_key TEXT NOT NULL,
  version TEXT NOT NULL,
  sealed TEXT NOT NULL,
  status TEXT NOT NULL CHECK(status IN ('preview','cancelled','checking','verified','uncertain','declined','conflict')),
  created_at INTEGER NOT NULL,
  task_id TEXT,
  device_hash TEXT,
  opened_at INTEGER
);
--> statement-breakpoint
CREATE UNIQUE INDEX work_mail_active ON kosmora_work_mail_meetings(owner_id,project_id,source_key)
  WHERE status NOT IN ('cancelled','declined');
--> statement-breakpoint
CREATE INDEX work_mail_recent ON kosmora_work_mail_meetings(owner_id,project_id,created_at);
