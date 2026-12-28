ALTER TABLE `sources` ADD `word_count` integer;--> statement-breakpoint
ALTER TABLE `sources` ADD `duration_seconds` integer;
--> statement-breakpoint
-- Sources' lengths reach this phone only through a full re-pull.
UPDATE sync_state SET position = 0;
