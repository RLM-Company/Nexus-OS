CREATE TABLE kosmora_support_channel_consent (
  owner_id TEXT NOT NULL,
  channel TEXT NOT NULL CHECK(channel IN ('email','telegram')),
  principal_sha256 TEXT NOT NULL,
  consented_at TEXT NOT NULL,
  PRIMARY KEY(owner_id,channel)
);
