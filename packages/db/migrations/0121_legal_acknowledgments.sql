CREATE TABLE kosmora_legal_acknowledgments (
  owner_id TEXT NOT NULL,
  kind TEXT NOT NULL CHECK(kind IN ('terms','privacy_notice')),
  version TEXT NOT NULL,
  content_sha256 TEXT NOT NULL,
  acknowledged_at TEXT NOT NULL,
  PRIMARY KEY(owner_id,kind,version,content_sha256)
);
--> statement-breakpoint
CREATE TRIGGER kosmora_legal_acknowledgments_no_update BEFORE UPDATE ON kosmora_legal_acknowledgments
BEGIN SELECT RAISE(ABORT,'immutable acknowledgment'); END;
--> statement-breakpoint
CREATE TRIGGER kosmora_legal_acknowledgments_no_delete BEFORE DELETE ON kosmora_legal_acknowledgments
BEGIN SELECT RAISE(ABORT,'immutable acknowledgment'); END;
