DELETE FROM `reviews` WHERE `card_id` IN (SELECT `id` FROM `cards` WHERE `kind` = 'quiz');--> statement-breakpoint
DELETE FROM `card_versions` WHERE `card_id` IN (SELECT `id` FROM `cards` WHERE `kind` = 'quiz');--> statement-breakpoint
UPDATE `conversations` SET `about_card_id` = NULL WHERE `about_card_id` IN (SELECT `id` FROM `cards` WHERE `kind` = 'quiz');--> statement-breakpoint
DELETE FROM `cards` WHERE `kind` = 'quiz';--> statement-breakpoint
DELETE FROM `outbox` WHERE `type` = 'request_news_quiz';--> statement-breakpoint
ALTER TABLE `cards` DROP COLUMN `brief_id`;--> statement-breakpoint
ALTER TABLE `cards` DROP COLUMN `expires_at`;
