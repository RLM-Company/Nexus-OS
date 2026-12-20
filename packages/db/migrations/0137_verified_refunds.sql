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
--> statement-breakpoint
CREATE TRIGGER kosmora_verified_refunds_validate BEFORE INSERT ON kosmora_verified_refunds
BEGIN
  SELECT RAISE(ABORT,'refund order mismatch') WHERE NOT EXISTS
    (SELECT 1 FROM pay_orders p WHERE p.id=NEW.order_id AND p.owner_id=NEW.owner_id
     AND p.currency='RUB' AND p.status='succeeded' AND p.provider_payment_id IS NOT NULL
     AND EXISTS (SELECT 1 FROM pay_order_events e WHERE e.order_id=p.id
       AND e.owner_id=p.owner_id AND e.status='succeeded' AND e.source='provider.verified_read')
     AND NEW.amount_minor + COALESCE((SELECT SUM(r.amount_minor) FROM kosmora_verified_refunds r
       WHERE r.order_id=p.id),0)<=p.amount_minor);
  SELECT RAISE(ABORT,'OWNER_DATA_FENCED') WHERE EXISTS
    (SELECT 1 FROM kosmora_owner_data_lifecycle l WHERE l.owner_id=NEW.owner_id AND l.state<>'active');
END;
