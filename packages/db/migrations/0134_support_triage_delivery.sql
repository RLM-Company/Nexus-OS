ALTER TABLE kosmora_support_tickets
  ADD COLUMN priority TEXT NOT NULL DEFAULT 'normal'
  CHECK(priority IN ('low','normal','high','urgent'));
--> statement-breakpoint
ALTER TABLE kosmora_support_tickets ADD COLUMN assigned_to TEXT;
--> statement-breakpoint
CREATE INDEX kosmora_support_triage_idx
  ON kosmora_support_tickets(status,priority,assigned_to,updated_at DESC);
--> statement-breakpoint
CREATE TABLE kosmora_support_ticket_events (
  id TEXT PRIMARY KEY NOT NULL,
  ticket_id TEXT NOT NULL REFERENCES kosmora_support_tickets(id) ON DELETE CASCADE,
  actor_id TEXT NOT NULL,
  event_type TEXT NOT NULL CHECK(event_type IN
    ('created','reply_added','priority_changed','assignment_changed','status_changed')),
  from_value TEXT,
  to_value TEXT,
  version INTEGER NOT NULL CHECK(version > 0),
  created_at TEXT NOT NULL
);
--> statement-breakpoint
CREATE INDEX kosmora_support_ticket_events_idx
  ON kosmora_support_ticket_events(ticket_id,version DESC,created_at DESC);
--> statement-breakpoint
CREATE TABLE kosmora_support_delivery_outbox (
  id TEXT PRIMARY KEY NOT NULL,
  ticket_id TEXT NOT NULL REFERENCES kosmora_support_tickets(id) ON DELETE CASCADE,
  message_id TEXT NOT NULL REFERENCES kosmora_support_messages(id) ON DELETE CASCADE,
  owner_id TEXT NOT NULL,
  channel TEXT NOT NULL CHECK(channel IN ('email','telegram')),
  state TEXT NOT NULL CHECK(state IN ('pending','sending','retry','sent','uncertain','failed','cancelled')),
  attempts INTEGER NOT NULL DEFAULT 0 CHECK(attempts >= 0),
  version INTEGER NOT NULL DEFAULT 1 CHECK(version > 0),
  next_attempt_at TEXT NOT NULL,
  claimed_until TEXT,
  claim_token TEXT,
  cancel_requested INTEGER NOT NULL DEFAULT 0 CHECK(cancel_requested IN (0,1)),
  last_error_code TEXT,
  provider_message_id TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE(message_id,channel)
);
--> statement-breakpoint
CREATE INDEX kosmora_support_delivery_due_idx
  ON kosmora_support_delivery_outbox(state,next_attempt_at,created_at);
--> statement-breakpoint
CREATE INDEX kosmora_support_delivery_owner_idx
  ON kosmora_support_delivery_outbox(owner_id,state,updated_at DESC);
--> statement-breakpoint
CREATE TRIGGER kosmora_support_delivery_fence_insert
BEFORE INSERT ON kosmora_support_delivery_outbox BEGIN
  SELECT RAISE(ABORT,'OWNER_DATA_FENCED') WHERE EXISTS
    (SELECT 1 FROM kosmora_owner_data_lifecycle WHERE owner_id=NEW.owner_id AND state<>'active');
END;
--> statement-breakpoint
CREATE TRIGGER kosmora_support_delivery_fence_update
BEFORE UPDATE ON kosmora_support_delivery_outbox BEGIN
  SELECT RAISE(ABORT,'OWNER_DATA_FENCED')
  WHERE EXISTS (SELECT 1 FROM kosmora_owner_data_lifecycle
    WHERE owner_id=NEW.owner_id AND state<>'active')
  AND NOT (
    (OLD.state IN ('pending','retry') AND NEW.state='cancelled')
    OR (OLD.state='sending' AND NEW.state IN ('cancelled','uncertain','sent'))
    OR (OLD.state='sending' AND NEW.state='sending' AND NEW.cancel_requested=1)
  );
END;
