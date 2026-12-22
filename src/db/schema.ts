import type { ColorResolvable, Snowflake } from "discord.js";
import { index, integer, primaryKey, sqliteTable, text, unique } from "drizzle-orm/sqlite-core";
import { get } from "lodash-es";

import { AFK_DEFAULTS, type AfkAction, type AfkDelivery, type AfkPhase } from "../types/afk.types.ts";

import {
	Color,
	DisplayUpdateType,
	MemberDisplayType,
	MemberRemovalReason,
	PullMessageDisplayType,
	ScheduleCommand,
	Scope,
	TimestampType,
} from "../types/db.types.ts";

export const GUILD_TABLE = sqliteTable("guild", ({
	guildId: text("guild_id").$type<Snowflake>().primaryKey(),

	logChannelId: text("log_channel_id").$type<Snowflake>(),
	logScope: text("log_scope").$type<Scope>(),

	joinTime: integer("joinTime").$type<bigint>().notNull().$defaultFn(() => BigInt(Date.now())),
	lastUpdateTime: integer("last_updated_time").$type<bigint>().notNull().$defaultFn(() => BigInt(Date.now())),
	messagesReceived: integer("messages_received").$type<bigint>().notNull().default(0n),
	commandsReceived: integer("commands_received").$type<bigint>().notNull().default(0n),
	buttonsReceived: integer("buttons_received").$type<bigint>().notNull().default(0n),
	queuesAdded: integer("queues_added").$type<bigint>().notNull().default(0n),
	voicesAdded: integer("voices_added").$type<bigint>().notNull().default(0n),
	displaysAdded: integer("displays_added").$type<bigint>().notNull().default(0n),
	membersAdded: integer("members_added").$type<bigint>().notNull().default(0n),
	schedulesAdded: integer("schedules_added").$type<bigint>().notNull().default(0n),
	whitelistedAdded: integer("whitelisted_added").$type<bigint>().notNull().default(0n),
	blacklistedAdded: integer("blacklisted_added").$type<bigint>().notNull().default(0n),
	prioritizedAdded: integer("prioritized_added").$type<bigint>().notNull().default(0n),
	adminsAdded: integer("admins_added").$type<bigint>().notNull().default(0n),
	archivedMembersAdded: integer("archived_members_added").$type<bigint>().notNull().default(0n),
}));

export type NewGuild = typeof GUILD_TABLE.$inferInsert;
export type DbGuild = typeof GUILD_TABLE.$inferSelect;


export const QUEUE_TABLE = sqliteTable("queue", ({
	id: integer("id").$type<bigint>().primaryKey({ autoIncrement: true }),

	name: text("name").notNull(),
	guildId: text("guild_id").$type<Snowflake>().notNull().references(() => GUILD_TABLE.guildId, { onDelete: "cascade" }),

	// configurable queue properties
	autopullToggle: integer("autopull_toggle", { mode: "boolean" }).notNull().default(false),
	badgeToggle: integer("badge_toggle", { mode: "boolean" }).notNull().default(true),
	color: text("color").$type<ColorResolvable>().notNull().default(get(Color, process.env.DEFAULT_COLOR) as ColorResolvable),
	displayUpdateType: text("display_update_type").$type<DisplayUpdateType>().notNull().default(DisplayUpdateType.Edit),
	dmOnPullToggle: integer("dm_on_pull_toggle", { mode: "boolean" }).notNull().default(true),
	buttonsToggle: text("buttons_toggles").$type<Scope>().notNull().default(Scope.All),
	header: text("header"),
	inlineToggle: integer("inline_toggle", { mode: "boolean" }).notNull().default(false),
	lockToggle: integer("lock_toggle", { mode: "boolean" }).notNull().default(false),
	memberDisplayType: text("member_display_type").$type<MemberDisplayType>().notNull().default(MemberDisplayType.Mention),
	pullBatchSize: integer("pull_batch_size").$type<bigint>().notNull().default(1n),
	pullMessage: text("pull_message"),
	pullMessageDisplayType: text("pull_message_display_type").$type<PullMessageDisplayType>().notNull().default(PullMessageDisplayType.Private),
	rejoinCooldownPeriod: integer("rejoin_cooldown_period").$type<bigint>().notNull().default(0n),
	rejoinGracePeriod: integer("rejoin_grace_period").$type<bigint>().notNull().default(0n),
	requireMessageToJoin: integer("require_message_to_join", { mode: "boolean" }).default(false),
	roleInQueueId: text("role_in_queue_id").$type<Snowflake>(),
	roleOnPullId: text("role_on_pull_id").$type<Snowflake>(),
	scheduleDisplayToggle: integer("schedule_display_toggle", { mode: "boolean" }).notNull().default(true),
	size: integer("size").$type<bigint>(),
	timestampType: text("time_display_type").$type<TimestampType>().default(TimestampType.Off),
	voiceDestinationChannelId: text("voice_destination_channel_id").$type<Snowflake>(),
	voiceOnlyToggle: integer("voice_only_toggle", { mode: "boolean" }).notNull().default(false),
}),
(table) => ({
	unq: unique().on(table.name, table.guildId),
	guildIdIndex: index("queue_guild_id_index").on(table.guildId),
}));

export type NewQueue = typeof QUEUE_TABLE.$inferInsert;
export type DbQueue = typeof QUEUE_TABLE.$inferSelect;


export const VOICE_TABLE = sqliteTable("voice", ({
	id: integer("id").$type<bigint>().primaryKey({ autoIncrement: true }),

	guildId: text("guild_id").$type<Snowflake>().notNull().references(() => GUILD_TABLE.guildId, { onDelete: "cascade" }),
	queueId: integer("queue_id").$type<bigint>().notNull().references(() => QUEUE_TABLE.id, { onDelete: "cascade" }),
	sourceChannelId: text("source_channel_id").$type<Snowflake>().notNull(),
	joinSyncToggle: integer("join_sync_toggle", { mode: "boolean" }).notNull().default(true),
	leaveSyncToggle: integer("leave_sync_toggle", { mode: "boolean" }).notNull().default(true),
}),
(table) => ({
	unq: unique().on(table.queueId, table.sourceChannelId),
	guildIdIndex: index("voice_guild_id_index").on(table.guildId),
}));

export type NewVoice = typeof VOICE_TABLE.$inferInsert;
export type DbVoice = typeof VOICE_TABLE.$inferSelect;


export const DISPLAY_TABLE = sqliteTable("display", ({
	id: integer("id").$type<bigint>().primaryKey({ autoIncrement: true }),

	guildId: text("guild_id").notNull().references(() => GUILD_TABLE.guildId, { onDelete: "cascade" }),
	queueId: integer("queue_id").$type<bigint>().notNull().references(() => QUEUE_TABLE.id, { onDelete: "cascade" }),
	displayChannelId: text("display_channel_id").notNull(),
	lastMessageId: text("last_message_id").$type<Snowflake>(),
}),
(table) => ({
	unq: unique().on(table.queueId, table.displayChannelId),
	guildIdIndex: index("display_guild_id_index").on(table.guildId),
}));

export type NewDisplay = typeof DISPLAY_TABLE.$inferInsert;
export type DbDisplay = typeof DISPLAY_TABLE.$inferSelect;


export const MEMBER_TABLE = sqliteTable("member", ({
	id: integer("id").$type<bigint>().primaryKey({ autoIncrement: true }),

	guildId: text("guild_id").notNull().references(() => GUILD_TABLE.guildId, { onDelete: "cascade" }),
	queueId: integer("queue_id").$type<bigint>().notNull().references(() => QUEUE_TABLE.id, { onDelete: "cascade" }),
	userId: text("user_id").$type<Snowflake>().notNull(),
	message: text("message"),
	positionTime: integer("position_time").$type<bigint>().notNull().$defaultFn(() => BigInt(Date.now())),
	joinTime: integer("join_time").$type<bigint>().notNull().$defaultFn(() => BigInt(Date.now())),
	priorityOrder: integer("priority_order").$type<bigint>(),
}),
(table) => ({
	unq: unique().on(table.queueId, table.userId),
	guildIdIndex: index("member_guild_id_index").on(table.guildId),
	priorityOrderIndex: index("member_priority_order_index").on(table.priorityOrder),
	positionTimeIndex: index("member_position_time_index").on(table.positionTime),
}));

export type NewMember = typeof MEMBER_TABLE.$inferInsert;
export type DbMember = typeof MEMBER_TABLE.$inferSelect;


export const SCHEDULE_TABLE = sqliteTable("schedule", ({
	id: integer("id").$type<bigint>().primaryKey({ autoIncrement: true }),

	guildId: text("guild_id").notNull().references(() => GUILD_TABLE.guildId, { onDelete: "cascade" }),
	queueId: integer("queue_id").$type<bigint>().notNull().references(() => QUEUE_TABLE.id, { onDelete: "cascade" }),
	command: text("command").notNull().$type<ScheduleCommand>(),
	cron: text("cron").notNull(),
	// Empty subject identifies schedules that do not target a user or role.
	subjectId: text("subject_id").$type<Snowflake>().notNull().default(""),
	isRole: integer("is_role", { mode: "boolean" }).notNull().default(false),
	priorityOrder: integer("priority_order").$type<bigint>(),
	timezone: text("timezone").default(process.env.DEFAULT_SCHEDULE_TIMEZONE),
	messageChannelId: text("message_channel_id").$type<Snowflake>(),
	reason: text("reason"),
}),
(table) => ({
	unq: unique().on(table.queueId, table.command, table.cron, table.timezone, table.subjectId),
	guildIdIndex: index("schedule_guild_id_index").on(table.guildId),
}));

export type NewSchedule = typeof SCHEDULE_TABLE.$inferInsert;
export type DbSchedule = typeof SCHEDULE_TABLE.$inferSelect;


export const BLACKLISTED_TABLE = sqliteTable("blacklisted", ({
	id: integer("id").$type<bigint>().primaryKey({ autoIncrement: true }),

	guildId: text("guild_id").notNull().references(() => GUILD_TABLE.guildId, { onDelete: "cascade" }),
	queueId: integer("queue_id").$type<bigint>().notNull().references(() => QUEUE_TABLE.id, { onDelete: "cascade" }),
	subjectId: text("subject_id").$type<Snowflake>().notNull(),
	isRole: integer("is_role", { mode: "boolean" }).notNull(),
	reason: text("reason"),
}),
(table) => ({
	unq: unique().on(table.queueId, table.subjectId),
	guildIdIndex: index("blacklisted_guild_id_index").on(table.guildId),
}));

export type NewBlacklisted = typeof BLACKLISTED_TABLE.$inferInsert;
export type DbBlacklisted = typeof BLACKLISTED_TABLE.$inferSelect;


export const WHITELISTED_TABLE = sqliteTable("whitelisted", ({
	id: integer("id").$type<bigint>().primaryKey({ autoIncrement: true }),

	guildId: text("guild_id").notNull().references(() => GUILD_TABLE.guildId, { onDelete: "cascade" }),
	queueId: integer("queue_id").$type<bigint>().notNull().references(() => QUEUE_TABLE.id, { onDelete: "cascade" }),
	subjectId: text("subject_id").$type<Snowflake>().notNull(),
	isRole: integer("is_role", { mode: "boolean" }).notNull(),
	reason: text("reason"),
}),
(table) => ({
	unq: unique().on(table.queueId, table.subjectId),
	guildIdIndex: index("whitelisted_guild_id_index").on(table.guildId),
}));

export type NewWhitelisted = typeof WHITELISTED_TABLE.$inferInsert;
export type DbWhitelisted = typeof WHITELISTED_TABLE.$inferSelect;


export const PRIORITIZED_TABLE = sqliteTable("prioritized", ({
	id: integer("id").$type<bigint>().primaryKey({ autoIncrement: true }),

	guildId: text("guild_id").notNull().references(() => GUILD_TABLE.guildId, { onDelete: "cascade" }),
	queueId: integer("queue_id").$type<bigint>().notNull().references(() => QUEUE_TABLE.id, { onDelete: "cascade" }),
	subjectId: text("subject_id").$type<Snowflake>().notNull(),
	isRole: integer("is_role", { mode: "boolean" }).notNull(),
	priorityOrder: integer("priority_order").$type<bigint>().notNull().default(5n),
	reason: text("reason"),
}),
(table) => ({
	unq: unique().on(table.queueId, table.subjectId),
	guildIdIndex: index("prioritized_guild_id_index").on(table.guildId),
}));

export type NewPrioritized = typeof PRIORITIZED_TABLE.$inferInsert;
export type DbPrioritized = typeof PRIORITIZED_TABLE.$inferSelect;


export const ADMIN_TABLE = sqliteTable("admin", ({
	id: integer("id").$type<bigint>().primaryKey({ autoIncrement: true }),

	guildId: text("guild_id").notNull().references(() => GUILD_TABLE.guildId, { onDelete: "cascade" }),
	subjectId: text("subject_id").$type<Snowflake>().notNull(),
	isRole: integer("is_role", { mode: "boolean" }).notNull(),
}),
(table) => ({
	unq: unique().on(table.guildId, table.subjectId),
	guildIdIndex: index("admin_guild_id_index").on(table.guildId),
}));

export type NewAdmin = typeof ADMIN_TABLE.$inferInsert;
export type DbAdmin = typeof ADMIN_TABLE.$inferSelect;


export const ARCHIVED_MEMBER_TABLE = sqliteTable("archived_member", ({
	id: integer("id").$type<bigint>().primaryKey({ autoIncrement: true }),

	guildId: text("guild_id").notNull(),
	queueId: integer("queue_id").$type<bigint>().notNull(),
	userId: text("user_id").$type<Snowflake>().notNull(),
	message: text("message"),
	positionTime: integer("position_time").$type<bigint>().notNull().$defaultFn(() => BigInt(Date.now())),
	joinTime: integer("join_time").$type<bigint>().notNull().$defaultFn(() => BigInt(Date.now())),
	archivedTime: integer("archived_time").$type<bigint>().notNull().$defaultFn(() => BigInt(Date.now())),
	reason: text("reason").$type<MemberRemovalReason>().notNull(),
}),
(table) => ({
	unq: unique().on(table.queueId, table.userId),
}));

export type NewArchivedMember = typeof ARCHIVED_MEMBER_TABLE.$inferInsert;
export type DbArchivedMember = typeof ARCHIVED_MEMBER_TABLE.$inferSelect;


export const PATCH_NOTE_TABLE = sqliteTable("patch_note", ({
	id: integer("id").$type<bigint>().primaryKey({ autoIncrement: true }),

	fileName: text("file_name").notNull(),
}));

export type NewPatchNote = typeof PATCH_NOTE_TABLE.$inferInsert;
export type DbPatchNote = typeof PATCH_NOTE_TABLE.$inferSelect;


/** Separate configuration preserves the existing queue command and schema. */
export const AFK_CONFIG_TABLE = sqliteTable("afk_config", {
	queueId: integer("queue_id").$type<bigint>().primaryKey().references(() => QUEUE_TABLE.id, { onDelete: "cascade" }),
	guildId: text("guild_id").notNull().references(() => GUILD_TABLE.guildId, { onDelete: "cascade" }),
	enabled: integer("enabled", { mode: "boolean" }).notNull().default(AFK_DEFAULTS.enabled),
	threshold: integer("threshold").$type<bigint>().notNull().default(AFK_DEFAULTS.threshold),
	responseTimeout: integer("response_timeout").$type<bigint>().notNull().default(AFK_DEFAULTS.responseTimeout),
	recheckInterval: integer("recheck_interval").$type<bigint>().notNull().default(AFK_DEFAULTS.recheckInterval),
	action: text("action").$type<AfkAction>().notNull().default(AFK_DEFAULTS.action),
	fallbackChannelId: text("fallback_channel_id"),
	exemptId: text("exempt_id"),
	exemptIsRole: integer("exempt_is_role", { mode: "boolean" }).notNull().default(false),
	revision: integer("revision").$type<bigint>().notNull().default(0n),
}, table => ({
	guildIdIndex: index("afk_config_guild_id_index").on(table.guildId),
}));

export type DbAfkConfig = typeof AFK_CONFIG_TABLE.$inferSelect;

/** One current challenge per membership; retain message metadata until cleanup
 * even if a member or queue is deleted. Guild deletion cascades all AFK data. */
export const AFK_CHECK_TABLE = sqliteTable("afk_check", {
	memberId: integer("member_id").$type<bigint>().primaryKey(),
	guildId: text("guild_id").notNull().references(() => GUILD_TABLE.guildId, { onDelete: "cascade" }),
	queueId: integer("queue_id").$type<bigint>().notNull(),
	userId: text("user_id").notNull(),
	joinTime: integer("join_time").$type<bigint>().notNull(),
	revision: integer("revision").$type<bigint>().notNull(),
	phase: text("phase").$type<AfkPhase>().notNull().default("idle"),
	token: text("token").unique(),
	deadline: integer("deadline").$type<bigint>(),
	nextCheckAt: integer("next_check_at").$type<bigint>().notNull(),
	channelId: text("channel_id"),
	messageId: text("message_id"),
	delivery: text("delivery").$type<AfkDelivery>(),
	reminded: integer("reminded", { mode: "boolean" }).notNull().default(false),
	outcome: text("outcome"),
	retryAt: integer("retry_at").$type<bigint>().notNull().default(0n),
	closeAttempts: integer("close_attempts").$type<bigint>().notNull().default(0n),
}, table => ({
	guildIdIndex: index("afk_check_guild_id_index").on(table.guildId),
	dueIndex: index("afk_check_due_index").on(table.phase, table.nextCheckAt),
}));

export type DbAfkCheck = typeof AFK_CHECK_TABLE.$inferSelect;

export const AFK_AUDIT_TABLE = sqliteTable("afk_audit", {
	id: integer("id").$type<bigint>().primaryKey({ autoIncrement: true }),
	guildId: text("guild_id").notNull().references(() => GUILD_TABLE.guildId, { onDelete: "cascade" }),
	queueId: integer("queue_id").$type<bigint>().notNull(),
	userId: text("user_id").notNull(),
	time: integer("time").$type<bigint>().notNull(),
	event: text("event").notNull(),
	detail: text("detail").notNull(),
}, table => ({
	guildTimeIndex: index("afk_audit_guild_time_index").on(table.guildId, table.time),
	timeIndex: index("afk_audit_time_index").on(table.time),
}));

/** Persistent player reliability counters, shared across queues in a guild.
 * Deliberately independent of memberships and the 30-day audit log. */
export const AFK_PLAYER_STATS_TABLE = sqliteTable("afk_player_stats", {
	guildId: text("guild_id").notNull().references(() => GUILD_TABLE.guildId, { onDelete: "cascade" }),
	userId: text("user_id").notNull(),
	totalMissed: integer("total_missed").$type<bigint>().notNull().default(0n),
	consecutiveMissed: integer("consecutive_missed").$type<bigint>().notNull().default(0n),
	lastMissedAt: integer("last_missed_at").$type<bigint>(),
	lastConfirmedAt: integer("last_confirmed_at").$type<bigint>(),
}, table => ({
	pk: primaryKey({ columns: [table.guildId, table.userId] }),
	rankingIndex: index("afk_player_stats_ranking_index").on(table.guildId, table.totalMissed, table.consecutiveMissed),
}));

export type DbAfkPlayerStats = typeof AFK_PLAYER_STATS_TABLE.$inferSelect;
