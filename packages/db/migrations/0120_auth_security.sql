CREATE TABLE auth_rate_buckets (
  key TEXT PRIMARY KEY NOT NULL,
  count INTEGER NOT NULL CHECK(count > 0),
  expires_ms INTEGER NOT NULL
);
--> statement-breakpoint
CREATE INDEX auth_rate_expiry_idx ON auth_rate_buckets(expires_ms);
