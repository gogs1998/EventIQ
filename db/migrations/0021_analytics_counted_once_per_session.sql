ALTER TABLE `analytics_events` ADD `dedupe_key` text;--> statement-breakpoint
CREATE UNIQUE INDEX `analytics_event_dedupe` ON `analytics_events` (`dedupe_key`);--> statement-breakpoint
CREATE INDEX `analytics_event_session` ON `analytics_events` (`session_id`);