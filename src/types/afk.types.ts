/** AFK action controls expiry handling, not administrative audit retention. */
export type AfkAction = "log" | "remove" | "both";
export type AfkPhase = "idle" | "sending" | "pending" | "closing";
export type AfkDelivery = "dm" | "fallback";

export const AFK_DEFAULTS = {
	enabled: false,
	threshold: 180n,
	responseTimeout: 15n,
	recheckInterval: 60n,
	action: "log" as AfkAction,
	fallbackChannelId: null as string | null,
	exemptId: null as string | null,
	exemptIsRole: false,
};
