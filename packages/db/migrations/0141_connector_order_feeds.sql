-- Separate, explicitly provisioned inbox. It grants no outbound access.
CREATE TABLE kosmora_order_feeds (
  feed_id TEXT PRIMARY KEY NOT NULL,
  owner_id TEXT NOT NULL,
  project_id TEXT NOT NULL,
  connector_id TEXT NOT NULL,
  revision INTEGER NOT NULL,
  secret_ciphertext TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL,
  UNIQUE(owner_id, project_id, connector_id),
  FOREIGN KEY(owner_id, project_id, connector_id, revision)
    REFERENCES kosmora_custom_connector_revisions(owner_id, project_id, connector_id, revision)
    ON DELETE CASCADE
);
--> statement-breakpoint
CREATE TABLE kosmora_order_files (
  file_id TEXT PRIMARY KEY NOT NULL,
  feed_id TEXT NOT NULL REFERENCES kosmora_order_feeds(feed_id) ON DELETE CASCADE,
  delivery_id TEXT NOT NULL,
  sha256 TEXT NOT NULL,
  size_bytes INTEGER NOT NULL CHECK(size_bytes BETWEEN 1 AND 262144),
  state TEXT NOT NULL CHECK(state IN ('receiving','ready','cancelled')),
  received INTEGER NOT NULL CHECK(received BETWEEN 0 AND size_bytes),
  payload BLOB NOT NULL CHECK(length(payload)=received),
  order_id TEXT,
  line_count INTEGER,
  total_kopecks INTEGER,
  updated_at INTEGER NOT NULL,
  UNIQUE(feed_id,delivery_id),
  UNIQUE(feed_id,sha256),
  UNIQUE(feed_id,order_id),
  CHECK((state='ready' AND received=size_bytes AND order_id IS NOT NULL AND line_count>0 AND total_kopecks>=0)
    OR (state='receiving' AND received<size_bytes)
    OR (state='cancelled' AND received=0))
);
--> statement-breakpoint
CREATE TRIGGER kosmora_order_feeds_invalidate AFTER UPDATE OF revision,state ON kosmora_custom_connector_heads
WHEN NEW.revision<>OLD.revision OR NEW.state<>'draft'
BEGIN
  DELETE FROM kosmora_order_feeds WHERE owner_id=OLD.owner_id AND project_id=OLD.project_id AND connector_id=OLD.connector_id;
END;
--> statement-breakpoint
CREATE TRIGGER kosmora_order_feeds_remove AFTER DELETE ON kosmora_custom_connector_heads
BEGIN
  DELETE FROM kosmora_order_feeds WHERE owner_id=OLD.owner_id AND project_id=OLD.project_id AND connector_id=OLD.connector_id;
END;
