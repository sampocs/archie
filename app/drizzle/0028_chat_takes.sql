ALTER TABLE `card_set_proposals` ADD `takes` text DEFAULT '[]' NOT NULL;--> statement-breakpoint
ALTER TABLE `card_set_proposals` ADD `kept_takes` text;--> statement-breakpoint
ALTER TABLE `takes` ADD `counterpoint` text;--> statement-breakpoint
ALTER TABLE `takes` ADD `facts` text DEFAULT '[]' NOT NULL;--> statement-breakpoint
ALTER TABLE `takes` ADD `facts_status` text;--> statement-breakpoint
ALTER TABLE `takes` ADD `source_ids` text DEFAULT '[]' NOT NULL;