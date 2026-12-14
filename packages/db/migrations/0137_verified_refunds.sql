CREATE TABLE kosmora_verified_refunds (
  provider_refund_id TEXT PRIMARY KEY NOT NULL,
  order_id TEXT NOT NULL REFERENCES pay_orders(id) ON DELETE RESTRICT,
  owner_id TEXT NOT NULL,
  amount_minor INTEGER NOT NULL CHECK(amount_minor BETWEEN 1 AND 100000000),
  created_at TEXT NOT NULL
);
--> statement-breakpoint
CREATE INDEX kosmora_verified_refunds_order_idx ON kosmora_verified_refunds(order_id);
--> statement-breakpoint
CREATE INDEX kosmora_verified_refunds_owner_idx ON kosmora_verified_refunds(owner_id);
--> statement-breakpoint
CREATE TRIGGER kosmora_verified_refunds_no_update BEFORE UPDATE ON kosmora_verified_refunds
BEGIN SELECT RAISE(ABORT,'immutable refund evidence'); END;
--> statement-breakpoint
CREATE TRIGGER kosmora_verified_refunds_no_delete BEFORE DELETE ON kosmora_verified_refunds
BEGIN SELECT RAISE(ABORT,'immutable refund evidence'); END;
