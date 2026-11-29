CREATE TABLE kosmora_service_accounts (
 owner_id TEXT NOT NULL,
 project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
 service TEXT NOT NULL,
 revision INTEGER NOT NULL DEFAULT 0,
 connection_id TEXT,
 grant_ciphertext TEXT,
 grant_version INTEGER NOT NULL DEFAULT 0,
 chat_enabled INTEGER NOT NULL DEFAULT 0 CHECK(chat_enabled IN (0,1)),
 status TEXT NOT NULL DEFAULT 'disconnected' CHECK(status IN ('disconnected','connected','refreshing','reauth_required')),
 updated_at TEXT NOT NULL,
 PRIMARY KEY(owner_id,project_id,service)
);
--> statement-breakpoint
CREATE INDEX kosmora_service_accounts_owner_idx ON kosmora_service_accounts(owner_id);
