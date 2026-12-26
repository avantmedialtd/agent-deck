import { readFile } from "node:fs/promises";
import { join } from "node:path";

import { get, object, parseObject, percentage, readReply } from "./http";
import type { UsageRequest, UsageSource, UsageWindow } from "./types";

/**
 * Where the Codex CLI's own `/status` screen reads from. Fixed here, so that the token can reach this address and
 * no other. The endpoint is not documented, so what it answers is read without expecting any of it.
 */
const USAGE_URL = new URL("https://chatgpt.com/backend-api/wham/usage");

/** Name of the claim under which OpenAI's tokens keep what they say about the ChatGPT account. */
const AUTH_CLAIMS = "https://api.openai.com/auth";

const FIVE_HOURS = 5 * 3600;
const DAY = 86_400;
const WEEK = 7 * DAY;

/** What the Codex CLI is signed in with. */
export type CodexCredentials = {
	accessToken: string;

	/** The ChatGPT account the token is used for, when the sign-in names one. */
	accountId?: string;
};

/**
 * Locates the Codex CLI's home directory.
 * @param home The user's home directory.
 * @param env Environment variables.
 * @returns `CODEX_HOME` when it is set, `~/.codex` otherwise.
 */
export function codexHome(home: string, env: NodeJS.ProcessEnv = process.env): string {
	const configured = env.CODEX_HOME;
	return configured !== undefined && configured !== "" ? configured : join(home, ".codex");
}

/**
 * Decodes the claims of a JSON Web Token without verifying its signature: the plugin reads the user's own token,
 * it does not decide whether to trust one.
 * @param token The token.
 * @returns The claims, or `undefined` when the token is not a JWT.
 */
function claims(token: string): Record<string, unknown> | undefined {
	const payload = token.split(".")[1];
	return payload === undefined ? undefined : parseObject(Buffer.from(payload, "base64url").toString("utf8"));
}

/**
 * Reads a value as a non-empty string.
 * @param value Value to read.
 * @returns The string, or `undefined`.
 */
function text(value: unknown): string | undefined {
	return typeof value === "string" && value !== "" ? value : undefined;
}

/**
 * Reads the Codex CLI's sign-in out of its `auth.json`.
 * @param content Content of the file.
 * @param nowSecs The current time, in epoch seconds.
 * @returns The credentials, or `undefined` when the file holds no sign-in with ChatGPT (an API key alone is not
 * one) or the access token has expired. Only an expiry the token states is held against it. The account comes from
 * the file, or failing that from the identity token; the credentials are usable without one.
 */
export function credentialsFromAuthJson(content: string, nowSecs: number): CodexCredentials | undefined {
	const tokens = object(parseObject(content)?.tokens);
	const accessToken = text(tokens?.access_token);
	if (accessToken === undefined) {
		return undefined;
	}

	const expires = claims(accessToken)?.exp;
	if (typeof expires === "number" && expires <= nowSecs) {
		return undefined;
	}

	const idToken = text(tokens?.id_token);
	const accountId = text(tokens?.account_id) ?? (idToken === undefined ? undefined : accountClaim(idToken));
	return { accessToken, accountId };
}

/**
 * Reads the ChatGPT account out of an identity token.
 * @param idToken The token.
 * @returns The account id, or `undefined` when the token names none. The Codex CLI's tokens keep it among the
 * claims under {@link AUTH_CLAIMS}; a claim at the top is accepted as well.
 */
function accountClaim(idToken: string): string | undefined {
	const all = claims(idToken);
	return text(object(all?.[AUTH_CLAIMS])?.chatgpt_account_id) ?? text(all?.chatgpt_account_id);
}

/**
 * Names a window after its length, in the words the Claude key uses where they apply.
 * @param windowSecs Length of the window in seconds.
 * @returns `wk` for about a week and `5h` for about five hours; otherwise the length in hours up to a day, and in
 * days beyond. The provider's lengths need not be exact, hence "about".
 */
export function windowLabel(windowSecs: number): string {
	if (Math.abs(windowSecs - WEEK) <= 3600) {
		return "wk";
	}

	if (Math.abs(windowSecs - FIVE_HOURS) <= 600) {
		return "5h";
	}

	return windowSecs <= DAY ? `${Math.max(1, Math.round(windowSecs / 3600))}h` : `${Math.max(1, Math.round(windowSecs / DAY))}d`;
}

/**
 * Reads a value as a count of seconds.
 * @param value Value to read.
 * @returns The value, or `undefined` when it is not a whole number that is zero or more.
 */
function seconds(value: unknown): number | undefined {
	return typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? value : undefined;
}

/**
 * Reads the usage windows out of the endpoint's answer: `rate_limit.primary_window` and `.secondary_window`.
 *
 * Unlike Claude's, these windows state their own length, which the time axis is then drawn from. A window that
 * does not is taken to be the usual one: five hours for the primary, a week for the secondary.
 * @param body The answer.
 * @returns The windows, or `undefined` when the answer holds neither.
 */
export function parseChatGptUsage(body: string): UsageWindow[] | undefined {
	const rateLimit = object(parseObject(body)?.rate_limit);
	const windows: UsageWindow[] = [];

	for (const [key, usualSecs] of [
		["primary_window", FIVE_HOURS],
		["secondary_window", WEEK],
	] as const) {
		const window = object(rateLimit?.[key]);
		const utilization = percentage(window?.used_percent);
		if (utilization !== undefined) {
			const windowSecs = Math.max(1, seconds(window?.limit_window_seconds) ?? usualSecs);
			windows.push({ label: windowLabel(windowSecs), utilization, resetsAt: seconds(window?.reset_at), windowSecs });
		}
	}

	return windows.length === 0 ? undefined : windows;
}

/** Options of {@link chatGptUsage}. */
export type ChatGptUsageOptions = {
	/** The user's home directory. */
	home: string;

	/** How the plugin names itself to the endpoint. */
	userAgent: string;

	/** Time limit of the request, in milliseconds. */
	timeoutMs: number;
};

/**
 * Builds the request for ChatGPT's usage.
 * @param credentials What the Codex CLI is signed in with.
 * @param userAgent How the plugin names itself to the endpoint.
 * @returns Where to send it, and with which headers.
 */
export function chatGptUsageRequest(credentials: CodexCredentials, userAgent: string): UsageRequest {
	const headers: Record<string, string> = {
		Authorization: `Bearer ${credentials.accessToken}`,
		Accept: "application/json",
		"User-Agent": userAgent,
	};
	// The Codex CLI itself leaves the header out when it knows no account.
	if (credentials.accountId !== undefined) {
		headers["ChatGPT-Account-Id"] = credentials.accountId;
	}

	return { url: USAGE_URL, headers };
}

/**
 * Builds the reader of ChatGPT's usage: that of the account the Codex CLI is signed in with on this Mac.
 *
 * `auth.json` is only ever read, so the Codex CLI's session cannot be disturbed. The token and the account id are
 * sent to ChatGPT's usage endpoint and nowhere else, and are never logged.
 * @param options Where to look and how to ask.
 * @returns The reader.
 */
export function chatGptUsage(options: ChatGptUsageOptions): UsageSource {
	return async () => {
		let credentials: CodexCredentials | undefined;
		try {
			const content = await readFile(join(codexHome(options.home), "auth.json"), "utf8");
			credentials = credentialsFromAuthJson(content, Math.floor(Date.now() / 1000));
		} catch {
			// No such file: the Codex CLI is not signed in, or keeps its credentials elsewhere.
		}

		if (credentials === undefined) {
			return undefined;
		}

		const { url, headers } = chatGptUsageRequest(credentials, options.userAgent);
		return readReply(await get(url, headers, options.timeoutMs), parseChatGptUsage);
	};
}
