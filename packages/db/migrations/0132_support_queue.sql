CREATE TABLE kosmora_support_tickets (
  id TEXT PRIMARY KEY NOT NULL,
  owner_id TEXT NOT NULL,
  channel TEXT NOT NULL CHECK(channel IN ('site','email','telegram')),
  client_request_id TEXT NOT NULL,
  subject TEXT NOT NULL,
  category TEXT NOT NULL CHECK(category IN ('technical','billing','account','privacy','other')),
  status TEXT NOT NULL CHECK(status IN ('open','closed')),
  version INTEGER NOT NULL CHECK(version > 0),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE(owner_id,channel,client_request_id)
);
--> statement-breakpoint
CREATE TABLE kosmora_support_messages (
  id TEXT PRIMARY KEY NOT NULL,
  ticket_id TEXT NOT NULL REFERENCES kosmora_support_tickets(id) ON DELETE CASCADE,
  author_id TEXT NOT NULL,
  author_kind TEXT NOT NULL CHECK(author_kind IN ('owner','support')),
  message TEXT NOT NULL,
  created_at TEXT NOT NULL,
  sequence INTEGER NOT NULL,
  UNIQUE(ticket_id,sequence)
);
--> statement-breakpoint
CREATE INDEX kosmora_support_owner_idx ON kosmora_support_tickets(owner_id,created_at);
--> statement-breakpoint
CREATE INDEX kosmora_support_queue_idx ON kosmora_support_tickets(status,updated_at,id);
