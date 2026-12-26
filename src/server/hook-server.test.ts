import { mkdirSync, mkdtempSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { request } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { HookServer, type HookRequest, prepareSocketPath } from "./hook-server";

const EVENT_PATH = "/plugin/event";
const STATE_PATH = "/plugin/state";
const quiet = { debug() {}, info() {}, warn() {}, error() {} };

let root: string;
let socketPath: string;

beforeEach(() => {
	// Socket paths are limited to about a hundred characters, so keep the directory short.
	root = mkdtempSync(join(tmpdir(), "cad-"));
	socketPath = join(root, "run", "hook.sock");
});

afterEach(() => {
	rmSync(root, { recursive: true, force: true });
});

/** Sends a request over the socket. */
function send(method: string, path: string, body?: string, headers: Record<string, string> = {}) {
	return new Promise<{ status: number; body: string }>((resolve, reject) => {
		// No connection reuse: each request must reach whichever server owns the path right now.
		const req = request({ socketPath, method, path, headers, agent: false }, (res) => {
			let data = "";
			res.on("data", (chunk) => (data += chunk));
			res.on("end", () => resolve({ status: res.statusCode ?? 0, body: data }));
		});
		req.on("error", reject);
		req.end(body);
	});
}

/** Starts a server and waits until it accepts connections. */
async function startServer(received: HookRequest[]): Promise<HookServer> {
	const server = new HookServer({
		socketPath,
		eventPath: EVENT_PATH,
		statePath: STATE_PATH,
		pidHeader: "x-claude-pid",
		onEvent: (hookRequest) => {
			received.push(hookRequest);
		},
		getState: () => ({ counts: { running: received.length } }),
		log: quiet,
	});
	server.start();
	for (let attempt = 0; attempt < 100; attempt++) {
		try {
			await send("GET", STATE_PATH);
			return server;
		} catch {
			await new Promise((resolve) => setTimeout(resolve, 10));
		}
	}

	throw new Error("server did not start");
}

describe("prepareSocketPath", () => {
	it("creates the directory for the user alone", () => {
		prepareSocketPath(socketPath);
		expect(statSync(join(root, "run")).mode & 0o777).toBe(0o700);
	});

	it("closes a directory that was open to others", () => {
		mkdirSync(join(root, "run"), { mode: 0o755 });
		prepareSocketPath(socketPath);
		expect(statSync(join(root, "run")).mode & 0o777).toBe(0o700);
	});

	it("refuses a link in place of the directory", () => {
		mkdirSync(join(root, "elsewhere"));
		symlinkSync(join(root, "elsewhere"), join(root, "run"));
		expect(() => prepareSocketPath(socketPath)).toThrow(/not a directory owned by the current user/);
	});

	it("refuses to remove something that is not a socket", () => {
		mkdirSync(join(root, "run"));
		writeFileSync(socketPath, "not a socket");
		expect(() => prepareSocketPath(socketPath)).toThrow(/not a socket/);
		expect(statSync(socketPath).isFile()).toBe(true);
	});
});

describe("HookServer", () => {
	it("listens on a socket only the user can use, and replaces one left behind", async () => {
		const first = await startServer([]);
		expect(statSync(socketPath).isSocket()).toBe(true);
		expect(statSync(socketPath).mode & 0o777).toBe(0o600);

		// A second instance, as after a plugin restart that did not clean up, takes the path over.
		const received: HookRequest[] = [];
		const second = await startServer(received);
		await send("POST", EVENT_PATH, JSON.stringify({ hook_event_name: "Stop", session_id: "s1" }));
		expect(received).toHaveLength(1);

		await second.stop();
		await first.stop();
	});

	it("hands events to the handler with the reported pid, and answers with an empty 200", async () => {
		const received: HookRequest[] = [];
		const server = await startServer(received);

		const response = await send("POST", EVENT_PATH, JSON.stringify({ hook_event_name: "Stop", session_id: "s1" }), {
			"x-claude-pid": "4242",
		});
		expect(response).toEqual({ status: 200, body: "" });
		expect(received).toEqual([{ event: { hook_event_name: "Stop", session_id: "s1" }, reportedPid: 4242 }]);

		await send("POST", EVENT_PATH, JSON.stringify({ hook_event_name: "Stop", session_id: "s1" }), { "x-claude-pid": "abc" });
		expect(received[1].reportedPid).toBeUndefined();
		await server.stop();
	});

	it("ignores bodies that are not hook payloads, still with a 200", async () => {
		const received: HookRequest[] = [];
		const server = await startServer(received);

		for (const body of ["nope", "[]", "{}", JSON.stringify({ session_id: "s1" }), ""]) {
			expect((await send("POST", EVENT_PATH, body)).status).toBe(200);
		}
		expect(received).toEqual([]);
		await server.stop();
	});

	it("survives a handler that throws", async () => {
		const server = new HookServer({
			socketPath,
			eventPath: EVENT_PATH,
			statePath: STATE_PATH,
			pidHeader: "x-claude-pid",
			onEvent: () => {
				throw new Error("broken handler");
			},
			getState: () => ({}),
			log: quiet,
		});
		server.start();
		await new Promise((resolve) => setTimeout(resolve, 100));

		const body = JSON.stringify({ hook_event_name: "Stop", session_id: "s1" });
		expect((await send("POST", EVENT_PATH, body)).status).toBe(200);
		expect((await send("POST", EVENT_PATH, body)).status).toBe(200);
		await server.stop();
	});

	it("serves the state, and nothing else", async () => {
		const server = await startServer([]);
		expect(JSON.parse((await send("GET", STATE_PATH)).body)).toEqual({ counts: { running: 0 } });
		expect((await send("GET", EVENT_PATH)).status).toBe(404);
		expect((await send("POST", "/other", "{}")).status).toBe(404);
		await server.stop();
	});
});
