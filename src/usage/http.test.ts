import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it } from "vitest";

import { get, parseObject, percentage, readReply } from "./http";
import type { UsageWindow } from "./types";

const WINDOWS: UsageWindow[] = [{ label: "5h", utilization: 40, windowSecs: 18_000 }];

describe("get", () => {
	let server: Server | undefined;

	afterEach(() => {
		server?.closeAllConnections();
		server?.close();
		server = undefined;
	});

	/** Starts a server on this machine that answers with `handler`, and returns its address. */
	async function serve(handler: (request: IncomingMessage, response: ServerResponse) => void): Promise<URL> {
		const started = (server = createServer(handler));
		await new Promise<void>((resolve) => started.listen(0, "127.0.0.1", resolve));
		return new URL(`http://127.0.0.1:${(started.address() as AddressInfo).port}/usage`);
	}

	it("sends the headers it was given and returns a successful answer's body", async () => {
		let seen: IncomingMessage | undefined;
		const url = await serve((request, response) => {
			seen = request;
			response.end(`{"ok":true}`);
		});

		expect(await get(url, { Authorization: "Bearer secret", "User-Agent": "agent-deck/test" }, 2_000)).toEqual({
			status: 200,
			retryAfter: undefined,
			body: `{"ok":true}`,
		});
		expect(seen?.method).toBe("GET");
		expect(seen?.url).toBe("/usage");
		expect(seen?.headers.authorization).toBe("Bearer secret");
		expect(seen?.headers["user-agent"]).toBe("agent-deck/test");
	});

	it("returns the status and the Retry-After header of an answer that is not a success, without its body", async () => {
		const url = await serve((_request, response) => {
			response.writeHead(429, { "Retry-After": "120" }).end("slow down");
		});
		expect(await get(url, {}, 2_000)).toEqual({ status: 429, retryAfter: "120" });
	});

	it("does not follow a redirect, so that the credentials go to one address only", async () => {
		let requests = 0;
		const url = await serve((request, response) => {
			requests++;
			response.writeHead(302, { Location: "/elsewhere" }).end();
		});
		expect((await get(url, { Authorization: "Bearer secret" }, 2_000))?.status).toBe(302);
		expect(requests).toBe(1);
	});

	it("gives up on an answer that is too large", async () => {
		const url = await serve((_request, response) => {
			response.end("x".repeat(2 * 1024 * 1024));
		});
		expect(await get(url, {}, 2_000)).toEqual({ status: 200, retryAfter: undefined });
	});

	it("has no answer when the server does not reply in time", async () => {
		const url = await serve(() => {
			// Never answers.
		});
		expect(await get(url, {}, 100)).toBeUndefined();
	});

	it("has no answer when the body does not arrive in time", async () => {
		const url = await serve((_request, response) => {
			response.writeHead(200, { "Content-Length": "100" });
			response.write("partial");
		});
		expect(await get(url, {}, 100)).toBeUndefined();
	});

	it("has no answer when the body is cut off", async () => {
		const url = await serve((_request, response) => {
			response.writeHead(200, { "Content-Length": "100" });
			response.write("partial", () => response.destroy());
		});
		expect(await get(url, {}, 2_000)).toBeUndefined();
	});

	it("has no answer when nothing listens at the address", async () => {
		const url = await serve(() => {});
		server?.close();
		expect(await get(url, {}, 2_000)).toBeUndefined();
	});

	it("has no answer, rather than an error, when a header cannot be sent", async () => {
		const url = await serve((_request, response) => response.end("{}"));
		expect(await get(url, { Authorization: "Bearer line\nbreak" }, 2_000)).toBeUndefined();
	});
});

describe("readReply", () => {
	const parse = (body: string): UsageWindow[] | undefined => (body === "usage" ? WINDOWS : undefined);

	it("reads the windows out of a successful answer", () => {
		expect(readReply({ status: 200, body: "usage" }, parse)).toEqual({ kind: "ok", windows: WINDOWS });
	});

	it("is unavailable when a successful answer holds no usage, or its body could not be read", () => {
		expect(readReply({ status: 200, body: "something else" }, parse)).toEqual({ kind: "unavailable" });
		expect(readReply({ status: 200 }, parse)).toEqual({ kind: "unavailable" });
	});

	it("is unauthenticated when the credentials are refused", () => {
		expect(readReply({ status: 401 }, parse)).toEqual({ kind: "unauthenticated" });
	});

	it("passes on for how long a rate limit asks to be left alone", () => {
		expect(readReply({ status: 429, retryAfter: "120" }, parse)).toEqual({ kind: "rateLimited", retryAfterSecs: 120 });
		expect(readReply({ status: 429, retryAfter: " 30 " }, parse)).toEqual({ kind: "rateLimited", retryAfterSecs: 30 });
	});

	it.each([undefined, "", "soon", "-5", "1.5", "Wed, 21 Oct 2026 07:28:00 GMT"])("leaves the wait to the caller for a Retry-After of %j", (retryAfter) => {
		expect(readReply({ status: 429, retryAfter }, parse)).toEqual({ kind: "rateLimited", retryAfterSecs: undefined });
	});

	it.each([301, 302, 403, 404, 500, 503])("takes a %i for a passing failure", (status) => {
		expect(readReply({ status, body: "usage" }, parse)).toEqual({ kind: "transient" });
	});

	it("takes no answer at all for a passing failure", () => {
		expect(readReply(undefined, parse)).toEqual({ kind: "transient" });
	});
});

describe("parseObject", () => {
	it("parses a JSON object, and nothing else", () => {
		expect(parseObject(`{"a":1}`)).toEqual({ a: 1 });
		for (const content of ["", "not json", "[]", "null", "7", `"text"`]) {
			expect(parseObject(content)).toBeUndefined();
		}
	});
});

describe("percentage", () => {
	it("rounds to a whole number between 0 and 100", () => {
		expect(percentage(62.4)).toBe(62);
		expect(percentage(62.5)).toBe(63);
		expect(percentage(250)).toBe(100);
		expect(percentage(-10)).toBe(0);
	});

	it("does not take anything but a number", () => {
		for (const value of ["50", null, undefined, Number.NaN, Number.POSITIVE_INFINITY, {}]) {
			expect(percentage(value)).toBeUndefined();
		}
	});
});
