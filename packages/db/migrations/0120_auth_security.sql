CREATE TABLE auth_rate_buckets (
  key TEXT PRIMARY KEY NOT NULL,
  count INTEGER NOT NULL CHECK(count > 0),
  expires_ms INTEGER NOT NULL
);
--> statement-breakpoint
CREATE INDEX auth_rate_expiry_idx ON auth_rate_buckets(expires_ms);
--> statement-breakpoint
CREATE TABLE auth_mfa_factors (
  owner_id TEXT PRIMARY KEY NOT NULL,
  encrypted_secret TEXT NOT NULL,
  last_step INTEGER NOT NULL,
  created_at TEXT NOT NULL
);
--> statement-breakpoint
CREATE TABLE auth_mfa_enrollments (
  owner_id TEXT PRIMARY KEY NOT NULL,
  session_id TEXT NOT NULL,
  encrypted_secret TEXT NOT NULL,
  expires_ms INTEGER NOT NULL
);
--> statement-breakpoint
CREATE TABLE auth_mfa_logins (
  token_hash TEXT PRIMARY KEY NOT NULL,
  owner_id TEXT NOT NULL UNIQUE,
  expires_ms INTEGER NOT NULL
);
--> statement-breakpoint
CREATE TABLE auth_mfa_recovery (
  owner_id TEXT NOT NULL,
  code_hash TEXT NOT NULL,
  PRIMARY KEY(owner_id,code_hash)
);
--> statement-breakpoint
CREATE TRIGGER auth_mfa_invalidate_on_credentials AFTER UPDATE OF password_hash,email,google_sub,microsoft_sub,telegram_id ON auth_accounts
BEGIN
  DELETE FROM auth_mfa_logins WHERE owner_id=NEW.owner_id;
  DELETE FROM auth_mfa_enrollments WHERE owner_id=NEW.owner_id;
END;
