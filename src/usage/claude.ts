import { readFile } from "node:fs/promises";
import { join, resolve } from "node:path";

import { run } from "../sessions/processes";
import { get, object, parseObject, percentage, readReply } from "./http";
import type { UsageRequest, UsageSource, UsageWindow } from "./types";

/**
 * Where Claude Code's own `/usage` screen reads from. Fixed here, so that the token can reach this address and no
 * other. The endpoint is not documented, so what it answers is read without expecting any of it.
 */
const USAGE_URL = new URL("https://api.anthropic.com/api/oauth/usage");

/** Beta header Claude Code sends with the request. */
const OAUTH_BETA = "oauth-2025-04-20";

/** Name under which Claude Code keeps the credentials of the default account in the macOS Keychain. */
const KEYCHAIN_SERVICE = "Claude Code-credentials";

/**
 * Time limit for reading the Keychain, in milliseconds. It answers at once unless macOS has to ask the user, who
 * then gets this long to answer.
 */
const KEYCHAIN_TIMEOUT_MS = 30_000;

const FIVE_HOURS = 5 * 3600;
const WEEK = 7 * 86_400;

/** A date and a time with an offset, as RFC 3339 writes them. */
const RFC_3339 = /^\d{4}-\d{2}-\d{2}[Tt ]\d{2}:\d{2}:\d{2}(\.\d+)?([Zz]|[+-]\d{2}:\d{2})$/;

/**
 * Locates Claude Code's configuration directory.
 * @param home The user's home directory.
 * @param env Environment variables.
 * @returns `CLAUDE_CONFIG_DIR` when it is set, `~/.claude` otherwise.
 */
export function claudeConfigDir(home: string, env: NodeJS.ProcessEnv = process.env): string {
	const configured = env.CLAUDE_CONFIG_DIR;
	return configured !== undefined && configured !== "" ? configured : join(home, ".claude");
}

/**
 * Reads the access token out of Claude Code's credentials, as the credentials file and the Keychain item hold them.
 * @param content The credentials document.
 * @param nowMs The current time, in epoch milliseconds.
 * @returns The token, or `undefined` when there is none or it has expired. A token that names no expiry is taken
 * as it is.
 */
export function tokenFromCredentials(content: string, nowMs: number): string | undefined {
	const oauth = object(parseObject(content)?.claudeAiOauth);
	if (oauth === undefined) {
		return undefined;
	}

	const { accessToken, expiresAt } = oauth;
	if (typeof expiresAt === "number" && expiresAt <= nowMs) {
		return undefined;
	}

	return typeof accessToken === "string" && accessToken !== "" ? accessToken : undefined;
}

/**
 * Tells under which name Claude Code keeps an account's credentials in the macOS Keychain.
 * @param dir Claude Code's configuration directory.
 * @param home The user's home directory.
 * @returns The name of the item, or `undefined` for any directory but the default one: for those Claude Code
 * derives the name from the path, and the default account's item would be someone else's credentials.
 */
export function keychainService(dir: string, home: string): string | undefined {
	return resolve(dir) === resolve(home, ".claude") ? KEYCHAIN_SERVICE : undefined;
}

/**
 * Reads Claude Code's credentials from the macOS Keychain with the `security` tool, which only reads.
 * @param service Name of the Keychain item.
 * @returns The credentials document, or `undefined` when there is no such item.
 * @throws When the Keychain gave no answer in time, as when macOS asks the user and nobody answers: that is not
 * the same as having no credentials.
 */
async function credentialsFromKeychain(service: string): Promise<string | undefined> {
	const args = ["find-generic-password", "-s", service, "-w"];
	const { status, stdout } = await run("/usr/bin/security", args, KEYCHAIN_TIMEOUT_MS);
	if (status === undefined) {
		throw new Error("The Keychain did not answer");
	}

	return status === 0 ? stdout.trim() : undefined;
}

/**
 * Finds the access token of the account Claude Code is signed in with, without changing anything: the token is
 * never refreshed or written back, so reading it cannot sign the user out.
 * @param dir Claude Code's configuration directory.
 * @param nowMs The current time, in epoch milliseconds.
 * @param keychain Reads the account's credentials document from the Keychain; rejects when it cannot tell.
 * @returns The token from `.credentials.json` when that holds a usable one, else the one from the Keychain, else
 * `undefined`.
 */
export async function resolveClaudeToken(
	dir: string,
	nowMs: number,
	keychain: () => Promise<string | undefined>,
): Promise<string | undefined> {
	let fromFile: string | undefined;
	try {
		fromFile = tokenFromCredentials(await readFile(join(dir, ".credentials.json"), "utf8"), nowMs);
	} catch {
		// No such file, which is the usual case on macOS.
	}

	if (fromFile !== undefined) {
		return fromFile;
	}

	const stored = await keychain();
	return stored === undefined ? undefined : tokenFromCredentials(stored, nowMs);
}

/**
 * Reads when a window starts over.
 * @param value An RFC 3339 timestamp.
 * @returns Epoch seconds, or `undefined` when the value is not a timestamp.
 */
function resetTime(value: unknown): number | undefined {
	// `Date.parse` takes much more than a timestamp, and reads one without an offset as local time.
	const ms = typeof value === "string" && RFC_3339.test(value) ? Date.parse(value) : Number.NaN;
	return Number.isNaN(ms) ? undefined : Math.max(0, Math.floor(ms / 1000));
}

/**
 * Reads the usage windows out of the endpoint's answer.
 *
 * The 5-hour and the weekly window come from `five_hour` and `seven_day`. A weekly limit that applies to one model
 * comes from the entries of `limits` whose kind is `weekly_scoped`, and is named after the model. The other
 * entries of `limits` repeat the two windows above. An entry's `is_active` says which limit currently binds, not
 * whether it is worth showing, so it is not looked at.
 * @param body The answer.
 * @returns The windows, or `undefined` when the answer holds neither the 5-hour nor the weekly one.
 */
export function parseClaudeUsage(body: string): UsageWindow[] | undefined {
	const usage = parseObject(body);
	const windows: UsageWindow[] = [];

	for (const [key, label, windowSecs] of [
		["five_hour", "5h", FIVE_HOURS],
		["seven_day", "wk", WEEK],
	] as const) {
		const window = object(usage?.[key]);
		const utilization = percentage(window?.utilization);
		if (utilization !== undefined) {
			windows.push({ label, utilization, resetsAt: resetTime(window?.resets_at), windowSecs });
		}
	}

	if (windows.length === 0) {
		return undefined;
	}

	for (const entry of Array.isArray(usage?.limits) ? usage.limits : []) {
		const limit = object(entry);
		const model = object(object(limit?.scope)?.model)?.display_name;
		const utilization = percentage(limit?.percent);
		if (limit?.kind === "weekly_scoped" && typeof model === "string" && model !== "" && utilization !== undefined) {
			windows.push({ label: model, utilization, resetsAt: resetTime(limit.resets_at), windowSecs: WEEK });
		}
	}

	return windows;
}

/** Options of {@link claudeUsage}. */
export type ClaudeUsageOptions = {
	/** The user's home directory. */
	home: string;

	/** How the plugin names itself to the endpoint. */
	userAgent: string;

	/** Time limit of the request, in milliseconds. */
	timeoutMs: number;
};

/**
 * Builds the request for Claude's usage.
 * @param token The access token.
 * @param userAgent How the plugin names itself to the endpoint.
 * @returns Where to send it, and with which headers.
 */
export function claudeUsageRequest(token: string, userAgent: string): UsageRequest {
	return {
		url: USAGE_URL,
		headers: {
			Authorization: `Bearer ${token}`,
			"anthropic-beta": OAUTH_BETA,
			Accept: "application/json",
			"User-Agent": userAgent,
		},
	};
}

/**
 * Builds the reader of Claude's usage: that of the account Claude Code is signed in with on this Mac.
 *
 * The token is sent to Anthropic's usage endpoint and nowhere else, and is never logged.
 * @param options Where to look and how to ask.
 * @returns The reader.
 */
export function claudeUsage(options: ClaudeUsageOptions): UsageSource {
	return async () => {
		const dir = claudeConfigDir(options.home);
		const service = keychainService(dir, options.home);

		let token: string | undefined;
		try {
			token = await resolveClaudeToken(dir, Date.now(), async () =>
				service === undefined ? undefined : credentialsFromKeychain(service),
			);
		} catch {
			// Whether there are credentials could not be told, which says nothing against the last reading.
			return { kind: "transient" };
		}

		if (token === undefined) {
			return undefined;
		}

		const { url, headers } = claudeUsageRequest(token, options.userAgent);
		return readReply(await get(url, headers, options.timeoutMs), parseClaudeUsage);
	};
}
