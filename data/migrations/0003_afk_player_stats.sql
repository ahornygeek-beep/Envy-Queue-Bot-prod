CREATE TABLE `afk_player_stats` (
	`guild_id` text NOT NULL,
	`user_id` text NOT NULL,
	`total_missed` integer DEFAULT 0 NOT NULL,
	`consecutive_missed` integer DEFAULT 0 NOT NULL,
	`last_missed_at` integer,
	`last_confirmed_at` integer,
	PRIMARY KEY(`guild_id`, `user_id`),
	FOREIGN KEY (`guild_id`) REFERENCES `guild`(`guild_id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `afk_player_stats_ranking_index` ON `afk_player_stats` (`guild_id`,`total_missed`,`consecutive_missed`);
--> statement-breakpoint
-- Seed from retained audit records, counting unanswered events once.
-- Removed events are a consequence of the same unanswered verification.
WITH last_confirmation AS (
	SELECT guild_id, user_id, MAX(CASE WHEN event = 'confirmed' THEN id ELSE 0 END) AS last_confirmed_id
	FROM afk_audit
	WHERE event IN ('unanswered', 'confirmed')
	GROUP BY guild_id, user_id
)
INSERT INTO afk_player_stats (guild_id, user_id, total_missed, consecutive_missed, last_missed_at, last_confirmed_at)
SELECT a.guild_id, a.user_id,
	SUM(CASE WHEN a.event = 'unanswered' THEN 1 ELSE 0 END),
	SUM(CASE WHEN a.event = 'unanswered' AND a.id > c.last_confirmed_id THEN 1 ELSE 0 END),
	MAX(CASE WHEN a.event = 'unanswered' THEN a.time ELSE NULL END),
	MAX(CASE WHEN a.event = 'confirmed' THEN a.time ELSE NULL END)
FROM afk_audit a
JOIN last_confirmation c ON c.guild_id = a.guild_id AND c.user_id = a.user_id
WHERE a.event IN ('unanswered', 'confirmed')
GROUP BY a.guild_id, a.user_id;
