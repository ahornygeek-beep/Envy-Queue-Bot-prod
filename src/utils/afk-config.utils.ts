import { and, desc, eq, inArray } from "drizzle-orm";

import { db } from "../db/db.ts";
import { AFK_AUDIT_TABLE, AFK_CONFIG_TABLE, type DbAfkConfig, QUEUE_TABLE } from "../db/schema.ts";
import { AFK_DEFAULTS } from "../types/afk.types.ts";

export type AfkSettings = Omit<DbAfkConfig, "queueId" | "guildId" | "revision">;
export type AfkUpdate = Partial<AfkSettings>;

export function getAfkConfig(guildId: string, queueId: bigint): DbAfkConfig {
	return db.select().from(AFK_CONFIG_TABLE).where(and(eq(AFK_CONFIG_TABLE.guildId, guildId), eq(AFK_CONFIG_TABLE.queueId, queueId))).get()
		?? { guildId, queueId, revision: 0n, ...AFK_DEFAULTS };
}

export function updateAfkConfigs(guildId: string, queueIds: bigint[], update: AfkUpdate) {
	for (const key of ["threshold", "responseTimeout", "recheckInterval"] as const) {
		const value = update[key];
		if (value !== undefined && (typeof value !== "bigint" || value < 1n || value > 525600n)) {
			throw new Error("AFK timing options must be whole minutes between 1 and 525600.");
		}
	}
	if (update.action !== undefined && !["log", "remove", "both"].includes(update.action)) throw new Error("Invalid AFK action.");
	return db.transaction(() => queueIds.map(queueId => {
		const queue = db.select().from(QUEUE_TABLE).where(and(eq(QUEUE_TABLE.id, queueId), eq(QUEUE_TABLE.guildId, guildId))).get();
		if (!queue) throw new Error("Queue is no longer available in this server.");
		const current = getAfkConfig(guildId, queueId);
		const next: DbAfkConfig = { ...current, ...update, revision: current.revision + 1n };
		if (!next.exemptId) next.exemptIsRole = false;
		db.insert(AFK_CONFIG_TABLE).values(next).onConflictDoUpdate({ target: AFK_CONFIG_TABLE.queueId, set: next }).run();
		return next;
	}));
}

export function listAfkAudit(guildId: string, queueIds: bigint[]) {
	if (!queueIds.length) return [];
	return db.select().from(AFK_AUDIT_TABLE)
		.where(and(eq(AFK_AUDIT_TABLE.guildId, guildId), inArray(AFK_AUDIT_TABLE.queueId, queueIds)))
		.orderBy(desc(AFK_AUDIT_TABLE.id)).limit(15).all();
}
