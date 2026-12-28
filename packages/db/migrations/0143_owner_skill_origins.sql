-- No text or permissions. A link only survives while both sources are available.
CREATE TABLE owner_skill_origins (
  skill_id TEXT PRIMARY KEY NOT NULL REFERENCES owner_skills(id) ON DELETE CASCADE,
  first_run_id TEXT NOT NULL REFERENCES general_chat_runs(id) ON DELETE CASCADE,
  second_run_id TEXT NOT NULL REFERENCES general_chat_runs(id) ON DELETE CASCADE,
  CHECK(first_run_id <> second_run_id)
);
--> statement-breakpoint
CREATE INDEX owner_skill_origins_first ON owner_skill_origins(first_run_id);
--> statement-breakpoint
CREATE INDEX owner_skill_origins_second ON owner_skill_origins(second_run_id);
--> statement-breakpoint
CREATE TRIGGER owner_skill_origin_insert BEFORE INSERT ON owner_skill_origins BEGIN
  SELECT RAISE(ABORT,'INVALID_SKILL_ORIGIN') WHERE NOT EXISTS (
    SELECT 1 FROM owner_skills s JOIN general_chats c ON c.owner_id=s.owner_id
    JOIN general_chat_runs a ON a.chat_id=c.id AND a.id=NEW.first_run_id
    JOIN general_chat_runs b ON b.chat_id=c.id AND b.id=NEW.second_run_id
    WHERE s.id=NEW.skill_id AND s.current_version=1 AND c.project_id IS NULL AND c.confidential=0
      AND a.status='succeeded' AND b.status='succeeded' AND a.rowid<b.rowid
      AND NOT EXISTS (SELECT 1 FROM kosmora_owner_data_lifecycle f WHERE f.owner_id=s.owner_id AND f.state<>'active')
  );
END;
--> statement-breakpoint
CREATE TRIGGER owner_skill_origin_immutable BEFORE UPDATE ON owner_skill_origins BEGIN
  SELECT RAISE(ABORT,'IMMUTABLE_SKILL_ORIGIN');
END;
--> statement-breakpoint
CREATE TRIGGER owner_skill_origin_forget AFTER UPDATE OF confidential,project_id,owner_id ON general_chats
WHEN NEW.confidential<>0 OR NEW.project_id IS NOT NULL OR NEW.owner_id<>OLD.owner_id BEGIN
  DELETE FROM owner_skill_origins WHERE first_run_id IN (SELECT id FROM general_chat_runs WHERE chat_id=NEW.id);
END;
