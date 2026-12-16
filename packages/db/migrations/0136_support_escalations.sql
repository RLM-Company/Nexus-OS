CREATE TABLE kosmora_support_escalations (
  id TEXT PRIMARY KEY NOT NULL,
  ticket_id TEXT NOT NULL REFERENCES kosmora_support_tickets(id) ON DELETE CASCADE,
  waiting_sequence INTEGER NOT NULL CHECK(waiting_sequence > 0),
  waiting_since TEXT NOT NULL,
  threshold_minutes INTEGER NOT NULL CHECK(threshold_minutes BETWEEN 1 AND 43200),
  created_at TEXT NOT NULL,
  UNIQUE(ticket_id,waiting_sequence)
);
--> statement-breakpoint
CREATE INDEX kosmora_support_escalations_created_idx
  ON kosmora_support_escalations(created_at DESC,id);
--> statement-breakpoint
CREATE TRIGGER kosmora_support_escalations_fence_insert
BEFORE INSERT ON kosmora_support_escalations BEGIN
  SELECT RAISE(ABORT,'OWNER_DATA_FENCED') WHERE EXISTS
    (SELECT 1 FROM kosmora_support_tickets t
     JOIN kosmora_owner_data_lifecycle l ON l.owner_id=t.owner_id
     WHERE t.id=NEW.ticket_id AND l.state<>'active');
END;
