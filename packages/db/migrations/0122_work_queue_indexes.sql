-- Additive indexes only: preserve the durable JSON state and FIFO rowid order.
CREATE INDEX manager_work_queued_idx ON manager_work(json_extract(state_json, '$.status'))
WHERE json_extract(state_json, '$.status') = 'queued';
--> statement-breakpoint
CREATE INDEX manager_work_running_project_idx ON manager_work(project_id)
WHERE json_extract(state_json, '$.status') = 'running';
--> statement-breakpoint
CREATE INDEX manager_work_live_status_idx ON manager_work(json_extract(state_json, '$.status'))
WHERE json_extract(state_json, '$.status') IN ('queued','running','awaiting_approval');
