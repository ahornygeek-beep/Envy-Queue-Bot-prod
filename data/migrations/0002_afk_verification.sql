CREATE TABLE `afk_audit` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`guild_id` text NOT NULL,
	`queue_id` integer NOT NULL,
	`user_id` text NOT NULL,
	`time` integer NOT NULL,
	`event` text NOT NULL,
	`detail` text NOT NULL,
	FOREIGN KEY (`guild_id`) REFERENCES `guild`(`guild_id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `afk_audit_guild_time_index` ON `afk_audit` (`guild_id`,`time`);--> statement-breakpoint
CREATE INDEX `afk_audit_time_index` ON `afk_audit` (`time`);--> statement-breakpoint
CREATE TABLE `afk_check` (
	`member_id` integer PRIMARY KEY NOT NULL,
	`guild_id` text NOT NULL,
	`queue_id` integer NOT NULL,
	`user_id` text NOT NULL,
	`join_time` integer NOT NULL,
	`revision` integer NOT NULL,
	`phase` text DEFAULT 'idle' NOT NULL,
	`token` text,
	`deadline` integer,
	`next_check_at` integer NOT NULL,
	`channel_id` text,
	`message_id` text,
	`delivery` text,
	`reminded` integer DEFAULT false NOT NULL,
	`outcome` text,
	`retry_at` integer DEFAULT 0 NOT NULL,
	`close_attempts` integer DEFAULT 0 NOT NULL,
	FOREIGN KEY (`guild_id`) REFERENCES `guild`(`guild_id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `afk_check_token_unique` ON `afk_check` (`token`);--> statement-breakpoint
CREATE INDEX `afk_check_guild_id_index` ON `afk_check` (`guild_id`);--> statement-breakpoint
CREATE INDEX `afk_check_due_index` ON `afk_check` (`phase`,`next_check_at`);--> statement-breakpoint
CREATE TABLE `afk_config` (
	`queue_id` integer PRIMARY KEY NOT NULL,
	`guild_id` text NOT NULL,
	`enabled` integer DEFAULT false NOT NULL,
	`threshold` integer DEFAULT 180 NOT NULL,
	`response_timeout` integer DEFAULT 15 NOT NULL,
	`recheck_interval` integer DEFAULT 60 NOT NULL,
	`action` text DEFAULT 'log' NOT NULL,
	`fallback_channel_id` text,
	`exempt_id` text,
	`exempt_is_role` integer DEFAULT false NOT NULL,
	`revision` integer DEFAULT 0 NOT NULL,
	FOREIGN KEY (`queue_id`) REFERENCES `queue`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`guild_id`) REFERENCES `guild`(`guild_id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `afk_config_guild_id_index` ON `afk_config` (`guild_id`);