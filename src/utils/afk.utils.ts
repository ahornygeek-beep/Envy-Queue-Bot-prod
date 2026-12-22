import { randomUUID } from "node:crypto";
import { ActionRowBuilder, ButtonBuilder, ButtonStyle, escapeMarkdown, type ButtonInteraction, type GuildMember, type Message, type MessageCreateOptions, PermissionFlagsBits } from "discord.js";
import { and, eq, isNull, lte, ne, or, sql } from "drizzle-orm";

import { CLIENT } from "../client/client.ts";
import { db } from "../db/db.ts";
import { AFK_AUDIT_TABLE, AFK_CHECK_TABLE, AFK_CONFIG_TABLE, type DbAfkCheck, type DbAfkConfig, type DbMember, type DbQueue, MEMBER_TABLE, QUEUE_TABLE } from "../db/schema.ts";
import { Store } from "../db/store.ts";
import { MemberRemovalReason } from "../types/db.types.ts";
import { getAfkConfig } from "./afk-config.utils.ts";
import { getAfkPlayerStats, recordAfkPlayerOutcome } from "./afk-stats.utils.ts";
import { CallNextUtils } from "./call-next.utils.ts";
import { MemberUtils } from "./member.utils.ts";
import { LoggingUtils } from "./message-utils/logging.utils.ts";

const MINUTE = 60000n;
const REMINDER = 5n * MINUTE;
const RETRY = 5n * MINUTE;
const SCAN_MS = 15000;
const now = () => BigInt(Date.now());
const timestamp = (ms: bigint) => String(ms / 1000n);
const safeMentions = { parse: [] as never[] };
const PREFIX = "afk:";
const finalizing = new Set<bigint>();
const editing = new Set<bigint>();
let recoveryNeeded = false;

function findCheck(memberId: bigint) {
	return db.select().from(AFK_CHECK_TABLE).where(eq(AFK_CHECK_TABLE.memberId, memberId)).get();
}
function findMember(id: bigint) {
	return db.select().from(MEMBER_TABLE).where(eq(MEMBER_TABLE.id, id)).get();
}
function findQueue(guildId: string, queueId: bigint) {
	return db.select().from(QUEUE_TABLE).where(and(eq(QUEUE_TABLE.guildId, guildId), eq(QUEUE_TABLE.id, queueId))).get();
}
function sameSession(row: DbAfkCheck, member?: DbMember) {
	return member && member.guildId === row.guildId && member.queueId === row.queueId && member.userId === row.userId && member.joinTime === row.joinTime;
}
function called(row: DbAfkCheck) {
	return CallNextUtils.getActiveCall(row.guildId, row.queueId)?.memberId === row.memberId;
}
function currentPending(row: DbAfkCheck) {
	const latest = findCheck(row.memberId);
	return latest?.phase === "pending" && latest.token === row.token ? latest : undefined;
}
function currentConfig(row: DbAfkCheck) {
	const config = getAfkConfig(row.guildId, row.queueId);
	return config.enabled && config.revision === row.revision ? config : undefined;
}
function change(row: DbAfkCheck, update: Partial<DbAfkCheck>) {
	// Compare the original phase and token so stale asynchronous work cannot overwrite a response.
	return db.update(AFK_CHECK_TABLE).set(update).where(and(
		eq(AFK_CHECK_TABLE.memberId, row.memberId), eq(AFK_CHECK_TABLE.phase, row.phase), eq(AFK_CHECK_TABLE.revision, row.revision),
		row.token ? eq(AFK_CHECK_TABLE.token, row.token) : isNull(AFK_CHECK_TABLE.token),
	)).returning().get();
}
function exempt(config: DbAfkConfig, member: GuildMember) {
	return !!config.exemptId && (config.exemptIsRole ? member.roles.cache.has(config.exemptId) : member.id === config.exemptId);
}
async function loadMember(row: DbAfkCheck) {
	const guild = await CLIENT.guilds.fetch(row.guildId);
	const member = await guild.members.fetch({ user: row.userId, force: true });
	return { guild, member, store: new Store(guild) };
}
function recordAudit(row: DbAfkCheck, event: string, detail: string) {
	const time = now();
	// Only a real, terminal verification outcome changes reliability counters.
	const stats = event === "unanswered" || event === "confirmed"
		? recordAfkPlayerOutcome(row.guildId, row.userId, event, time)
		: getAfkPlayerStats(row.guildId, row.userId);
	const countable = ["unanswered", "confirmed", "removed", "removal_failed"].includes(event);
	const fullDetail = countable ? `${detail} Consecutive missed: ${stats.consecutiveMissed}. Total missed: ${stats.totalMissed}.` : detail;
	db.insert(AFK_AUDIT_TABLE).values({ guildId: row.guildId, queueId: row.queueId, userId: row.userId, time, event, detail: fullDetail }).run();
	return { detail: fullDetail, stats };
}

function sendAudit(row: DbAfkCheck, event: string, detail: string, store?: Store) {
	const queue = findQueue(row.guildId, row.queueId);
	const content = `AFK: ${event} | User: <@${row.userId}> | Queue: ${queue?.name ?? row.queueId} | ${detail}`;
	// LoggingUtils uses an embed, avoiding member pings.
	void (async () => {
		const target = store ?? new Store(await CLIENT.guilds.fetch(row.guildId));
		await LoggingUtils.log(target, true, content);
	})().catch(() => null);
}

function audit(row: DbAfkCheck, event: string, detail: string, store?: Store, send = true) {
	const result = db.transaction(() => recordAudit(row, event, detail));
	if (send) sendAudit(row, event, result.detail, store);
}

// Persist the terminal state, the counter update and the audit entry atomically.
// A second click or a subsequent scan cannot count the same challenge again.
function claimAndAudit(row: DbAfkCheck, update: Partial<DbAfkCheck>, event: string, detail: string, store?: Store, send = true) {
	const result = db.transaction(() => {
		const claimed = change(row, update);
		if (!claimed) return;
		return { claimed, ...recordAudit(claimed, event, detail) };
	});
	if (result && send) sendAudit(result.claimed, event, result.detail, store);
	return result?.claimed;
}
function buttons(token: string, disabled = false) {
	return [new ActionRowBuilder<ButtonBuilder>().addComponents(
		new ButtonBuilder().setCustomId(`${PREFIX}confirm:${token}`).setLabel("I'm still here").setStyle(ButtonStyle.Success).setDisabled(disabled),
		new ButtonBuilder().setCustomId(`${PREFIX}leave:${token}`).setLabel("Leave queue").setStyle(ButtonStyle.Danger).setDisabled(disabled),
	)];
}
function requestText(queue: DbQueue, row: DbAfkCheck, config: DbAfkConfig, guildName: string, deadline?: bigint) {
	const queueName = escapeMarkdown(queue.name);
	const serverName = escapeMarkdown(guildName);
	const mentions = row.delivery === "fallback" ? `<@${row.userId}>\n` : "";
	return `${mentions}**AFK verification — ${queueName}**\nServer: ${serverName}\nWaiting since <t:${timestamp(row.joinTime)}:R>.\nPlease confirm within ${config.responseTimeout} minute(s) to retain your queue position.` +
		(deadline ? `\nResponse deadline: <t:${timestamp(deadline)}:R>.` : "");
}
async function originalMessage(row: DbAfkCheck): Promise<Message> {
	if (!row.channelId || !row.messageId) throw new Error("AFK message not recorded");
	const channel = await CLIENT.channels.fetch(row.channelId, { force: true });
	if (!channel?.isTextBased() || !("messages" in channel)) throw new Error("AFK delivery channel unavailable");
	const message = await channel.messages.fetch({ message: row.messageId, force: true, cache: false });
	if (message.author.id !== CLIENT.user.id) throw new Error("AFK message author changed");
	return message;
}

async function closeMessage(row: DbAfkCheck) {
	if (finalizing.has(row.memberId) || editing.has(row.memberId)) return;
	const latest = findCheck(row.memberId);
	if (!latest || latest.phase !== "closing" || latest.token !== row.token || latest.retryAt > now()) return;
	editing.add(row.memberId);
	try {
		try {
			if (latest.channelId && latest.messageId) {
				const message = await originalMessage(latest);
				await message.edit({ content: `**AFK verification — ${latest.outcome ?? "Closed"}**\n<@${latest.userId}> · Queue #${latest.queueId}`, components: buttons(latest.token, true), allowedMentions: safeMentions });
			}
		}
		catch {
			if (latest.closeAttempts < 2n) {
				change(latest, { retryAt: now() + MINUTE, closeAttempts: latest.closeAttempts + 1n });
				return;
			}
			// The old token remains invalid even if Discord will not let us edit a deleted/inaccessible message.
		}
		const state = findCheck(latest.memberId);
		if (state?.phase !== "closing" || state.token !== latest.token) return;
		if (!sameSession(state, findMember(state.memberId))) {
			db.delete(AFK_CHECK_TABLE).where(eq(AFK_CHECK_TABLE.memberId, state.memberId)).run();
		}
		else {
			change(state, { phase: "idle", token: null, deadline: null, channelId: null, messageId: null, delivery: null, outcome: null, reminded: false, retryAt: 0n, closeAttempts: 0n });
		}
	}
	finally { editing.delete(row.memberId); }
}
function close(row: DbAfkCheck, outcome: string, nextCheckAt: bigint, store?: Store, event = "cancelled", sendLog = true) {
	const closed = claimAndAudit(row, { phase: "closing", outcome, nextCheckAt, retryAt: 0n, closeAttempts: 0n }, event, outcome, store, sendLog);
	if (closed) {
		void closeMessage(closed).catch(error => console.error("AFK cleanup failed:", error));
	}
	return closed;
}

async function startCheck(member: DbMember, config: DbAfkConfig) {
	const existing = findCheck(member.id);
	if (existing && (existing.phase !== "idle" || (existing.revision === config.revision && existing.nextCheckAt > now()))) return;
	const persisted = findMember(member.id);
	if (!persisted || persisted.guildId !== member.guildId || persisted.queueId !== member.queueId || persisted.userId !== member.userId || persisted.joinTime !== member.joinTime) return;
	const sending = {
		memberId: member.id, guildId: member.guildId, queueId: member.queueId, userId: member.userId, joinTime: member.joinTime,
		revision: config.revision, phase: "sending" as const, token: randomUUID(), nextCheckAt: now() + RETRY,
		deadline: null, channelId: null, messageId: null, delivery: null, outcome: null, reminded: false, retryAt: 0n, closeAttempts: 0n,
	};
	const row = existing ? change(existing, sending) : db.insert(AFK_CHECK_TABLE).values(sending).onConflictDoNothing().returning().get();
	if (!row) return;
	let store: Store;
	let sent: Message;
	let delivery: "dm" | "fallback" = "dm";
	try {
		const loaded = await loadMember(row);
		store = loaded.store;
		const fresh = currentConfig(row);
		const queue = findQueue(row.guildId, row.queueId);
		if (!fresh || !queue || !sameSession(row, findMember(row.memberId)) || findCheck(row.memberId)?.token !== row.token) {
			close(row, "Cancelled: membership or settings changed.", now() + RETRY, store); return;
		}
		if (called(row) || exempt(fresh, loaded.member)) {
			change(row, { phase: "idle", token: null, nextCheckAt: now() + RETRY }); return;
		}
		const payload: MessageCreateOptions = {
			content: requestText(queue, row, fresh, loaded.guild.name),
			components: buttons(row.token), allowedMentions: safeMentions,
		};
		try {
			sent = await loaded.member.send(payload);
		}
		catch (error) {
			const status = (error as { status?: number })?.status;
			if (!status || status < 400 || status >= 500 || status === 429) throw new Error("DM delivery uncertain; no fallback sent");
			if (!fresh.fallbackChannelId) throw new Error("DM delivery failed and no fallback channel is configured");
			const channel = await loaded.guild.channels.fetch(fresh.fallbackChannelId, { force: true });
			if (!channel?.isSendable() || !channel.permissionsFor(loaded.member)?.has([PermissionFlagsBits.ViewChannel, PermissionFlagsBits.ReadMessageHistory])) throw new Error("Fallback channel is unavailable to this member");
			if (!currentConfig(row) || !sameSession(row, findMember(row.memberId)) || findCheck(row.memberId)?.token !== row.token || called(row)) {
				close(row, "Cancelled: membership or settings changed.", now() + RETRY, store); return;
			}
			delivery = "fallback";
			sent = await channel.send({
				...payload, content: requestText(queue, { ...row, delivery }, fresh, loaded.guild.name),
				allowedMentions: { parse: [], users: [row.userId] },
			});
		}
		const deliveredAt = now();
		const deadline = deliveredAt + fresh.responseTimeout * MINUTE;
		// Record successful delivery only after the API confirms the message was sent.
		const pending = currentConfig(row) && sameSession(row, findMember(row.memberId)) && !called(row)
			? change(row, { phase: "pending", deadline, delivery, channelId: sent.channelId, messageId: sent.id, reminded: fresh.responseTimeout <= 5n })
			: undefined;
		if (!pending) {
			await sent.edit({ content: "**AFK verification cancelled.**", components: buttons(row.token, true), allowedMentions: safeMentions }).catch(() => null);
			close(row, "Cancelled: membership or settings changed.", now() + RETRY, store);
			return;
		}
		audit(pending, "requested", `Delivered via ${delivery}.`, store, false);
		// Add the actual post-delivery deadline without re-enabling buttons.
		// Closing waits for this edit, then replaces the verification with the outcome.
		editing.add(row.memberId);
		try {
			await sent.edit({ content: requestText(queue, pending, fresh, loaded.guild.name, deadline), allowedMentions: safeMentions });
		}
		catch { /* The initial successful message already provides the response period. */ }
		finally {
			editing.delete(row.memberId);
			const latest = findCheck(row.memberId);
			if (latest?.phase === "closing") await closeMessage(latest);
		}

	}
	catch (error) {
		close(row, "Delivery failed or could not be verified; member retained.", now() + RETRY, store, "delivery_failed");
		if (sent) await sent.edit({ components: buttons(row.token, true), allowedMentions: safeMentions }).catch(() => null);
		console.warn("AFK delivery unavailable:", row.guildId, row.queueId.toString(), (error as Error).message);
	}
}

async function processPending(row: DbAfkCheck) {
	const config = currentConfig(row);
	if (!config || !sameSession(row, findMember(row.memberId)) || called(row)) {
		close(row, "Cancelled: queue, membership, settings or Call Next changed.", now() + RETRY); return;
	}
	if (!row.deadline) { close(row, "Cancelled: delivery not confirmed.", now() + RETRY); return; }
	const expired = row.deadline <= now();
	const reminderDue = !row.reminded && row.deadline - REMINDER <= now();
	if (!expired && !reminderDue) return;
	let store: Store;
	try {
		const loaded = await loadMember(row);
		store = loaded.store;
		const latest = currentPending(row);
		if (!latest) return;
		if (!currentConfig(latest) || !sameSession(latest, findMember(latest.memberId)) || called(latest) || exempt(config, loaded.member)) {
			close(latest, "Cancelled: member exempt, no longer eligible, or being called.", now() + RETRY, store); return;
		}
		// No automatic removal when the original verification cannot be retrieved.
		const original = await originalMessage(latest);
		const activeButton = original.components.some(component => "components" in component && component.components.some(button =>
			"customId" in button && button.customId === `${PREFIX}confirm:${latest.token}` && "disabled" in button && !button.disabled));
		if (!activeButton) throw new Error("Verification buttons are no longer available");

		if (latest.delivery === "fallback") {
			const channel = await loaded.guild.channels.fetch(latest.channelId, { force: true });
			if (!channel?.permissionsFor(loaded.member)?.has([PermissionFlagsBits.ViewChannel, PermissionFlagsBits.ReadMessageHistory])) throw new Error("Member cannot view verification");
		}
		// Re-fetch roles before any removal, since a role may have changed while
		// fetching the notification. The later synchronous checks guard the session.
		const latestMember = expired ? await loaded.guild.members.fetch({ user: latest.userId, force: true }) : loaded.member;
		const current = currentPending(latest);
		if (!current) return;
		const fresh = currentConfig(current);
		if (!fresh || !sameSession(current, findMember(current.memberId)) || called(current) || exempt(fresh, latestMember)) {
			close(current, "Cancelled: membership or settings changed.", now() + RETRY, store); return;
		}
		if (current.deadline > now()) {
			// Mark before awaiting send to avoid sending duplicate reminders.
			if (!current.reminded && current.deadline - REMINDER <= now()) {
				const marked = change(current, { reminded: true });
				if (marked) await original.reply({
					content: `${current.delivery === "fallback" ? `<@${current.userId}> ` : ""}AFK reminder: please confirm by <t:${timestamp(current.deadline)}:R> using the verification buttons.`,
					allowedMentions: { parse: [], repliedUser: false, ...(current.delivery === "fallback" ? { users: [current.userId] } : {}) },
				});
			}
			return;
		}
		// If the scheduler missed a required reminder, fail safe instead of removing.
		if (!current.reminded && fresh.responseTimeout > 5n) {
			close(current, "Required reminder was missed; member retained.", now() + RETRY, store, "interrupted"); return;
		}
		// A confirmation received during the network calls has already invalidated the pending token.
		if (recoveryNeeded || !CLIENT.isReady() || now() - current.deadline > 3n * BigInt(SCAN_MS)) {
			close(current, "Verification interrupted; member retained.", now() + RETRY, store, "interrupted"); return;
		}
		if (fresh.action === "log") {
			close(current, "Response deadline missed; member retained.", now() + fresh.recheckInterval * MINUTE, store, "unanswered"); return;
		}
		const queue = findQueue(current.guildId, current.queueId);
		if (!queue) { close(current, "Queue no longer exists.", now() + RETRY, store); return; }
		// Claim the challenge synchronously before removing. MemberUtils deletes synchronously
		// by exact user and queue when userId is supplied, before its first notification await.
		const claimed = claimAndAudit(current, { phase: "closing", outcome: "Verification expired; removal not yet confirmed.", nextCheckAt: now() + fresh.recheckInterval * MINUTE }, "unanswered", "Response deadline missed.", store, fresh.action === "both");
		if (!claimed) return;
		finalizing.add(claimed.memberId);
		try {
			let removed = false;
			try {
				const deleted = await MemberUtils.deleteMembers({ store, queues: [queue], reason: MemberRemovalReason.Afk, by: { userId: claimed.userId }, force: true });
				removed = deleted.some(member => member.id === claimed.memberId);
			}
			catch (error) { console.error("AFK removal failed:", error); removed = !sameSession(claimed, findMember(claimed.memberId)); }
			const finished = change(claimed, { outcome: removed ? "Removed from queue after unanswered verification." : "Removal not confirmed; administrator review required." });
			if (finished) {
				audit(finished, removed ? "removed" : "removal_failed", finished.outcome, store, fresh.action === "both" || !removed);
			}
		}
		finally { finalizing.delete(claimed.memberId); await closeMessage(claimed); }
	}
	catch (error) {
		const current = currentPending(row);
		if (current) close(current, "Verification could not be safely completed; member retained.", now() + RETRY, store, "delivery_failed");
		console.warn("AFK verification retained:", (error as Error).message);
	}
}

let running = false;
let lastTick = 0;
let timer: ReturnType<typeof setInterval>;
/** Testable one-pass scheduler. Uses persisted deadlines; no per-member timers. */
export async function scanAfk(recover = false) {
	if (running) return;
	running = true;
	const started = Date.now();
	const interrupted = recover || recoveryNeeded || (!!lastTick && started - lastTick > SCAN_MS * 3);
	recoveryNeeded = false;
	lastTick = started;
	try {
		const states = db.select().from(AFK_CHECK_TABLE).where(ne(AFK_CHECK_TABLE.phase, "idle")).all();
		for (const row of states) {
			try {
				if (row.phase === "closing") await closeMessage(row);
				else if (row.phase === "sending") close(row, "Delivery interrupted; member retained.", now() + RETRY, undefined, "delivery_failed");
				else if (interrupted && row.deadline <= now()) close(row, "Deadline passed while verification was interrupted; member retained.", now() + RETRY, undefined, "interrupted");
				else await processPending(row);
			}
			catch (error) { console.error("AFK check error:", error); }
		}
		// Clean completed states for departed memberships.
		db.delete(AFK_CHECK_TABLE).where(and(eq(AFK_CHECK_TABLE.phase, "idle"), sql`not exists (select 1 from member where member.id = ${AFK_CHECK_TABLE.memberId})`)).run();
		// Old audit data follows the existing one-month archive retention policy.
		db.delete(AFK_AUDIT_TABLE).where(lte(AFK_AUDIT_TABLE.time, now() - 30n * 24n * 60n * MINUTE)).run();
		const candidates = db.select({ member: MEMBER_TABLE, config: AFK_CONFIG_TABLE }).from(MEMBER_TABLE)
			.innerJoin(AFK_CONFIG_TABLE, and(eq(AFK_CONFIG_TABLE.queueId, MEMBER_TABLE.queueId), eq(AFK_CONFIG_TABLE.guildId, MEMBER_TABLE.guildId)))
			.leftJoin(AFK_CHECK_TABLE, eq(AFK_CHECK_TABLE.memberId, MEMBER_TABLE.id))
			.where(and(eq(AFK_CONFIG_TABLE.enabled, true),
				sql`${MEMBER_TABLE.joinTime} + ${AFK_CONFIG_TABLE.threshold} * 60000 <= ${now()}`,
				or(isNull(AFK_CHECK_TABLE.memberId), and(eq(AFK_CHECK_TABLE.phase, "idle"), or(ne(AFK_CHECK_TABLE.revision, AFK_CONFIG_TABLE.revision), lte(AFK_CHECK_TABLE.nextCheckAt, now()))))))
			.orderBy(MEMBER_TABLE.joinTime).limit(50).all();
		for (const { member, config } of candidates) {
			try {
				const fresh = getAfkConfig(member.guildId, member.queueId);
				if (fresh.enabled && fresh.revision === config.revision) await startCheck(member, config);
			}
			catch (error) { console.error("AFK candidate failed:", error); }
		}
	}
	finally { running = false; }
}

export function markAfkInterrupted() { recoveryNeeded = true; }

export function startAfk() {
	if (timer) return;
	const run = () => {
		if (!CLIENT.isReady()) { markAfkInterrupted(); return; }
		void scanAfk().catch(error => console.error("AFK scan failed:", error));
	};
	markAfkInterrupted();
	run();
	timer = setInterval(run, SCAN_MS);
	timer.unref();
}

/** Guild and DM buttons use this route before the ordinary guild-only handler. */
export async function handleAfkButton(inter: ButtonInteraction): Promise<boolean> {
	if (!inter.customId.startsWith(PREFIX)) return false;
	const reply = async (content: string) => { await inter.reply({ content, ...(inter.inGuild() ? { ephemeral: true } : {}) }).catch(() => null); return true; };
	const match = /^afk:(confirm|leave):([a-f0-9-]{36})$/.exec(inter.customId);
	if (!match) return reply("Invalid verification.");
	const row = db.select().from(AFK_CHECK_TABLE).where(eq(AFK_CHECK_TABLE.token, match[2])).get();
	if (!row || row.phase !== "pending") return reply("This verification is no longer active.");
	if (row.userId !== inter.user.id || row.messageId !== inter.message.id || row.channelId !== inter.channelId || (inter.guildId && inter.guildId !== row.guildId)) {
		return reply("Only the member being verified may use these buttons.");
	}
	const config = currentConfig(row);
	if (!config || !sameSession(row, findMember(row.memberId)) || called(row)) return reply("This verification is no longer active.");
	if (!row.deadline || row.deadline <= BigInt(inter.createdTimestamp)) return reply("The verification deadline has passed.");
	const leaving = match[1] === "leave";
	const queue = findQueue(row.guildId, row.queueId);
	if (!queue) return reply("This queue no longer exists.");
	// Confirmation is committed without an await, guarding against an expiring scheduler.
	// Voluntary leave claims the session, then rechecks it after fetching the guild.
	const update: Partial<DbAfkCheck> = { phase: "closing", outcome: leaving ? "Leave requested; pending confirmation." : "Activity confirmed. Queue position retained.", nextCheckAt: now() + config.recheckInterval * MINUTE };
	const claimed = leaving
		? change(row, update)
		: claimAndAudit(row, update, "confirmed", update.outcome);
	if (!claimed) return reply("This verification is no longer active.");
	finalizing.add(claimed.memberId);
	try {
		await inter.deferUpdate().catch(() => null);
		let store: Store;
		try {
			const guild = await CLIENT.guilds.fetch(row.guildId);
			store = new Store(guild);
		}
		catch { /* confirmation still retains the queue position */ }
		if (leaving) {
			let removed = false;
			if (store && findCheck(claimed.memberId)?.token === claimed.token && currentConfig(row) && sameSession(row, findMember(row.memberId)) && !called(row)) {
				try {
					const deleted = await MemberUtils.deleteMembers({ store, queues: [queue], reason: MemberRemovalReason.Left, by: { userId: row.userId }, force: true });
					removed = deleted.some(member => member.id === row.memberId);
				}
				catch (error) { console.error("AFK voluntary leave failed:", error); }
			}
			const finished = change(claimed, { outcome: removed ? "Member voluntarily left the queue." : "Leave not confirmed; no further automatic action." });
			if (finished) { audit(finished, removed ? "left" : "leave_failed", finished.outcome, store); }
		}
	}
	finally { finalizing.delete(claimed.memberId); await closeMessage(claimed); }
	return true;
}

export async function cancelAfk(store: Store, queueIds: bigint[], userId?: string) {
	const rows = db.select().from(AFK_CHECK_TABLE).where(eq(AFK_CHECK_TABLE.guildId, store.guild.id)).all()
		.filter(row => queueIds.includes(row.queueId) && (!userId || row.userId === userId) && ["pending", "sending"].includes(row.phase));
	let count = 0;
	for (const row of rows) {
		const config = getAfkConfig(row.guildId, row.queueId);
		if (close(row, "Cancelled by administrator; queue position retained.", now() + config.recheckInterval * MINUTE, new Store(store.guild))) count++;
	}
	return count;
}
