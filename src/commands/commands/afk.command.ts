import { ChannelType, escapeMarkdown, PermissionFlagsBits, Role, SlashCommandBuilder } from "discord.js";

import { QueuesOption } from "../../options/options/queues.option.ts";
import { AFK_DEFAULTS, type AfkAction } from "../../types/afk.types.ts";
import { AdminCommand } from "../../types/command.types.ts";
import type { SlashInteraction } from "../../types/interaction.types.ts";
import { type AfkUpdate, getAfkConfig, listAfkAudit, updateAfkConfigs } from "../../utils/afk-config.utils.ts";
import { getAfkPlayerStats, listAfkPlayerStats } from "../../utils/afk-stats.utils.ts";
import { cancelAfk } from "../../utils/afk.utils.ts";

const QUEUES = new QueuesOption({ required: true, description: "Select one, some, or all queues" });
const MIN = 1;
const MAX = 525600;

async function selectedQueues(inter: SlashInteraction) {
	const selected = await QUEUES.get(inter);
	if (!selected?.size) throw new Error("Select at least one queue.");
	return selected;
}
async function respondLines(inter: SlashInteraction, lines: string[]) {
	let chunk = "";
	for (const line of lines) {
		if (chunk.length + line.length > 1900) {
			await inter.respond({ content: chunk, allowedMentions: { parse: [] }, ephemeral: true });
			chunk = "";
		}
		chunk += line + "\n";
	}
	await inter.respond({ content: chunk || "No records.", allowedMentions: { parse: [] }, ephemeral: true });
}

export class AfkCommand extends AdminCommand {
	static readonly ID = "afk";
	afk_set = AfkCommand.afk_set;
	afk_get = AfkCommand.afk_get;
	afk_reset = AfkCommand.afk_reset;
	afk_cancel = AfkCommand.afk_cancel;
	afk_history = AfkCommand.afk_history;
	afk_stats = AfkCommand.afk_stats;
	afk_help = AfkCommand.afk_help;

	data = new SlashCommandBuilder().setName(AfkCommand.ID).setDescription("Manage DM-first AFK verification per queue")
		.addSubcommand(sub => sub.setName("set").setDescription("Configure AFK verification for selected queues")
			.addStringOption(QUEUES.build)
			.addBooleanOption(o => o.setName("afk_toggle").setDescription("On or off (default: off)"))
			.addIntegerOption(o => o.setName("afk_threshold").setDescription("Minutes waiting before first verification (default: 180)").setMinValue(MIN).setMaxValue(MAX))
			.addIntegerOption(o => o.setName("afk_response_timeout").setDescription("Minutes to respond after successful delivery (default: 15)").setMinValue(MIN).setMaxValue(MAX))
			.addIntegerOption(o => o.setName("afk_recheck_interval").setDescription("Minutes before checking again (default: 60)").setMinValue(MIN).setMaxValue(MAX))
			.addChannelOption(o => o.setName("afk_fallback_channel").setDescription("Text channel used only if DM delivery fails").addChannelTypes(ChannelType.GuildText, ChannelType.GuildAnnouncement))
			.addStringOption(o => o.setName("afk_action").setDescription("What to do when a verified delivery goes unanswered").addChoices(
				{ name: "Log", value: "log" }, { name: "Remove", value: "remove" }, { name: "Both", value: "both" },
			))
			.addMentionableOption(o => o.setName("afk_exempt_role").setDescription("Exempt a Discord role or individual user")))
		.addSubcommand(sub => sub.setName("get").setDescription("View AFK settings for selected queues").addStringOption(QUEUES.build))
		.addSubcommand(sub => sub.setName("reset").setDescription("Reset AFK settings or clear an optional setting")
			.addStringOption(QUEUES.build)
			.addStringOption(o => o.setName("property").setDescription("Reset a property (default: all)").addChoices(
				{ name: "All (turn off)", value: "all" },
				{ name: "Toggle", value: "enabled" }, { name: "Threshold", value: "threshold" },
				{ name: "Response timeout", value: "responseTimeout" }, { name: "Recheck interval", value: "recheckInterval" },
				{ name: "Action", value: "action" }, { name: "Fallback channel", value: "fallbackChannelId" }, { name: "Exemption", value: "exemptId" },
			)))
		.addSubcommand(sub => sub.setName("cancel").setDescription("Cancel active verifications without removing their members")
			.addStringOption(QUEUES.build).addUserOption(o => o.setName("user").setDescription("Limit to one member; omit for all selected queues")))
		.addSubcommand(sub => sub.setName("history").setDescription("View the latest 15 AFK audit events").addStringOption(QUEUES.build))
		.addSubcommand(sub => sub.setName("stats").setDescription("View persistent server-wide missed verification counts")
			.addUserOption(o => o.setName("user").setDescription("View one player; omit for the top 15 by total misses")))
		.addSubcommand(sub => sub.setName("help").setDescription("AFK configuration, commands and examples"));

	static async afk_set(inter: SlashInteraction) {
		const queues = await selectedQueues(inter);
		const opts = inter.options;
		const update: AfkUpdate = {};
		const enabled = opts.getBoolean("afk_toggle");
		if (enabled != null) update.enabled = enabled;
		for (const [option, property] of [
			["afk_threshold", "threshold"], ["afk_response_timeout", "responseTimeout"], ["afk_recheck_interval", "recheckInterval"],
		] as const) {
			const value = opts.getInteger(option);
			if (value != null) update[property] = BigInt(value);
		}
		const action = opts.getString("afk_action");
		if (action != null) update.action = action as AfkAction;
		const fallback = opts.getChannel("afk_fallback_channel");
		if (fallback) {
			const channel = await inter.guild.channels.fetch(fallback.id);
			if (!channel?.isSendable() || ![ChannelType.GuildText, ChannelType.GuildAnnouncement].includes(channel.type) ||
				!channel.permissionsFor(inter.guild.members.me)?.has([PermissionFlagsBits.ViewChannel, PermissionFlagsBits.SendMessages, PermissionFlagsBits.ReadMessageHistory])) {
				throw new Error("Choose a text channel where the bot can view, send and read messages.");
			}
			update.fallbackChannelId = channel.id;
		}
		const subject = opts.getMentionable("afk_exempt_role");
		if (subject) {
			if (!("id" in subject)) throw new Error("Choose a server role or user.");
			update.exemptId = subject.id;
			update.exemptIsRole = subject instanceof Role || inter.guild.roles.cache.has(subject.id);
		}
		if (!Object.keys(update).length) throw new Error("Provide at least one AFK setting.");
		updateAfkConfigs(inter.guildId, [...queues.keys()], update);
		await cancelAfk(inter.store, [...queues.keys()]);
		await inter.respond("AFK settings updated. Pending checks were cancelled safely; new checks use the new settings.", true);
		await AfkCommand.afk_get(inter, queues);
	}
	static async afk_get(inter: SlashInteraction, queues?: Awaited<ReturnType<typeof selectedQueues>>) {
		const selected = queues ?? await selectedQueues(inter);
		const lines: string[] = [];
		for (const queue of selected.values()) {
			const c = getAfkConfig(inter.guildId, queue.id);
			lines.push(`**${escapeMarkdown(queue.name)}** — AFK ${c.enabled ? "ON" : "OFF"}`,
				`Threshold: ${c.threshold}m · Response: ${c.responseTimeout}m · Recheck: ${c.recheckInterval}m`,
				`Reminder: 5m before expiry · Action: ${c.action} · Delivery: DM first`,
				`Fallback: ${c.fallbackChannelId ? `<#${c.fallbackChannelId}>` : "None"} · Exempt: ${c.exemptId ? `<@${c.exemptIsRole ? "&" : ""}${c.exemptId}>` : "None"}\n`);
		}
		await respondLines(inter, lines);
	}
	static async afk_reset(inter: SlashInteraction) {
		const queues = await selectedQueues(inter);
		const property = inter.options.getString("property") ?? "all";
		if (property !== "all" && !Object.prototype.hasOwnProperty.call(AFK_DEFAULTS, property)) throw new Error("Invalid AFK property.");
		const update = property === "all" ? AFK_DEFAULTS : { [property]: AFK_DEFAULTS[property] };
		updateAfkConfigs(inter.guildId, [...queues.keys()], update);
		await cancelAfk(inter.store, [...queues.keys()]);
		await inter.respond("Selected AFK settings reset; pending verifications cancelled.", true);
		await AfkCommand.afk_get(inter, queues);
	}
	static async afk_cancel(inter: SlashInteraction) {
		const queues = await selectedQueues(inter);
		const user = inter.options.getUser("user");
		const count = await cancelAfk(inter.store, [...queues.keys()], user?.id);
		await inter.respond(`Cancelled ${count} active AFK verification(s). Members retain their queue positions.`, true);
	}
	static async afk_history(inter: SlashInteraction) {
		const queues = await selectedQueues(inter);
		const rows = listAfkAudit(inter.guildId, [...queues.keys()]);
		await respondLines(inter, rows.map(row => `<t:${row.time / 1000n}:R> · **${escapeMarkdown(queues.get(row.queueId)?.name ?? String(row.queueId))}** · <@${row.userId}> · ${row.event} — ${row.detail}`));
	}
	static async afk_stats(inter: SlashInteraction) {
		const user = inter.options.getUser("user");
		const rows = user ? [getAfkPlayerStats(inter.guildId, user.id)] : listAfkPlayerStats(inter.guildId);
		await respondLines(inter, [
			user ? "**Player AFK record (all queues in this server)**" : "**Top 15 players by total missed verifications (all queues in this server)**",
			...rows.map(row => `<@${row.userId}> · Total missed: **${row.totalMissed}** · Consecutive missed: **${row.consecutiveMissed}**` +
				(row.lastMissedAt ? ` · Last missed: <t:${row.lastMissedAt / 1000n}:R>` : "")),
			...(rows.length ? [] : ["No players with recorded missed verifications."]),
		]);
	}
	static async afk_help(inter: SlashInteraction) {
		await inter.respond({ content: "**AFK verification**\n" +
			"**/afk set** — select one, some or all queues and change any AFK setting. Defaults: OFF, threshold 180m, response 15m, recheck 60m, action Log. " +
			"DM first; optional fallback channel only if DM fails. Exempt one Discord role or user. Reminder 5 minutes before expiry (no separate reminder for timeouts ≤5 minutes).\n" +
			"**/afk get** — show settings. **/afk reset** — restore all defaults or one setting. **/afk cancel** — cancel checks, optionally for one user. **/afk history** — last 15 audit records. **/afk stats** — persistent player counts, optionally select a user.\n" +
			"**Log:** retain unanswered member and log. **Remove:** remove after verified delivery and missed deadline. **Both:** remove and send timeout/removal logs. Audit history is retained for 30 days in all modes. Total and consecutive misses persist across queues/rejoins/restarts; a confirmation resets only the consecutive count. Discord logging uses the existing admin/all log scope.\n" +
			"Example: `/afk set queues:All afk_toggle:True afk_threshold:180 afk_response_timeout:15 afk_recheck_interval:60 afk_action:Log`\n" +
			"Confirming retains the original queue position. Failed delivery, stale sessions, exemptions, Call Next and interrupted deadlines cannot trigger removal.", allowedMentions: { parse: [] }, ephemeral: true });
	}
}
