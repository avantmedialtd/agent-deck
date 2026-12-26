import { type ClientRequest, request as httpRequest } from "node:http";
import { request as httpsRequest } from "node:https";

import type { FetchResult, UsageWindow } from "./types";

/** Largest answer that is read, in bytes. A usage answer is a few kilobytes. */
const MAX_BODY_BYTES = 1024 * 1024;

/** What a provider answered. */
export type Reply = {
	status: number;

	/** The `Retry-After` header as it was sent. */
	retryAfter?: string;

	/** The body of a successful answer; `undefined` for any other status, and for a body too large to read. */
	body?: string;
};

/**
 * Sends a GET request, and never rejects.
 *
 * The request carries credentials, so it goes to the address it was given and nowhere else: a redirect is not
 * followed but returned as the answer it is, and proxy settings in the environment are not looked at. The
 * connection is the request's own, closed with it, and never keeps the process alive by itself.
 * @param url Where to send the request.
 * @param headers Headers to send.
 * @param timeoutMs Time limit for the whole exchange, in milliseconds.
 * @returns The answer, or `undefined` when there was none in time.
 */
export function get(url: URL, headers: Record<string, string>, timeoutMs: number): Promise<Reply | undefined> {
	return new Promise((resolve) => {
		let request: ClientRequest;
		try {
			request = (url.protocol === "https:" ? httpsRequest : httpRequest)(url, {
				method: "GET",
				agent: false,
				// Whatever the environment says about certificates: the credentials go to the real provider only.
				rejectUnauthorized: true,
				headers,
				signal: AbortSignal.timeout(timeoutMs),
			});
		} catch {
			// A header that cannot be sent, such as a token with a line break in it.
			resolve(undefined);
			return;
		}

		request.on("socket", (socket) => {
			socket.unref();
			socket.once("connect", () => socket.unref());
		});
		request.on("response", (response) => {
			const status = response.statusCode ?? 0;
			const header = response.headers["retry-after"];
			const reply: Reply = { status, retryAfter: Array.isArray(header) ? header[0] : header };
			if (status < 200 || status > 299) {
				response.resume();
				resolve(reply);
				return;
			}

			const chunks: Buffer[] = [];
			let size = 0;
			response.on("data", (chunk: Buffer) => {
				size += chunk.length;
				if (size > MAX_BODY_BYTES) {
					response.destroy();
					resolve(reply);
				} else {
					chunks.push(chunk);
				}
			});
			response.on("end", () => resolve({ ...reply, body: Buffer.concat(chunks).toString("utf8") }));
			// Cut off, or out of time: as good as no answer.
			response.on("error", () => resolve(undefined));
		});
		request.on("error", () => resolve(undefined));
		// An answer that is neither a response nor an error would otherwise leave the caller waiting for good. Does
		// nothing once the promise has settled.
		request.on("close", () => resolve(undefined));
		request.end();
	});
}

/**
 * Reads the number of seconds out of a `Retry-After` header.
 * @param header The header as it was sent.
 * @returns The seconds, or `undefined` when the header is missing or is not a whole number of them.
 */
function retryAfterSecs(header: string | undefined): number | undefined {
	return header !== undefined && /^\s*\d+\s*$/.test(header) ? Number.parseInt(header, 10) : undefined;
}

/**
 * Works out what an answer means for a usage key.
 * @param reply The answer, or `undefined` when there was none.
 * @param parse Reads the windows out of a successful answer's body; `undefined` when it holds none.
 * @returns The outcome.
 */
export function readReply(reply: Reply | undefined, parse: (body: string) => UsageWindow[] | undefined): FetchResult {
	if (reply === undefined) {
		return { kind: "transient" };
	}

	const { status, body } = reply;
	if (status >= 200 && status <= 299) {
		const windows = body === undefined ? undefined : parse(body);
		return windows === undefined ? { kind: "unavailable" } : { kind: "ok", windows };
	}

	if (status === 401) {
		return { kind: "unauthenticated" };
	}

	if (status === 429) {
		return { kind: "rateLimited", retryAfterSecs: retryAfterSecs(reply.retryAfter) };
	}

	// A redirect, a refusal, a server in trouble: the earlier reading stays for as long as there is one.
	return { kind: "transient" };
}

/**
 * Reads a value as a JSON object.
 * @param value Value to read.
 * @returns The object, or `undefined` when the value is not one.
 */
export function object(value: unknown): Record<string, unknown> | undefined {
	return value !== null && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : undefined;
}

/**
 * Parses a JSON object.
 * @param content Text to parse.
 * @returns The object, or `undefined` when the text is not JSON or not an object.
 */
export function parseObject(content: string): Record<string, unknown> | undefined {
	try {
		return object(JSON.parse(content));
	} catch {
		return undefined;
	}
}

/**
 * Reads a value as a percentage.
 * @param value Value to read.
 * @returns A whole number from 0 to 100, or `undefined` when the value is not a number.
 */
export function percentage(value: unknown): number | undefined {
	return typeof value === "number" && Number.isFinite(value) ? Math.min(100, Math.max(0, Math.round(value))) : undefined;
}
