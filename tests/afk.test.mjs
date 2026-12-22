import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, readFileSync, copyFileSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "node:test";
import Database from "better-sqlite3";
import { drizzle } from "drizzle-orm/better-sqlite3";
import { migrate } from "drizzle-orm/better-sqlite3/migrator";
import { Collection } from "discord.js";

test("AFK migration and complete verification lifecycle using real SQLite and mocked Discord transport", async t => {
	const repoMigrations = fileURLToPath(new URL("../data/migrations/", import.meta.url));
	const originalCwd = process.cwd();
	const tmp = mkdtempSync(join(tmpdir(), "afk-test-"));
	const guildId = "111111111111111111", otherGuildId = "222222222222222222";
	const userId = "333333333333333333", otherUser = "444444444444444444";
	const roleId = "555555555555555555", dmId = "666666666666666666", fallbackId = "777777777777777777", logId = "888888888888888888";
	const botId = "999999999999999999";
	const trackedUser = "121212121212121212";
	const baseTime = Date.now();
	const flush = async () => new Promise(resolve => setImmediate(resolve));

	try {
		process.chdir(tmp);
		mkdirSync("data"); mkdirSync("old-migrations/meta", { recursive: true });
		const journal = JSON.parse(readFileSync(join(repoMigrations, "meta/_journal.json"), "utf8"));
		for (const { tag } of journal.entries.slice(0, 2)) copyFileSync(join(repoMigrations, tag + ".sql"), "old-migrations/" + tag + ".sql");
		writeFileSync("old-migrations/meta/_journal.json", JSON.stringify({ ...journal, entries: journal.entries.slice(0, 2) }));
		const connection = new Database("data/main.sqlite");
		migrate(drizzle(connection), { migrationsFolder: "old-migrations" });
		for (const id of [guildId, otherGuildId]) connection.prepare("INSERT INTO guild(guild_id, joinTime, last_updated_time, log_channel_id, log_scope) VALUES (?,0,0,?,'all')").run(id, logId);
		connection.prepare("INSERT INTO queue(guild_id,name,color) VALUES (?,?,?)").run(guildId, "Trade", "Random");
		connection.prepare("INSERT INTO queue(guild_id,name,color) VALUES (?,?,?)").run(otherGuildId, "Other", "Random");
		connection.prepare("INSERT INTO schedule(guild_id,queue_id,command,cron,subject_id,is_role,priority_order) VALUES (?,1,'prioritize_add','1-59/2 * * * *',?,1,2)").run(guildId, roleId);
		// Simulate a deployed v4 with retained audit history before applying 0003.
		const afkMigration = journal.entries[2];
		copyFileSync(join(repoMigrations, afkMigration.tag + ".sql"), "old-migrations/" + afkMigration.tag + ".sql");
		writeFileSync("old-migrations/meta/_journal.json", JSON.stringify({ ...journal, entries: journal.entries.slice(0, 3) }));
		migrate(drizzle(connection), { migrationsFolder: "old-migrations" });
		for (const [offset, event] of ["unanswered", "removed", "unanswered", "confirmed", "unanswered", "delivery_failed", "cancelled"].entries()) {
			connection.prepare("INSERT INTO afk_audit(guild_id,queue_id,user_id,time,event,detail) VALUES (?,2,?,?,?,'old record')").run(otherGuildId, trackedUser, baseTime + offset, event);
		}
		migrate(drizzle(connection), { migrationsFolder: repoMigrations });
		assert.deepEqual(connection.prepare("SELECT total_missed,consecutive_missed FROM afk_player_stats WHERE guild_id=? AND user_id=?").get(otherGuildId, trackedUser), { total_missed: 3, consecutive_missed: 1 });
		assert.deepEqual(connection.prepare("SELECT command,subject_id,priority_order,cron FROM schedule").get(), { command: "prioritize_add", subject_id: roleId, priority_order: 2, cron: "1-59/2 * * * *" });
		assert.equal(connection.prepare("PRAGMA foreign_key_check").all().length, 0);
		connection.close();

		process.env.DEFAULT_COLOR = "Gold";
		process.env.DEFAULT_SCHEDULE_TIMEZONE = "asia/singapore";
		const { db, Db } = await import("../src/db/db.ts");
		const { MEMBER_TABLE, QUEUE_TABLE, AFK_CHECK_TABLE, AFK_AUDIT_TABLE, ARCHIVED_MEMBER_TABLE } = await import("../src/db/schema.ts");
		const { CLIENT } = await import("../src/client/client.ts");
		const { Store } = await import("../src/db/store.ts");
		const { scanAfk, handleAfkButton, cancelAfk, markAfkInterrupted } = await import("../src/utils/afk.utils.ts");
		const { getAfkConfig, updateAfkConfigs, listAfkAudit } = await import("../src/utils/afk-config.utils.ts");
		const { getAfkPlayerStats, listAfkPlayerStats } = await import("../src/utils/afk-stats.utils.ts");
		const { DeleteMyDataCommand } = await import("../src/commands/commands/delete-my-data.command.ts");
		const { AfkCommand } = await import("../src/commands/commands/afk.command.ts");
		const { COMMANDS } = await import("../src/commands/commands.loader.ts");
		const { ClientHandler } = await import("../src/handlers/client.handler.ts");
		const { CallNextUtils } = await import("../src/utils/call-next.utils.ts");
		const { eq } = await import("drizzle-orm");
		const { DisplayUtils } = await import("../src/utils/display.utils.ts");
		DisplayUtils.requestDisplayUpdate = () => {};
		DisplayUtils.requestDisplaysUpdate = () => {};
		const sent = [], edits = [], reminders = [], logs = [];
		const messageMap = new Map();
		let dmUncertain = false, dmFails = false, fallbackFails = false, fallbackVisible = true, memberRole = false, fetchFails = false, reminderFails = false;
		let idCounter = 100000000000000000n;
		const channel = (id) => ({
			id, type: 0, isSendable: () => true, isTextBased: () => true, permissionsFor: () => ({ has: () => fallbackVisible }),
			messages: { fetch: async options => {
				const mid = options.message ?? options;
				if (!messageMap.has(mid)) throw Error("deleted message");
				return messageMap.get(mid);
			} },
			send: async payload => {
				if (id === logId) { logs.push(payload); return {}; }
				if (id === fallbackId && fallbackFails) throw Error("fallback blocked");
				const message = {
					id: String(++idCounter), channelId: id, author: { id: botId }, payload, initialMentions: payload.allowedMentions,
					get components() { return this.payload.components.map(row => ({ components: row.toJSON().components.map(item => ({ customId: item.custom_id, disabled: item.disabled ?? false })) })); },
					edit: async update => { edits.push({ id: message.id, ...update }); Object.assign(message.payload, update); return message; },
					reply: async payload => { if (reminderFails) throw Error("reminder blocked"); reminders.push({ id, ...payload }); return {}; },
				};
				sent.push(message); messageMap.set(message.id, message); return message;
			},
		});
		const dm = channel(dmId), fallback = channel(fallbackId), log = channel(logId);
		const channels = new Map([[dmId, dm], [fallbackId, fallback], [logId, log]]);
		const guild = {
			id: guildId, name: "Test", members: {
				me: { id: botId },
				fetch: async ({ user } = {}) => {
					if (fetchFails) throw Error("member lookup failed");
					return { id: user, roles: { cache: new Set(memberRole ? [roleId] : []) }, send: async payload => {
						if (dmUncertain) throw Error("network timeout");
						if (dmFails) throw Object.assign(Error("DM blocked"), { status: 403, code: 50007 });
						return dm.send(payload);
					} };
				},
			},
			channels: { fetch: async id => channels.get(id) },
			roles: { cache: new Map([[roleId, { id: roleId }]]) },
		};
		const store = new Store(guild);
		CLIENT.guilds.fetch = async id => { assert.equal(id, guildId); return guild; };
		CLIENT.channels.fetch = async id => channels.get(id);
		CLIENT.user = { id: botId };
		CLIENT.isReady = () => true;

		const queue = store.dbQueues().get(1n);
		const command = new AfkCommand();
		assert.equal(COMMANDS.get("afk").adminOnly, true);
		const schema = command.data.toJSON();
		assert.equal(schema.options.find(o => o.name === "set").options.length, 8);
		assert.ok(schema.options.find(o => o.name === "set").options.some(o => o.name === "afk_exempt_role" && o.type === 9));
		assert.deepEqual(getAfkConfig(guildId, 1n).enabled, false);
		assert.throws(() => updateAfkConfigs(guildId, [1n, 2n], { enabled: true }), /no longer available/);
		assert.equal(getAfkConfig(guildId, 1n).enabled, false);
		assert.throws(() => updateAfkConfigs(guildId, [1n], { responseTimeout: 0n }), /whole minutes/);

		const insert = (id = userId, age = 181, q = 1n, gid = guildId) => db.insert(MEMBER_TABLE).values({
			guildId: gid, queueId: q, userId: id, joinTime: BigInt(baseTime - age * 60000), positionTime: 123n, priorityOrder: 2n,
		}).returning().get();
		const read = id => db.select().from(AFK_CHECK_TABLE).where(eq(AFK_CHECK_TABLE.memberId, id)).get();
		const memberExists = id => !!db.select().from(MEMBER_TABLE).where(eq(MEMBER_TABLE.id, id)).get();
		const change = (id, fields) => db.update(AFK_CHECK_TABLE).set(fields).where(eq(AFK_CHECK_TABLE.memberId, id)).run();
		const config = values => updateAfkConfigs(guildId, [1n], values);
		const begin = async (values = {}, id = userId) => {
			config({ enabled: true, threshold: 180n, responseTimeout: 15n, recheckInterval: 60n, action: "log", fallbackChannelId: fallbackId, exemptId: null, exemptIsRole: false, ...values });
			const member = insert(id);
			await scanAfk(); await flush();
			return { member, row: read(member.id) };
		};
		const reset = async () => {
			db.delete(MEMBER_TABLE).where(eq(MEMBER_TABLE.guildId, guildId)).run();
			await scanAfk(); await flush();
			dmUncertain = dmFails = fallbackFails = fetchFails = memberRole = reminderFails = false; fallbackVisible = true;
		};
		const click = (row, user = row.userId, verb = "confirm", guildContext = false) => {
			const result = { replies: [], deferred: false };
			const inter = {
				customId: `afk:${verb}:${row.token}`, user: { id: user }, guildId: guildContext ? guildId : null,
				message: { id: row.messageId }, channelId: row.channelId, createdTimestamp: Date.now(),
				inGuild: () => guildContext, isButton: () => true, guild: guildContext ? guild : null,
				reply: async payload => { result.replies.push(payload); }, deferUpdate: async () => { result.deferred = true; },
			};
			return { inter, result };
		};
		const expire = async row => { change(row.memberId, { deadline: BigInt(Date.now() - 1), reminded: true }); await scanAfk(); await flush(); };
		const events = id => db.select().from(AFK_AUDIT_TABLE).all().filter(r => r.userId === id).map(r => r.event);

		await t.test("disabled and below-threshold members do not receive verification; cross-guild config rejected", async () => {
			const disabled = insert();
			await scanAfk(); assert.equal(sent.length, 0); assert.equal(read(disabled.id), undefined);
			db.delete(MEMBER_TABLE).where(eq(MEMBER_TABLE.id, disabled.id)).run();
			config({ enabled: true });
			const young = insert(userId, 179);
			insert(otherUser, 181, 2n, otherGuildId);
			await scanAfk(); assert.equal(sent.length, 0); assert.equal(read(young.id), undefined);
			await reset();
		});
		await t.test("DM first, single pending request, unauthorized and stale buttons rejected, confirmation keeps position", async () => {
			const { member, row } = await begin();
			assert.equal(row.delivery, "dm"); assert.equal(row.channelId, dmId);
			assert.ok(row.deadline >= BigInt(Date.now() - 1000) + 15n * 60000n);
			const before = sent.length; await scanAfk(); assert.equal(sent.length, before);
			const stranger = click(row, otherUser); await handleAfkButton(stranger.inter); assert.match(stranger.result.replies[0].content, /Only the member/);
			const ok = click(row); await ClientHandler.handleInteraction(ok.inter); assert.equal(ok.result.deferred, true);
			const retained = db.select().from(MEMBER_TABLE).where(eq(MEMBER_TABLE.id, member.id)).get();
			assert.deepEqual(retained, member);
			assert.equal(read(member.id).phase, "idle"); assert.ok(read(member.id).nextCheckAt >= BigInt(Date.now() - 1000) + 60n * 60000n);
			assert.ok(edits.at(-1).components[0].toJSON().components.every(b => b.disabled));
			const stale = click(row); await handleAfkButton(stale.inter); assert.match(stale.result.replies[0].content, /no longer active/);
			await scanAfk(); assert.equal(sent.length, before);
			assert.ok(events(userId).includes("confirmed")); await reset();
		});
		await t.test("fallback only after DM failure, targeted mentions, reminder once through original channel", async () => {
			dmFails = true; const { member, row } = await begin();
			assert.equal(row.delivery, "fallback"); assert.equal(row.channelId, fallbackId);
			assert.deepEqual(sent.at(-1).initialMentions.users, [userId]);
			change(member.id, { deadline: BigInt(Date.now()) + 4n * 60000n });
			const before = reminders.length; await scanAfk(); await scanAfk();
			assert.equal(reminders.length, before + 1); assert.equal(reminders.at(-1).id, fallbackId);
			assert.equal(read(member.id).reminded, true);
			await cancelAfk(store, [1n], userId); await flush(); assert.equal(read(member.id).phase, "idle");
			assert.ok(memberExists(member.id)); await reset();
		});
		await t.test("log retains; remove and both remove only the targeted queue member and archive AFK reason", async () => {
			for (const action of ["log", "remove", "both"]) {
				const { member, row } = await begin({ action });
				const next = insert(otherUser, 5);
				await expire(row);
				assert.equal(memberExists(member.id), action === "log");
				assert.ok(memberExists(next.id));
				if (action !== "log") assert.equal(db.select().from(ARCHIVED_MEMBER_TABLE).all().find(r => r.userId === userId).reason, "afk");
				assert.ok(events(userId).includes("unanswered"));
				await reset();
			}
		});
		await t.test("DM and fallback failure, missing original, inaccessible channel and reminder failure never remove a member", async () => {
			dmFails = fallbackFails = true;
			let { member, row } = await begin({ action: "both" });
			assert.ok(memberExists(member.id)); assert.equal(row.phase, "idle"); assert.ok(events(userId).includes("delivery_failed")); await reset();
			({ member, row } = await begin({ action: "remove" }));
			messageMap.delete(row.messageId); await expire(row); assert.ok(memberExists(member.id)); await reset();
			dmFails = true; ({ member, row } = await begin({ action: "remove" }));
			fallbackVisible = false; await expire(row); assert.ok(memberExists(member.id)); await reset();
			({ member, row } = await begin({ action: "remove" }));
			reminderFails = true; change(member.id, { deadline: BigInt(Date.now()) + 4n * 60000n }); await scanAfk(); await flush();
			assert.ok(memberExists(member.id)); assert.notEqual(read(member.id).phase, "pending"); await reset();
		});
		await t.test("ambiguous DM delivery does not use fallback; short timeout and missed-reminder safeguards", async () => {
			dmUncertain = true;
			const before = sent.length;
			let { member, row } = await begin({ action: "both" });
			assert.equal(sent.length, before); assert.ok(memberExists(member.id)); assert.equal(row.phase, "idle");
			await reset();
			({ member, row } = await begin({ action: "both", responseTimeout: 1n }));
			assert.equal(row.reminded, true); // initial 1-minute request; no separate reminder
			await expire(row); assert.equal(memberExists(member.id), false); await reset();
			({ member, row } = await begin({ action: "both" }));
			change(member.id, { deadline: BigInt(Date.now() - 1), reminded: false });
			await scanAfk(); await flush(); assert.ok(memberExists(member.id));
			await reset();
		});
		await t.test("restart resumes a future persisted deadline and successful confirmation rechecks at its interval", async () => {
			const { member, row } = await begin();
			const before = sent.length;
			await scanAfk(true); assert.equal(read(member.id).token, row.token); assert.equal(sent.length, before);
			const response = click(row); await handleAfkButton(response.inter);
			change(member.id, { nextCheckAt: BigInt(Date.now() - 1) });
			await scanAfk(); assert.equal(read(member.id).phase, "pending"); assert.notEqual(read(member.id).token, row.token);
			assert.equal(sent.length, before + 1); await reset();
		});
		await t.test("restart/call-next/exemption/settings/stale sessions retain members", async () => {
			let { member, row } = await begin({ action: "both" });
			change(member.id, { deadline: BigInt(Date.now() - 1), reminded: true });
			markAfkInterrupted(); await scanAfk(true); await flush(); assert.ok(memberExists(member.id)); assert.ok(events(userId).includes("interrupted")); await reset();
			({ member, row } = await begin({ action: "both", exemptId: roleId, exemptIsRole: true }));
			memberRole = true; await expire(row); assert.ok(memberExists(member.id)); await reset();
			({ member, row } = await begin({ exemptId: userId, exemptIsRole: false }));
			assert.equal(row.phase, "idle"); await reset();
			({ member, row } = await begin({ action: "both" }));
			await CallNextUtils.callNext(store, queue, otherUser, async () => ({ edit: async () => {} }));
			await expire(row); assert.ok(memberExists(member.id)); CallNextUtils.cancelCall(guildId, 1n); await reset();
			({ member, row } = await begin({ action: "both" }));
			config({ enabled: false }); await expire(row); assert.ok(memberExists(member.id)); await reset();
			({ member, row } = await begin({ action: "both" }));
			db.delete(MEMBER_TABLE).where(eq(MEMBER_TABLE.id, member.id)).run();
			const rejoined = insert(userId, 1); await expire(row); assert.ok(memberExists(rejoined.id)); await reset();
		});
		await t.test("player counters persist across repeated misses, rejoining, queue switching, restart and audit pruning", async () => {
			const counts = (gid = guildId) => {
				const stats = getAfkPlayerStats(gid, trackedUser);
				return [stats.totalMissed, stats.consecutiveMissed];
			};
			assert.deepEqual(counts(), [0n, 0n]);
			assert.deepEqual(counts(otherGuildId), [3n, 1n]);
			let { member, row } = await begin({ action: "log" }, trackedUser);
			await expire(row);
			assert.deepEqual(counts(), [1n, 1n]);
			assert.ok(db.select().from(AFK_AUDIT_TABLE).all().some(e => e.event === "unanswered" && e.userId === trackedUser && e.detail.includes("Total missed: 1")));
			await flush();
			assert.ok(logs.some(l => l.embeds?.some(embed => embed.data.description.includes("Consecutive missed: 1") && embed.data.description.includes("Total missed: 1"))));
			await scanAfk(); assert.deepEqual(counts(), [1n, 1n]); // no duplicate expiry
			await reset();
			({ member, row } = await begin({ action: "both" }, trackedUser));
			await expire(row); assert.equal(memberExists(member.id), false);
			assert.deepEqual(counts(), [2n, 2n]); // "removed" must not count again.
			await reset();
			const another = db.insert(QUEUE_TABLE).values({ guildId, name: "Another queue", color: "Random" }).returning().get();
			updateAfkConfigs(guildId, [another.id], { enabled: true, threshold: 180n, action: "log" });
			member = insert(trackedUser, 181, another.id);
			await scanAfk(); row = read(member.id); await expire(row);
			assert.deepEqual(counts(), [3n, 3n]); // queue switching cannot reset the counts
			Db.reload(); // fresh connection to the same database
			assert.deepEqual(counts(), [3n, 3n]);
			db.update(AFK_AUDIT_TABLE).set({ time: BigInt(Date.now() - 31 * 86400000) }).where(eq(AFK_AUDIT_TABLE.userId, trackedUser)).run();
			await scanAfk();
			assert.equal(db.select().from(AFK_AUDIT_TABLE).all().filter(e => e.userId === trackedUser).length, 0);
			assert.deepEqual(counts(), [3n, 3n]); // independent of 30-day detail retention
			change(member.id, { nextCheckAt: BigInt(Date.now() - 1) });
			await scanAfk(); row = read(member.id);
			const confirmed = click(row, trackedUser); await handleAfkButton(confirmed.inter); await flush();
			assert.deepEqual(counts(), [3n, 0n]);
			await handleAfkButton(click(row, trackedUser).inter);
			assert.deepEqual(counts(), [3n, 0n]); // replay cannot count twice
			change(member.id, { nextCheckAt: BigInt(Date.now() - 1) }); await scanAfk(); row = read(member.id);
			await expire(row); assert.deepEqual(counts(), [4n, 1n]);
			change(member.id, { nextCheckAt: BigInt(Date.now() - 1) }); await scanAfk();
			await cancelAfk(store, [another.id], trackedUser); await flush();
			assert.deepEqual(counts(), [4n, 1n]);
			assert.deepEqual(counts(otherGuildId), [3n, 1n]);
			assert.ok(listAfkPlayerStats(guildId).some(p => p.userId === trackedUser));
			const statReplies = [];
			await command.afk_stats({ guildId, options: { getUser: () => ({ id: trackedUser }) }, respond: async r => statReplies.push(r) });
			assert.match(statReplies[0].content, /Total missed: \*\*4\*\*/);
			await command.afk_stats({ guildId, options: { getUser: () => null }, respond: async r => statReplies.push(r) });
			assert.match(statReplies.at(-1).content, /Top 15 players/);
			await reset();
			await DeleteMyDataCommand.delete_my_data({ user: { id: trackedUser }, store, promptConfirmOrCancel: async () => true, respond: async () => {} });
			assert.deepEqual(counts(), [0n, 0n]); // only explicit privacy deletion clears the record
			assert.deepEqual(counts(otherGuildId), [0n, 0n]);
		});
		await t.test("voluntary leave and actual admin command configuration/reset/help", async () => {
			const { member, row } = await begin();
			const clicked = click(row, userId, "leave"); await ClientHandler.handleInteraction(clicked.inter);
			assert.equal(memberExists(member.id), false); assert.ok(events(userId).includes("left"));
			const replies = [], data = new Map([["queues", new Collection([[1n, queue]])], ["afk_toggle", true], ["afk_threshold", 180], ["afk_response_timeout", 10], ["afk_recheck_interval", 30], ["afk_action", "both"], ["afk_fallback_channel", { id: fallbackId }], ["afk_exempt_role", { id: roleId }]]);
			const inter = { guild, guildId, store, parser: { cache: data }, options: {
				getBoolean: k => data.get(k), getInteger: k => data.get(k), getString: k => data.get(k), getChannel: k => data.get(k), getMentionable: k => data.get(k), getUser: k => data.get(k),
			}, respond: async response => { replies.push(response); } };
			await command.afk_set(inter);
			assert.equal(getAfkConfig(guildId, 1n).action, "both");
			assert.equal(getAfkConfig(guildId, 1n).responseTimeout, 10n);
			assert.equal(getAfkConfig(guildId, 1n).exemptIsRole, true);
			data.set("property", "exemptId"); await command.afk_reset(inter); assert.equal(getAfkConfig(guildId, 1n).exemptId, null);
			await command.afk_history(inter); await command.afk_help(inter); assert.ok(replies.some(r => typeof r === "object" && r.content?.includes("AFK verification")));
			assert.ok(listAfkAudit(guildId, [1n]).length > 0);
			assert.equal(listAfkAudit(otherGuildId, [1n]).length, 0);
			await reset();
		});
	}
	finally {
		process.chdir(originalCwd);
		rmSync(tmp, { recursive: true, force: true });
	}
});
