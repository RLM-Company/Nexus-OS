CREATE TABLE kosmora_pay_offers (
  order_id TEXT PRIMARY KEY NOT NULL REFERENCES pay_orders(id),
  owner_id TEXT NOT NULL,
  snapshot_json TEXT NOT NULL,
  created_at TEXT NOT NULL
);
--> statement-breakpoint
CREATE TABLE kosmora_pay_fulfillments (
  order_id TEXT PRIMARY KEY NOT NULL REFERENCES pay_orders(id),
  owner_id TEXT NOT NULL,
  kind TEXT NOT NULL CHECK(kind IN ('tokens','term')),
  source_ref TEXT NOT NULL UNIQUE,
  created_at TEXT NOT NULL
);
--> statement-breakpoint
CREATE TABLE kosmora_finance_proposals (
  id TEXT PRIMARY KEY NOT NULL,
  kind TEXT NOT NULL CHECK(kind IN ('refund_review','payout_review')),
  order_id TEXT REFERENCES pay_orders(id),
  amount_minor INTEGER NOT NULL CHECK(amount_minor > 0),
  currency TEXT NOT NULL CHECK(currency = 'RUB'),
  reason TEXT NOT NULL,
  created_by TEXT NOT NULL,
  created_at TEXT NOT NULL,
  expires_at TEXT NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX kosmora_finance_refund_proposal_idx ON kosmora_finance_proposals(order_id) WHERE order_id IS NOT NULL;
--> statement-breakpoint
CREATE TABLE kosmora_finance_approvals (
  proposal_id TEXT NOT NULL REFERENCES kosmora_finance_proposals(id),
  actor_id TEXT NOT NULL,
  created_at TEXT NOT NULL,
  PRIMARY KEY(proposal_id,actor_id)
);
--> statement-breakpoint
CREATE TRIGGER kosmora_pay_offers_no_update BEFORE UPDATE ON kosmora_pay_offers BEGIN SELECT RAISE(ABORT,'immutable offer'); END;
--> statement-breakpoint
CREATE TRIGGER kosmora_pay_offers_no_delete BEFORE DELETE ON kosmora_pay_offers BEGIN SELECT RAISE(ABORT,'immutable offer'); END;
--> statement-breakpoint
CREATE TRIGGER kosmora_pay_fulfillments_no_update BEFORE UPDATE ON kosmora_pay_fulfillments BEGIN SELECT RAISE(ABORT,'immutable fulfillment'); END;
--> statement-breakpoint
CREATE TRIGGER kosmora_pay_fulfillments_no_delete BEFORE DELETE ON kosmora_pay_fulfillments BEGIN SELECT RAISE(ABORT,'immutable fulfillment'); END;
--> statement-breakpoint
CREATE TRIGGER kosmora_finance_proposals_no_update BEFORE UPDATE ON kosmora_finance_proposals BEGIN SELECT RAISE(ABORT,'immutable proposal'); END;
--> statement-breakpoint
CREATE TRIGGER kosmora_finance_proposals_no_delete BEFORE DELETE ON kosmora_finance_proposals BEGIN SELECT RAISE(ABORT,'immutable proposal'); END;
--> statement-breakpoint
CREATE TRIGGER kosmora_finance_approvals_no_update BEFORE UPDATE ON kosmora_finance_approvals BEGIN SELECT RAISE(ABORT,'immutable approval'); END;
--> statement-breakpoint
CREATE TRIGGER kosmora_finance_approvals_no_delete BEFORE DELETE ON kosmora_finance_approvals BEGIN SELECT RAISE(ABORT,'immutable approval'); END;
