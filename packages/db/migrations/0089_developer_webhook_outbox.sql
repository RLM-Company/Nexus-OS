-- Existing unbound subscriptions and deliveries remain available to the inbound receiver.
ALTER TABLE developer_api_webhooks ADD COLUMN key_id TEXT;
--> statement-breakpoint
ALTER TABLE developer_api_deliveries ADD COLUMN task_id TEXT;
--> statement-breakpoint
ALTER TABLE developer_api_deliveries ADD COLUMN payload_json TEXT;
--> statement-breakpoint
ALTER TABLE developer_api_deliveries ADD COLUMN next_attempt_at TEXT;
--> statement-breakpoint
ALTER TABLE developer_api_deliveries ADD COLUMN lease_id TEXT;
--> statement-breakpoint
ALTER TABLE developer_api_deliveries ADD COLUMN lease_until TEXT;
--> statement-breakpoint
ALTER TABLE developer_api_deliveries ADD COLUMN last_http_status INTEGER;
--> statement-breakpoint
ALTER TABLE developer_api_deliveries ADD COLUMN last_error TEXT;
--> statement-breakpoint
CREATE INDEX developer_api_webhooks_key_idx ON developer_api_webhooks(key_id, revoked_at);
--> statement-breakpoint
CREATE INDEX developer_api_deliveries_outbox_idx ON developer_api_deliveries(next_attempt_at, delivery_id)
  WHERE task_id IS NOT NULL AND status = 'pending';
--> statement-breakpoint
CREATE INDEX developer_api_deliveries_subscription_idx ON developer_api_deliveries(webhook_id, created_at)
  WHERE task_id IS NOT NULL;
--> statement-breakpoint
ALTER TABLE developer_api_usage RENAME TO developer_api_usage_legacy;
--> statement-breakpoint
CREATE TABLE developer_api_usage (
  usage_id TEXT PRIMARY KEY,
  owner_id TEXT NOT NULL,
  key_id TEXT NOT NULL,
  request_id TEXT NOT NULL,
  run_id TEXT,
  model TEXT NOT NULL,
  input_tokens INTEGER NOT NULL,
  output_tokens INTEGER NOT NULL,
  first_token_ms INTEGER,
  total_ms INTEGER,
  created_at TEXT NOT NULL,
  UNIQUE(owner_id, key_id, request_id)
);
--> statement-breakpoint
INSERT INTO developer_api_usage SELECT * FROM developer_api_usage_legacy;
--> statement-breakpoint
DROP TABLE developer_api_usage_legacy;
