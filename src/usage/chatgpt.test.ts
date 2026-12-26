import { describe, expect, it } from "vitest";

import { chatGptUsageRequest, codexHome, credentialsFromAuthJson, parseChatGptUsage, windowLabel } from "./chatgpt";

const NOW = 2_000_000_000;
const HOUR = 3600;
const DAY = 24 * HOUR;

/** Builds a JSON Web Token with the given claims and a signature nobody checks. */
function jwt(claims: Record<string, unknown>): string {
	const encode = (value: unknown): string => Buffer.from(JSON.stringify(value)).toString("base64url");
	return `${encode({ alg: "RS256" })}.${encode(claims)}.signature`;
}

/** Builds the content of an `auth.json`. */
function authJson(tokens: Record<string, unknown> | undefined, rest: Record<string, unknown> = {}): string {
	return JSON.stringify({ OPENAI_API_KEY: null, tokens, ...rest });
}

describe("codexHome", () => {
	it("is ~/.codex", () => {
		expect(codexHome("/Users/me", {})).toBe("/Users/me/.codex");
	});

	it("follows CODEX_HOME when it is set", () => {
		expect(codexHome("/Users/me", { CODEX_HOME: "/work/codex" })).toBe("/work/codex");
		expect(codexHome("/Users/me", { CODEX_HOME: "" })).toBe("/Users/me/.codex");
	});
});

describe("credentialsFromAuthJson", () => {
	const fresh = jwt({ exp: NOW + 600 });

	it("reads the access token and the account", () => {
		expect(credentialsFromAuthJson(authJson({ access_token: fresh, account_id: "acct-1" }), NOW)).toEqual({
			accessToken: fresh,
			accountId: "acct-1",
		});
	});

	it("takes the account from the identity token when the file names none", () => {
		// Where the Codex CLI's tokens keep it.
		const idToken = jwt({ "https://api.openai.com/auth": { chatgpt_account_id: "acct-2", chatgpt_plan_type: "plus" } });
		const tokens = { access_token: fresh, id_token: idToken };
		expect(credentialsFromAuthJson(authJson(tokens), NOW)?.accountId).toBe("acct-2");
		expect(credentialsFromAuthJson(authJson({ ...tokens, account_id: "acct-1" }), NOW)?.accountId).toBe("acct-1");
	});

	it("also takes an account the identity token names at the top", () => {
		const tokens = { access_token: fresh, id_token: jwt({ chatgpt_account_id: "acct-3" }) };
		expect(credentialsFromAuthJson(authJson(tokens), NOW)?.accountId).toBe("acct-3");
	});

	it("does without an account", () => {
		expect(credentialsFromAuthJson(authJson({ access_token: fresh }), NOW)).toEqual({ accessToken: fresh, accountId: undefined });
		expect(credentialsFromAuthJson(authJson({ access_token: fresh, id_token: "not-a-jwt", account_id: "" }), NOW)?.accountId).toBeUndefined();
	});

	it("refuses an access token at or past its expiry", () => {
		expect(credentialsFromAuthJson(authJson({ access_token: jwt({ exp: NOW }) }), NOW)).toBeUndefined();
		expect(credentialsFromAuthJson(authJson({ access_token: jwt({ exp: NOW - 1 }) }), NOW)).toBeUndefined();
	});

	it("only holds an expiry against a token that states one", () => {
		for (const token of [jwt({}), jwt({ exp: "soon" }), "opaque-token", "a.!!!.c"]) {
			expect(credentialsFromAuthJson(authJson({ access_token: token }), NOW)?.accessToken).toBe(token);
		}
	});

	it.each([
		["text that is not JSON", "not json"],
		["an API key alone", JSON.stringify({ OPENAI_API_KEY: "sk-123" })],
		["tokens that are not an object", authJson(undefined, { tokens: "x" })],
		["an empty access token", authJson({ access_token: "", account_id: "acct-1" })],
		["a refresh token alone", authJson({ refresh_token: "r" })],
	])("finds no sign-in in %s", (_what, content) => {
		expect(credentialsFromAuthJson(content, NOW)).toBeUndefined();
	});
});

describe("chatGptUsageRequest", () => {
	it("sends the token and the account to ChatGPT's usage endpoint, and nowhere else", () => {
		const { url, headers } = chatGptUsageRequest({ accessToken: "tok", accountId: "acct-1" }, "agent-deck/test");
		expect(url.href).toBe("https://chatgpt.com/backend-api/wham/usage");
		expect(headers).toEqual({
			Authorization: "Bearer tok",
			Accept: "application/json",
			"User-Agent": "agent-deck/test",
			"ChatGPT-Account-Id": "acct-1",
		});
	});

	it("leaves the account header out when no account is known", () => {
		expect(chatGptUsageRequest({ accessToken: "tok" }, "agent-deck/test").headers).not.toHaveProperty("ChatGPT-Account-Id");
	});
});

describe("windowLabel", () => {
	it("names the usual windows as the Claude key does, give or take a little", () => {
		expect(windowLabel(7 * DAY)).toBe("wk");
		expect(windowLabel(7 * DAY - HOUR)).toBe("wk");
		expect(windowLabel(5 * HOUR)).toBe("5h");
		expect(windowLabel(5 * HOUR + 600)).toBe("5h");
	});

	it("names any other window after its length: hours up to a day, days beyond", () => {
		expect(windowLabel(3 * HOUR)).toBe("3h");
		expect(windowLabel(DAY)).toBe("24h");
		expect(windowLabel(DAY + 1)).toBe("1d");
		expect(windowLabel(30 * DAY)).toBe("30d");
		expect(windowLabel(60)).toBe("1h");
	});
});

describe("parseChatGptUsage", () => {
	it("reads the primary and the secondary window, each with its own length", () => {
		const body = JSON.stringify({
			plan_type: "plus",
			rate_limit: {
				primary_window: { used_percent: 62.4, reset_at: 2_000_000_000, limit_window_seconds: 18_000 },
				secondary_window: { used_percent: 18, reset_at: 2_000_600_000, limit_window_seconds: 604_800 },
			},
		});
		expect(parseChatGptUsage(body)).toEqual([
			{ label: "5h", utilization: 62, resetsAt: 2_000_000_000, windowSecs: 18_000 },
			{ label: "wk", utilization: 18, resetsAt: 2_000_600_000, windowSecs: 604_800 },
		]);
	});

	it("names a window of another length after that length", () => {
		const body = `{"rate_limit": {"primary_window": {"used_percent": 5, "limit_window_seconds": 10800}}}`;
		expect(parseChatGptUsage(body)).toEqual([{ label: "3h", utilization: 5, resetsAt: undefined, windowSecs: 10_800 }]);
	});

	it("takes a window that states no length to be the usual one", () => {
		const body = `{"rate_limit": {"primary_window": {"used_percent": 5, "reset_at": 100}, "secondary_window": {"used_percent": 6}}}`;
		expect(parseChatGptUsage(body)).toEqual([
			{ label: "5h", utilization: 5, resetsAt: 100, windowSecs: 5 * HOUR },
			{ label: "wk", utilization: 6, resetsAt: undefined, windowSecs: 7 * DAY },
		]);
	});

	it("does with one of the two windows", () => {
		expect(parseChatGptUsage(`{"rate_limit": {"secondary_window": {"used_percent": 100}}}`)).toEqual([
			{ label: "wk", utilization: 100, resetsAt: undefined, windowSecs: 7 * DAY },
		]);
	});

	it("keeps the percentage between 0 and 100, and never a window without a length", () => {
		const body = `{"rate_limit": {"primary_window": {"used_percent": 250, "limit_window_seconds": 0}, "secondary_window": {"used_percent": -3}}}`;
		expect(parseChatGptUsage(body)?.map((window) => [window.utilization, window.windowSecs])).toEqual([
			[100, 1],
			[0, 7 * DAY],
		]);
	});

	it("ignores a reset time or a length that is not a count of seconds", () => {
		const body = `{"rate_limit": {"primary_window": {"used_percent": 5, "reset_at": "soon", "limit_window_seconds": -1}}}`;
		expect(parseChatGptUsage(body)).toEqual([{ label: "5h", utilization: 5, resetsAt: undefined, windowSecs: 5 * HOUR }]);
	});

	it.each([
		["text that is not JSON", "<html>"],
		["an answer without rate limits", `{"plan_type": "plus"}`],
		["rate limits without windows", `{"rate_limit": {"allowed": true}}`],
		["windows without a percentage", `{"rate_limit": {"primary_window": {"reset_at": 100}}}`],
	])("finds no usage in %s", (_what, body) => {
		expect(parseChatGptUsage(body)).toBeUndefined();
	});
});
