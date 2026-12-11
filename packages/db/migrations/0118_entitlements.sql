CREATE TABLE kosmora_entitlement_terms (
  source_ref TEXT PRIMARY KEY NOT NULL,
  owner_id TEXT NOT NULL,
  plan_code TEXT NOT NULL,
  plan_version INTEGER NOT NULL CHECK(plan_version > 0),
  snapshot_json TEXT NOT NULL,
  starts_at TEXT NOT NULL,
  ends_at TEXT NOT NULL CHECK(ends_at > starts_at),
  created_at TEXT NOT NULL
);
--> statement-breakpoint
CREATE INDEX kosmora_entitlement_terms_owner_idx ON kosmora_entitlement_terms(owner_id,starts_at,ends_at);
--> statement-breakpoint
CREATE TABLE kosmora_token_credit_grants (
  source_ref TEXT PRIMARY KEY NOT NULL,
  owner_id TEXT NOT NULL,
  units INTEGER NOT NULL CHECK(units > 0),
  created_at TEXT NOT NULL
);
--> statement-breakpoint
CREATE INDEX kosmora_token_credit_grants_owner_idx ON kosmora_token_credit_grants(owner_id);
--> statement-breakpoint
CREATE TABLE kosmora_entitlement_admissions (
  id TEXT PRIMARY KEY NOT NULL,
  owner_id TEXT NOT NULL,
  run_id TEXT NOT NULL,
  attempt INTEGER NOT NULL CHECK(attempt >= 0),
  stage TEXT NOT NULL CHECK(stage IN ('main','to_en','from_en')),
  meter TEXT NOT NULL,
  units INTEGER NOT NULL CHECK(units > 0),
  included_units INTEGER NOT NULL CHECK(included_units >= 0),
  credit_units INTEGER NOT NULL CHECK(credit_units >= 0),
  plan_code TEXT NOT NULL,
  plan_version INTEGER NOT NULL,
  day_utc TEXT NOT NULL,
  month_utc TEXT NOT NULL,
  created_at TEXT NOT NULL,
  CHECK(included_units + credit_units = units),
  UNIQUE(run_id,attempt,stage)
);
--> statement-breakpoint
CREATE INDEX kosmora_entitlement_admissions_day_idx ON kosmora_entitlement_admissions(owner_id,meter,day_utc);
--> statement-breakpoint
CREATE INDEX kosmora_entitlement_admissions_month_idx ON kosmora_entitlement_admissions(owner_id,meter,month_utc);
