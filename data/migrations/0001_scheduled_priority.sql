ALTER TABLE `schedule` ADD COLUMN `subject_id` text DEFAULT '' NOT NULL;--> statement-breakpoint
ALTER TABLE `schedule` ADD COLUMN `is_role` integer DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE `schedule` ADD COLUMN `priority_order` integer;--> statement-breakpoint
DROP INDEX `schedule_queue_id_command_cron_timezone_unique`;--> statement-breakpoint
CREATE UNIQUE INDEX `schedule_queue_id_command_cron_timezone_subject_id_unique` ON `schedule` (`queue_id`,`command`,`cron`,`timezone`,`subject_id`);
