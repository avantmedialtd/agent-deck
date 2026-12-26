import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import {
	claudeConfigDir,
	claudeUsageRequest,
	keychainService,
	parseClaudeUsage,
	resolveClaudeToken,
	tokenFromCredentials,
} from "./claude";

const NOW_MS = 2_000_000_000_000;
const HOUR = 3600;
const WEEK = 7 * 24 * HOUR;

/** Builds a credentials document. */
function credentials(oauth: Record<string, unknown>): string {
	return JSON.stringify({ claudeAiOauth: oauth });
}

describe("claudeConfigDir", () => {
	it("is ~/.claude", () => {
		expect(claudeConfigDir("/Users/me", {})).toBe("/Users/me/.claude");
	});

	it("follows CLAUDE_CONFIG_DIR when it is set", () => {
		expect(claudeConfigDir("/Users/me", { CLAUDE_CONFIG_DIR: "/work/claude" })).toBe("/work/claude");
		expect(claudeConfigDir("/Users/me", { CLAUDE_CONFIG_DIR: "" })).toBe("/Users/me/.claude");
	});
});

describe("keychainService", () => {
	it("names the Keychain item of the default account", () => {
		expect(keychainService("/Users/me/.claude", "/Users/me")).toBe("Claude Code-credentials");
		expect(keychainService("/Users/me/.claude/", "/Users/me")).toBe("Claude Code-credentials");
	});

	it.each(["/work/claude", "/work/.claude", "/Users/me/.claude/other", "/Users/me"])(
		"names none for %s, whose credentials are not the default account's",
		(dir) => {
			expect(keychainService(dir, "/Users/me")).toBeUndefined();
		},
	);
});

describe("claudeUsageRequest", () => {
	it("sends the token to Anthropic's usage endpoint, and nowhere else", () => {
		const { url, headers } = claudeUsageRequest("tok", "agent-deck/test");
		expect(url.href).toBe("https://api.anthropic.com/api/oauth/usage");
		expect(headers).toEqual({
			Authorization: "Bearer tok",
			"anthropic-beta": "oauth-2025-04-20",
			Accept: "application/json",
			"User-Agent": "agent-deck/test",
		});
	});
});

describe("tokenFromCredentials", () => {
	it("reads the access token", () => {
		expect(tokenFromCredentials(credentials({ accessToken: "tok", expiresAt: NOW_MS + 1 }), NOW_MS)).toBe("tok");
	});

	it("takes a token that names no expiry as it is", () => {
		expect(tokenFromCredentials(credentials({ accessToken: "tok" }), NOW_MS)).toBe("tok");
	});

	it("refuses a token at or past its expiry", () => {
		expect(tokenFromCredentials(credentials({ accessToken: "tok", expiresAt: NOW_MS }), NOW_MS)).toBeUndefined();
		expect(tokenFromCredentials(credentials({ accessToken: "tok", expiresAt: NOW_MS - 1 }), NOW_MS)).toBeUndefined();
	});

	it.each([
		["text that is not JSON", "not json"],
		["a document without a sign-in", `{"accessToken": "tok"}`],
		["a sign-in that is not an object", `{"claudeAiOauth": "tok"}`],
		["an empty token", credentials({ accessToken: "" })],
		["a token that is not text", credentials({ accessToken: 7 })],
	])("finds no token in %s", (_what, content) => {
		expect(tokenFromCredentials(content, NOW_MS)).toBeUndefined();
	});
});

describe("resolveClaudeToken", () => {
	let dir: string | undefined;

	afterEach(() => {
		if (dir !== undefined) {
			rmSync(dir, { recursive: true, force: true });
			dir = undefined;
		}
	});

	/** Creates a configuration directory, with a credentials file when `content` is given. */
	function configDir(content?: string): string {
		dir = mkdtempSync(join(tmpdir(), "agent-deck-claude-"));
		if (content !== undefined) {
			writeFileSync(join(dir, ".credentials.json"), content);
		}

		return dir;
	}

	it("takes the token from the credentials file, without asking the Keychain", async () => {
		let asked = false;
		const token = await resolveClaudeToken(configDir(credentials({ accessToken: "from-file" })), NOW_MS, async () => {
			asked = true;
			return credentials({ accessToken: "from-keychain" });
		});
		expect(token).toBe("from-file");
		expect(asked).toBe(false);
	});

	it("falls back to the Keychain when there is no credentials file", async () => {
		let asked = 0;
		const token = await resolveClaudeToken(configDir(), NOW_MS, async () => {
			asked++;
			return credentials({ accessToken: "from-keychain" });
		});
		expect(token).toBe("from-keychain");
		expect(asked).toBe(1);
	});

	it("does not take a Keychain that gave no answer for one without credentials", async () => {
		const unanswered = async (): Promise<string | undefined> => {
			throw new Error("The Keychain did not answer");
		};
		await expect(resolveClaudeToken(configDir(), NOW_MS, unanswered)).rejects.toThrow("did not answer");
	});

	it("falls back to the Keychain when the file's token has expired", async () => {
		const where = configDir(credentials({ accessToken: "from-file", expiresAt: NOW_MS - 1 }));
		expect(await resolveClaudeToken(where, NOW_MS, async () => credentials({ accessToken: "from-keychain" }))).toBe("from-keychain");
	});

	it("finds no token when the Keychain has none, or only an expired one", async () => {
		expect(await resolveClaudeToken(configDir(), NOW_MS, async () => undefined)).toBeUndefined();
		expect(
			await resolveClaudeToken(configDir(), NOW_MS, async () => credentials({ accessToken: "old", expiresAt: NOW_MS - 1 })),
		).toBeUndefined();
	});

	it("leaves the credentials file as it found it", async () => {
		const content = credentials({ accessToken: "from-file", expiresAt: NOW_MS - 1 });
		const where = configDir(content);
		await resolveClaudeToken(where, NOW_MS, async () => undefined);
		expect(readFileSync(join(where, ".credentials.json"), "utf8")).toBe(content);
		expect(readdirSync(where)).toEqual([".credentials.json"]);
	});
});

describe("parseClaudeUsage", () => {
	it("reads the 5-hour and the weekly window", () => {
		const body = JSON.stringify({
			five_hour: { utilization: 12.4, resets_at: "2030-01-01T05:00:00Z" },
			seven_day: { utilization: 39, resets_at: "2030-01-08T00:00:00+00:00" },
			extra_usage: { is_enabled: false },
		});
		expect(parseClaudeUsage(body)).toEqual([
			{ label: "5h", utilization: 12, resetsAt: Date.UTC(2030, 0, 1, 5) / 1000, windowSecs: 5 * HOUR },
			{ label: "wk", utilization: 39, resetsAt: Date.UTC(2030, 0, 8) / 1000, windowSecs: WEEK },
		]);
	});

	it("does with one of the two windows, and without a reset time", () => {
		expect(parseClaudeUsage(`{"five_hour": {"utilization": 100, "resets_at": null}}`)).toEqual([
			{ label: "5h", utilization: 100, resetsAt: undefined, windowSecs: 5 * HOUR },
		]);
		expect(parseClaudeUsage(`{"seven_day": {"utilization": 3, "resets_at": "next week"}}`)).toEqual([
			{ label: "wk", utilization: 3, resetsAt: undefined, windowSecs: WEEK },
		]);
	});

	it.each(["5", "2030-01-08", "2030-01-08T00:00:00", "Tue, 08 Jan 2030 00:00:00 GMT", "", 1893456000])(
		"does not take %j for a reset time",
		(resetsAt) => {
			const body = JSON.stringify({ seven_day: { utilization: 3, resets_at: resetsAt } });
			expect(parseClaudeUsage(body)?.[0].resetsAt).toBeUndefined();
		},
	);

	it("reads a reset time with a fraction of a second or an offset", () => {
		const at = (resetsAt: string): number | undefined =>
			parseClaudeUsage(JSON.stringify({ seven_day: { utilization: 3, resets_at: resetsAt } }))?.[0].resetsAt;
		expect(at("2030-01-08T00:00:00.123456Z")).toBe(Date.UTC(2030, 0, 8) / 1000);
		expect(at("2030-01-08T01:00:00+01:00")).toBe(Date.UTC(2030, 0, 8) / 1000);
	});

	it("keeps the percentage between 0 and 100", () => {
		const windows = parseClaudeUsage(`{"five_hour": {"utilization": 250}, "seven_day": {"utilization": -10}}`);
		expect(windows?.map((window) => window.utilization)).toEqual([100, 0]);
	});

	it("adds a weekly window for each limit that applies to one model, whether or not it is the one that binds", () => {
		const body = JSON.stringify({
			five_hour: { utilization: 5 },
			seven_day: { utilization: 39 },
			limits: [
				{ kind: "session", group: "session", percent: 5, is_active: false, scope: null },
				{ kind: "weekly_all", group: "weekly", percent: 39, is_active: false, scope: null },
				{
					kind: "weekly_scoped",
					group: "weekly",
					percent: 59,
					resets_at: "2030-01-08T00:00:00Z",
					is_active: true,
					scope: { model: { id: null, display_name: "Fable" }, surface: null },
				},
				{ kind: "weekly_scoped", percent: 7.6, is_active: false, scope: { model: { display_name: "Opus" } } },
			],
		});
		expect(parseClaudeUsage(body)?.slice(2)).toEqual([
			{ label: "Fable", utilization: 59, resetsAt: Date.UTC(2030, 0, 8) / 1000, windowSecs: WEEK },
			{ label: "Opus", utilization: 8, resetsAt: undefined, windowSecs: WEEK },
		]);
	});

	it("skips a limit for one model that names no model or no percentage", () => {
		const body = JSON.stringify({
			seven_day: { utilization: 39 },
			limits: [
				{ kind: "weekly_scoped", percent: 42, scope: { model: { id: null, display_name: "" } } },
				{ kind: "weekly_scoped", percent: 42, scope: null },
				{ kind: "weekly_scoped", scope: { model: { display_name: "Fable" } } },
				"nonsense",
			],
		});
		expect(parseClaudeUsage(body)).toHaveLength(1);
		expect(parseClaudeUsage(`{"seven_day": {"utilization": 39}, "limits": "none"}`)).toHaveLength(1);
	});

	it.each([
		["text that is not JSON", "<html>"],
		["JSON that is not an object", "[]"],
		["an answer without either window", `{"extra_usage": {"is_enabled": true}}`],
		["windows without a percentage", `{"five_hour": {}, "seven_day": {"utilization": "39"}}`],
		["limits for one model alone", `{"limits": [{"kind": "weekly_scoped", "percent": 5, "scope": {"model": {"display_name": "Fable"}}}]}`],
	])("finds no usage in %s", (_what, body) => {
		expect(parseClaudeUsage(body)).toBeUndefined();
	});
});
