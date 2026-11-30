CREATE TABLE developer_task_work_bindings (
  task_id TEXT PRIMARY KEY REFERENCES developer_api_tasks(task_id) ON DELETE CASCADE,
  owner_id TEXT NOT NULL,
  key_id TEXT NOT NULL,
  project_id TEXT NOT NULL,
  work_id TEXT UNIQUE,
  last_error TEXT
);
--> statement-breakpoint
CREATE INDEX developer_task_work_owner_idx ON developer_task_work_bindings(owner_id, key_id);
