-- No existing grant may read an account outside its original project.
ALTER TABLE kosmora_custom_connector_grants ADD COLUMN account_check INTEGER NOT NULL DEFAULT 0 CHECK(account_check IN (0,1));
