import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { type AddressInfo, createServer as createTcpServer, type Socket } from "node:net";
import { afterEach, describe, expect, it } from "vitest";

import { DEFAULT_PORT, events, invoke, parseSettings, settingsPath, SpecForgeError, webUiUrl } from "./service";

let server: Server | undefined;

afterEach(async () => {
	server?.closeAllConnections();
	await new Promise<void>((resolve) => (server ? server.close(() => resolve()) : resolve()));
	server = undefined;
});

/** Starts a server on a free port of the loopback interface, and returns the port. */
async function serve(handler: (req: IncomingMessage, res: ServerResponse, body: string) => void): Promise<number> {
	server = createServer((req, res) => {
		let body = "";
		req.setEncoding("utf8");
		req.on("data", (chunk: string) => (body += chunk));
		req.on("end", () => handler(req, res, body));
	});
	const listening = server;
	await new Promise<void>((resolve) => listening.listen(0, "127.0.0.1", resolve));
	return (listening.address() as AddressInfo).port;
}

/** Finds a port of the loopback interface nothing listens on. */
async function unusedPort(): Promise<number> {
	const port = await serve(() => {});
	await new Promise<void>((resolve) => server?.close(() => resolve()));
	server = undefined;
	return port;
}

/** Resolves to the error a promise rejects with. */
async function failure(promise: Promise<unknown>): Promise<SpecForgeError> {
	try {
		await promise;
	} catch (error) {
		expect(error).toBeInstanceOf(SpecForgeError);
		return error as SpecForgeError;
	}

	throw new Error("Expected the promise to reject");
}

const NEVER = new AbortController().signal;

/**
 * Runs a request against a program that answers whatever it is sent with fixed bytes, and then hangs up.
 * @param answer What the program sends.
 * @param request Makes the request, given the port.
 * @returns What the request came to.
 */
async function answering<T>(answer: string | Buffer, request: (port: number) => Promise<T>): Promise<T> {
	const raw = createTcpServer((socket: Socket) => {
		socket.on("error", () => {});
		socket.once("data", () => socket.end(answer));
	});
	await new Promise<void>((resolve) => raw.listen(0, "127.0.0.1", resolve));
	try {
		return await request((raw.address() as AddressInfo).port);
	} finally {
		await new Promise((resolve) => raw.close(resolve));
	}
}

describe("settingsPath", () => {
	it("is the settings file in the directory SpecForge's programs share, named after the app's bundle id", () => {
		expect(settingsPath("/Users/ada", "com.avantmedia.specforge")).toBe(
			"/Users/ada/Library/Application Support/com.avantmedia.specforge/settings.json",
		);
	});
});

describe("parseSettings", () => {
	it("reads the port the desktop app serves on, and whether it serves", () => {
		const content = JSON.stringify({ notificationsEnabled: true, web: { enabled: true, port: 4444, tailscale: { enabled: false } } });
		expect(parseSettings(content)).toEqual({ port: 4444, enabled: true });
		expect(parseSettings(JSON.stringify({ web: { enabled: false, port: 4444 } }))).toEqual({ port: 4444, enabled: false });
	});

	it("reads settings without the block as SpecForge does: not serving, on the default port", () => {
		expect(parseSettings(JSON.stringify({ notificationsEnabled: true }))).toEqual({ port: DEFAULT_PORT, enabled: false });
		expect(parseSettings(JSON.stringify({ web: { port: 4444 } }))).toEqual({ port: 4444, enabled: false });
		expect(parseSettings(JSON.stringify({ web: { enabled: "yes" } }))).toEqual({ port: DEFAULT_PORT, enabled: false });
	});

	it.each([0, -1, 65_536, 4317.5, "4444", null])("falls back to the default port when the settings name %j", (port) => {
		expect(parseSettings(JSON.stringify({ web: { enabled: true, port } }))).toEqual({ port: DEFAULT_PORT, enabled: true });
	});

	it.each([undefined, "", "not json", "[]", "null", "4317"])(
		"says nothing about whether the app serves when there are no settings to read (%j)",
		(content) => {
			expect(parseSettings(content)).toEqual({ port: DEFAULT_PORT });
		},
	);
});

describe("webUiUrl", () => {
	it("is on the loopback address, where the server listens", () => {
		expect(webUiUrl(4317)).toBe("http://127.0.0.1:4317/");
	});
});

describe("events", () => {
	it("opens the event stream as a client the server trusts: under a loopback host, and from no origin", async () => {
		const seen: IncomingMessage[] = [];
		const port = await serve((req, res) => {
			seen.push(req);
			res.writeHead(200, { "Content-Type": "text/event-stream" });
			res.end("event: cache-updated\ndata: null\n\n");
		});

		const response = await events(port, NEVER);
		let text = "";
		for await (const chunk of response as AsyncIterable<Buffer>) {
			text += chunk.toString("utf8");
		}

		expect(text).toBe("event: cache-updated\ndata: null\n\n");
		expect(seen).toHaveLength(1);
		expect(seen[0].method).toBe("GET");
		expect(seen[0].url).toBe("/api/events");
		expect(seen[0].headers.host).toBe(`127.0.0.1:${port}`);
		expect(seen[0].headers.accept).toBe("text/event-stream");
		expect(seen[0].headers.origin).toBeUndefined();
		expect(seen[0].headers.authorization).toBeUndefined();
		expect(seen[0].headers.cookie).toBeUndefined();
	});

	it.each([
		[404, "text/plain"],
		[403, "text/plain"],
		// What an unrelated web server answers for a path it does not know but serves a page for.
		[200, "text/html; charset=utf-8"],
		[200, undefined],
	])("takes an answer of %i %s for another program's", async (status, type) => {
		const port = await serve((_req, res) => {
			res.writeHead(status, type === undefined ? {} : { "Content-Type": type });
			res.end("<html></html>");
		});

		const error = await failure(events(port, NEVER));
		expect(error.message).toBe("another program answers at its address");
		expect(error.code).toBeUndefined();
	});

	it("takes an answer that is not HTTP for another program's, as a gRPC server's is", async () => {
		// What an OpenTelemetry collector on this port sends first: an HTTP/2 SETTINGS frame.
		const error = await failure(answering(Buffer.from([0, 0, 0, 4, 0, 0, 0, 0, 0]), (port) => events(port, NEVER)));
		expect(error.message).toBe("another program answers at its address");
	});

	it("does not wait for good on a connection that closes without a response", async () => {
		// A protocol upgrade nobody asked for: Node reports it neither as a response nor as an error.
		const upgrade = "HTTP/1.1 101 Switching Protocols\r\nConnection: Upgrade\r\nUpgrade: websocket\r\n\r\n";
		const error = await failure(answering(upgrade, (port) => events(port, AbortSignal.timeout(2_000))));
		expect(error.message).toBe("it closed the connection without an answer");
	});

	it("tells nothing listening apart from every other failure", async () => {
		const error = await failure(events(await unusedPort(), NEVER));
		expect(error.code).toBe("refused");
		expect(error.message).toBe("it is not running");
	});

	it("gives up when told to", async () => {
		const port = await serve(() => {});
		const controller = new AbortController();
		const pending = failure(events(port, controller.signal));
		controller.abort();
		expect((await pending).message).toBe("the request was cancelled");
	});
});

describe("invoke", () => {
	it("asks for a command the way SpecForge's own web UI does, and returns the answer", async () => {
		const seen: { req: IncomingMessage; body: string }[] = [];
		const port = await serve((req, res, body) => {
			seen.push({ req, body });
			res.writeHead(200, { "Content-Type": "application/json" });
			res.end("4");
		});

		expect(await invoke(port, "get_active_count", NEVER)).toBe(4);
		expect(seen).toHaveLength(1);
		expect(seen[0].req.method).toBe("POST");
		expect(seen[0].req.url).toBe("/api/invoke");
		expect(seen[0].req.headers.host).toBe(`127.0.0.1:${port}`);
		expect(seen[0].req.headers["content-type"]).toBe("application/json");
		expect(seen[0].req.headers.origin).toBeUndefined();
		expect(JSON.parse(seen[0].body)).toEqual({ command: "get_active_count" });
	});

	it("returns an answer of any shape as it is", async () => {
		const answer = { status: "ok", authored: [{ id: 1 }], reviewRequested: [] };
		const port = await serve((_req, res) => void res.writeHead(200).end(JSON.stringify(answer)));
		expect(await invoke(port, "get_github_pull_requests", NEVER)).toEqual(answer);
	});

	it("tells a command the server declines apart from every other failure", async () => {
		let status = 422;
		const port = await serve((_req, res) => void res.writeHead(status).end(JSON.stringify({ error: "unknown command: nope" })));

		const declined = await failure(invoke(port, "nope", NEVER));
		expect(declined.code).toBe("declined");
		expect(declined.message).toBe("it answered nope with status 422");

		status = 500;
		const failed = await failure(invoke(port, "nope", NEVER));
		expect(failed.code).toBeUndefined();
		expect(failed.message).toBe("it answered nope with status 500");
	});

	it("rejects an answer that is not JSON", async () => {
		const port = await serve((_req, res) => void res.writeHead(200).end("<html>"));
		expect((await failure(invoke(port, "get_active_count", NEVER))).message).toBe(
			"it answered get_active_count with something that could not be read",
		);
	});

	it("stops reading an answer that is larger than any it asks for", async () => {
		const port = await serve((_req, res) => void res.writeHead(200).end(`"${"x".repeat(9 * 1024 * 1024)}"`));
		expect((await failure(invoke(port, "get_dashboard", NEVER))).message).toBe("it answered get_dashboard with more than can be read");
	});

	it("gives up on a server that does not answer in time", async () => {
		const port = await serve(() => {});
		expect((await failure(invoke(port, "get_active_count", AbortSignal.timeout(30)))).message).toBe("it did not answer in time");
	});

	it("gives up on an answer that is not finished in time", async () => {
		const port = await serve((_req, res) => void res.writeHead(200).write("[1,"));
		expect((await failure(invoke(port, "get_active_count", AbortSignal.timeout(250)))).message).toBe(
			"it did not finish its answer to get_active_count in time",
		);
	});

	it("says that nothing listens", async () => {
		expect((await failure(invoke(await unusedPort(), "get_active_count", NEVER))).code).toBe("refused");
	});
});
