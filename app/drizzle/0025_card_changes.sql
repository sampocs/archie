CREATE TABLE `card_change_proposals` (
	`id` text PRIMARY KEY NOT NULL,
	`conversation_id` text NOT NULL,
	`message_id` text NOT NULL,
	`item_kind` text NOT NULL,
	`item_id` text NOT NULL,
	`title` text NOT NULL,
	`description` text NOT NULL,
	`changes` text NOT NULL,
	`status` text NOT NULL,
	`kept` text,
	`applied` text,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL
);
--> statement-breakpoint
-- Card-change proposals made while this phone ran an app without the table were skipped by its pulls; a full re-pull brings them.
UPDATE sync_state SET position = 0;
