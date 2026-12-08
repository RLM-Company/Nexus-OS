-- Add Apple as a first-class sign-in method. Rebuild auth_accounts with the
-- widened invariant while preserving all rows and dependent tables.
CREATE TABLE auth_accounts_new (
  owner_id TEXT PRIMARY KEY NOT NULL,
  email TEXT NOT NULL UNIQUE,
  password_hash TEXT,
  google_sub TEXT UNIQUE,
  microsoft_sub TEXT UNIQUE,
  telegram_id TEXT UNIQUE,
  apple_sub TEXT UNIQUE,
  verified_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  CHECK (
    password_hash IS NOT NULL OR google_sub IS NOT NULL OR
    microsoft_sub IS NOT NULL OR telegram_id IS NOT NULL OR apple_sub IS NOT NULL
  )
);
--> statement-breakpoint
INSERT INTO auth_accounts_new (
  owner_id, email, password_hash, google_sub, microsoft_sub, telegram_id,
  verified_at, created_at, updated_at
)
SELECT owner_id, email, password_hash, google_sub, microsoft_sub, telegram_id,
  verified_at, created_at, updated_at
FROM auth_accounts;
--> statement-breakpoint
DROP TABLE auth_accounts;
--> statement-breakpoint
ALTER TABLE auth_accounts_new RENAME TO auth_accounts;
