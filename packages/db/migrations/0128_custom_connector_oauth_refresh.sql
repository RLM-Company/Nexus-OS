-- OAuth refresh is opt-in. Existing grants stay bounded by their old expiry.
ALTER TABLE kosmora_custom_connector_grants ADD COLUMN oauth_profile_sha256 TEXT;
--> statement-breakpoint
ALTER TABLE kosmora_custom_connector_grants ADD COLUMN oauth_access_expires_at INTEGER;
--> statement-breakpoint
ALTER TABLE kosmora_custom_connector_grants ADD COLUMN oauth_refresh_ciphertext TEXT;
--> statement-breakpoint
ALTER TABLE kosmora_custom_connector_grants ADD COLUMN oauth_refresh_state TEXT NOT NULL DEFAULT 'disabled' CHECK(oauth_refresh_state IN ('disabled','ready','refreshing','reauth_required'));
--> statement-breakpoint
ALTER TABLE kosmora_custom_connector_grants ADD COLUMN oauth_refresh_remaining INTEGER NOT NULL DEFAULT 0 CHECK(oauth_refresh_remaining BETWEEN 0 AND 24);
