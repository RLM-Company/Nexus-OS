CREATE TABLE kosmora_spend_admissions (
  id TEXT PRIMARY KEY NOT NULL,
  owner_id TEXT NOT NULL,
  run_id TEXT NOT NULL,
  attempt INTEGER NOT NULL CHECK(attempt >= 0),
  stage TEXT NOT NULL CHECK(stage IN ('main','to_en','from_en')),
  provider_id TEXT NOT NULL,
  model_id TEXT NOT NULL,
  meter TEXT NOT NULL,
  units INTEGER NOT NULL CHECK(units > 0),
  currency TEXT NOT NULL CHECK(currency IN ('USD','RUB')),
  ceiling_micros INTEGER NOT NULL CHECK(ceiling_micros >= 0),
  rate_micros INTEGER NOT NULL CHECK(rate_micros >= 0),
  rate_reference TEXT NOT NULL,
  price_verified_at TEXT NOT NULL,
  price_valid_until TEXT NOT NULL,
  created_at TEXT NOT NULL,
  UNIQUE(run_id,attempt,stage)
);
--> statement-breakpoint
CREATE INDEX kosmora_spend_admissions_owner_idx ON kosmora_spend_admissions(owner_id,run_id);
