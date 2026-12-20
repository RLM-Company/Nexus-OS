CREATE TABLE kosmora_cloud_compute_admissions (
  lease_id TEXT PRIMARY KEY NOT NULL,
  owner_id TEXT NOT NULL,
  cpu_millis INTEGER NOT NULL CHECK(cpu_millis > 0),
  memory_mib INTEGER NOT NULL CHECK(memory_mib > 0),
  gpus INTEGER NOT NULL CHECK(gpus >= 0),
  duration_seconds INTEGER NOT NULL CHECK(duration_seconds > 0),
  cpu_millis_seconds INTEGER NOT NULL CHECK(cpu_millis_seconds > 0),
  gpu_seconds INTEGER NOT NULL CHECK(gpu_seconds >= 0),
  month_utc TEXT NOT NULL,
  created_at TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  state TEXT NOT NULL CHECK(state IN ('reserved','uncertain','stopped')),
  stop_evidence_sha256 TEXT,
  stopped_at TEXT,
  CHECK((state='stopped' AND stop_evidence_sha256 IS NOT NULL AND stopped_at IS NOT NULL)
    OR (state<>'stopped' AND stop_evidence_sha256 IS NULL AND stopped_at IS NULL))
);
--> statement-breakpoint
CREATE INDEX kosmora_cloud_compute_owner_month_idx ON kosmora_cloud_compute_admissions(owner_id,month_utc);
--> statement-breakpoint
CREATE INDEX kosmora_cloud_compute_state_idx ON kosmora_cloud_compute_admissions(state,owner_id);
