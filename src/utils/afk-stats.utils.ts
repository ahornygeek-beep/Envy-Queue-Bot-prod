import { and, desc, eq, gt, sql } from "drizzle-orm";

import { db } from "../db/db.ts";
import { AFK_PLAYER_STATS_TABLE, type DbAfkPlayerStats } from "../db/schema.ts";

/** Per-server, not per membership: leaving, rejoining, or switching queues
 * cannot erase records. The privacy deletion command remains supported. */
export function getAfkPlayerStats(guildId: string, userId: string): DbAfkPlayerStats {
	return db.select().from(AFK_PLAYER_STATS_TABLE).where(and(
		eq(AFK_PLAYER_STATS_TABLE.guildId, guildId), eq(AFK_PLAYER_STATS_TABLE.userId, userId),
	)).get() ?? { guildId, userId, totalMissed: 0n, consecutiveMissed: 0n, lastMissedAt: null, lastConfirmedAt: null };
}

export function listAfkPlayerStats(guildId: string) {
	return db.select().from(AFK_PLAYER_STATS_TABLE)
		.where(and(eq(AFK_PLAYER_STATS_TABLE.guildId, guildId), gt(AFK_PLAYER_STATS_TABLE.totalMissed, 0n)))
		.orderBy(desc(AFK_PLAYER_STATS_TABLE.totalMissed), desc(AFK_PLAYER_STATS_TABLE.consecutiveMissed), AFK_PLAYER_STATS_TABLE.userId)
		.limit(15).all();
}

/** Call inside the same transaction as the challenge's pending→closing
 * transition and corresponding audit insert to count each outcome once. */
export function recordAfkPlayerOutcome(guildId: string, userId: string, event: "unanswered" | "confirmed", time: bigint): DbAfkPlayerStats {
	const missed = event === "unanswered";
	return db.insert(AFK_PLAYER_STATS_TABLE).values({
		guildId, userId,
		totalMissed: missed ? 1n : 0n,
		consecutiveMissed: missed ? 1n : 0n,
		lastMissedAt: missed ? time : null,
		lastConfirmedAt: missed ? null : time,
	}).onConflictDoUpdate({
		target: [AFK_PLAYER_STATS_TABLE.guildId, AFK_PLAYER_STATS_TABLE.userId],
		set: missed ? {
			totalMissed: sql`${AFK_PLAYER_STATS_TABLE.totalMissed} + 1`,
			consecutiveMissed: sql`${AFK_PLAYER_STATS_TABLE.consecutiveMissed} + 1`,
			lastMissedAt: time,
		} : { consecutiveMissed: 0n, lastConfirmedAt: time },
	}).returning().get();
}
