ALTER TABLE kosmora_support_channel_consent ADD COLUMN generation TEXT;
--> statement-breakpoint
UPDATE kosmora_support_channel_consent SET generation=lower(hex(randomblob(16)));
--> statement-breakpoint
ALTER TABLE kosmora_support_tickets ADD COLUMN channel_consent_generation TEXT;
