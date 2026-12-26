import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { SessionStore } from "../sessions/session-store";
import { OpenCodeMonitor, type OpenCodeMonitorOptions } from "./opencode-monitor";
import { ServiceError } from "./service";

const PASSWORD = "correct horse";

/** A stand-in for OpenCode's background service: the event stream and the questions the monitor asks. */
class FakeService {
	/** What `GET /api/session/{id}` answers, by session id. */
	readonly sessions = new Map<string, { parentID?: string; directory: string }>();

	/** Sessions with a turn in progress. */
	readonly active = new Set<string>();

	/** Ids of the pending permission requests and forms, by session id. */
	readonly permissions = new Map<string, string[]>();
	readonly forms = new Map<string, string[]>();

	/** Paths of the requests that were let in, in order. */
	readonly requests: string[] = [];

	/** Number of requests that were turned away for want of the right password. */
	rejected = 0;

	/** Status to answer `GET /api/session/active` with. */
	activeStatus = 200;

	/** Sessions whose pending prompts the service fails to list. */
	readonly broken = new Set<string>();

	/** Whether a stream starts with the `server.connected` event, as the real one does. */
	greets = true;

	readonly #streams = new Set<ServerResponse>();
	readonly #server: Server;

	constructor() {
		this.#server = createServer((req, res) => this.#handle(req, res));
	}

	/** Starts listening on a free port of the loopback interface. */
	async start(): Promise<string> {
		await new Promise<void>((resolve) => this.#server.listen(0, "127.0.0.1", resolve));
		return `http://127.0.0.1:${(this.#server.address() as AddressInfo).port}`;
	}

	/** Stops listening and cuts every connection. */
	async stop(): Promise<void> {
		this.#server.closeAllConnections();
		await new Promise<void>((resolve) => this.#server.close(() => resolve()));
	}

	/** Number of open event streams. */
	get streams(): number {
		return this.#streams.size;
	}

	/** Sends an event on every open stream. */
	emit(type: string, data: Record<string, unknown>): void {
		for (const stream of this.#streams) {
			stream.write(`event: message\ndata: ${JSON.stringify({ id: "evt_1", type, data })}\n\n`);
		}
	}

	/** Sends text or bytes as they are on every open stream. */
	raw(text: string | Buffer): void {
		for (const stream of this.#streams) {
			stream.write(text);
		}
	}

	/** Cuts every open stream, as when the service restarts. */
	drop(): void {
		for (const stream of this.#streams) {
			stream.destroy();
		}
	}

	#handle(req: IncomingMessage, res: ServerResponse): void {
		const expected = `Basic ${Buffer.from(`opencode:${PASSWORD}`).toString("base64")}`;
		if (req.headers.authorization !== expected) {
			this.rejected++;
			res.writeHead(401, { "WWW-Authenticate": 'Basic realm="Secure Area"' }).end("{}");
			return;
		}

		const url = new URL(req.url ?? "", "http://service");
		this.requests.push(url.pathname + url.search);

		if (url.pathname === "/api/event") {
			res.writeHead(200, { "Content-Type": "text/event-stream" });
			this.#streams.add(res);
			res.on("close", () => this.#streams.delete(res));
			if (this.greets) {
				res.write(`data: ${JSON.stringify({ id: "evt_0", type: "server.connected", data: { stream: "1" } })}\n\n`);
			}
			return;
		}

		const json = (status: number, body: unknown): void => {
			res.writeHead(status, { "Content-Type": "application/json" }).end(JSON.stringify(body));
		};

		if (url.pathname === "/api/session/active") {
			const running = [...this.active].map((id) => [id, { type: "running" }]);
			return json(this.activeStatus, { data: Object.fromEntries(running) });
		}

		const [, id, list] = /^\/api\/session\/([^/]+)(?:\/(permission|form))?$/.exec(url.pathname) ?? [];
		if (list !== undefined) {
			if (this.broken.has(id)) {
				return json(500, { _tag: "InternalError" });
			}

			const ids = (list === "permission" ? this.permissions : this.forms).get(id) ?? [];
			return json(200, { data: ids.map((each) => ({ id: each, sessionID: id })) });
		}

		const session = this.sessions.get(id);
		if (session === undefined) {
			return json(404, { _tag: "SessionNotFoundError" });
		}

		const { parentID, directory } = session;
		json(200, { data: { id, parentID, location: { directory }, title: "Secret plans" } });
	}
}

let root: string;
let registrationPath: string;
let service: FakeService;
let serviceUrl: string;
let store: SessionStore;
let monitor: OpenCodeMonitor;
let logged: string[];

beforeEach(async () => {
	root = mkdtempSync(join(tmpdir(), "agent-deck-"));
	registrationPath = join(root, "service.json");
	service = new FakeService();
	serviceUrl = await service.start();
	register(serviceUrl);
	service.sessions.set("ses_root", { directory: "/work/project" });
	service.sessions.set("ses_child", { parentID: "ses_root", directory: "/work/project" });

	logged = [];
	store = new SessionStore();
	monitor = createMonitor();
});

afterEach(async () => {
	monitor.stop();
	await service.stop();
	rmSync(root, { recursive: true, force: true });
});

/** Builds a monitor of the store that logs into `logged`. */
function createMonitor(options: Partial<OpenCodeMonitorOptions> = {}): OpenCodeMonitor {
	const record = (...data: unknown[]): void => void logged.push(data.join(" "));
	return new OpenCodeMonitor(store, {
		registrationPath,
		retryMs: 20,
		silenceTimeoutMs: 2_000,
		requestTimeoutMs: 1_000,
		// Whether the registered process owns its port is a matter for `lsof`; see the tests of the check itself.
		verify: async (registration) => registration,
		log: { debug() {}, info: record, warn: record, error: record },
		...options,
	});
}

/** Writes the registration file, as the service does when it starts. */
function register(url = serviceUrl, password = PASSWORD, pid = process.pid): void {
	writeFileSync(registrationPath, JSON.stringify({ id: "1", version: "2.6.6", url, pid, password }));
}

/** Waits. */
function pause(ms: number): Promise<void> {
	return new Promise((resolve) => setTimeout(resolve, ms));
}

/** Waits until a condition holds. */
async function until(condition: () => boolean, what: string | (() => string)): Promise<void> {
	for (let attempt = 0; attempt < 400; attempt++) {
		if (condition()) {
			return;
		}

		await pause(5);
	}

	throw new Error(`Timed out waiting until ${typeof what === "string" ? what : what()}`);
}

/** Counts the requests the service let in for a path, or for the paths that start with it. */
function requested(path: string): number {
	return service.requests.filter((each) => each === path || each.startsWith(`${path}?`)).length;
}

/** Starts the monitor and waits until it listens to the service's events. */
async function connect(): Promise<void> {
	monitor.start();
	await until(() => service.streams === 1 && service.requests.includes("/api/session/active"), "the monitor is connected");
}

/** Lists the sessions in the store as `id:state`. */
function sessions(): string[] {
	return store.snapshot().sessions.map((session) => `${session.id}:${session.state}`);
}

/** Waits until the store holds exactly the given sessions. */
async function shows(...expected: string[]): Promise<void> {
	const wanted = JSON.stringify(expected);
	await until(
		() => JSON.stringify(sessions()) === wanted,
		() => `the store shows ${wanted}, not ${JSON.stringify(sessions())}`,
	);
}

describe("connecting", () => {
	it("authenticates, and asks only for the events it needs", async () => {
		await connect();

		const stream = service.requests.find((path) => path.startsWith("/api/event")) ?? "";
		const types = new URL(stream, "http://service").searchParams.getAll("types");
		expect(types).toContain("session.execution.started");
		expect(types).toContain("permission.asked");
		// Nothing that carries what a session says or does.
		expect(types.filter((type) => /text|reasoning|tool|step|message|shell/.test(type))).toEqual([]);
		expect(service.rejected).toBe(0);

		// Said once it knows what is going on, which is a moment after the stream has opened.
		const announced = /^Watching OpenCode's service at http:\/\/127\.0\.0\.1:\d+$/;
		await until(() => logged.some((line) => announced.test(line)), "the monitor says it is watching");
	});

	it("picks up what was already going on", async () => {
		service.active.add("ses_root");
		service.active.add("ses_other");
		service.sessions.set("ses_other", { directory: "/work/other" });
		service.permissions.set("ses_other", ["per_1"]);

		await connect();
		await shows("ses_root:running", "ses_other:waiting");
		expect(store.get("ses_other")).toMatchObject({ agent: "opencode", cwd: "/work/other", process: undefined });
	});

	it("picks up a form that is waiting for an answer, and a subagent that is at work", async () => {
		service.active.add("ses_child");
		service.forms.set("ses_child", ["frm_1"]);

		await connect();
		await shows("ses_root:waiting");
	});

	it("waits for the service to appear", async () => {
		rmSync(registrationPath);
		monitor.start();
		await until(() => logged.some((line) => line.includes("it has not registered a service")), "the absence is logged");
		expect(sessions()).toEqual([]);

		service.active.add("ses_root");
		register();
		await shows("ses_root:running");
	});

	it("says so once when the password is rejected, and keeps trying", async () => {
		register(serviceUrl, "wrong");
		monitor.start();
		await until(() => service.rejected >= 3, "the monitor has tried a few times");

		expect(logged.filter((line) => line.includes("rejected the password"))).toHaveLength(1);
		expect(logged.join("\n")).not.toContain("wrong");

		service.active.add("ses_root");
		register();
		await shows("ses_root:running");
	});

	it("will not send the password to another machine", async () => {
		register("http://192.168.1.20:4096");
		monitor.start();
		await until(() => logged.some((line) => line.includes("not this machine")), "the refusal is logged");
		expect(service.requests).toEqual([]);
		expect(service.rejected).toBe(0);
	});

	it("starts over when the service cannot say what is going on", async () => {
		service.activeStatus = 500;
		service.active.add("ses_root");
		monitor.start();
		await until(() => requested("/api/session/active") >= 4, "the monitor has asked a few times");
		expect(sessions()).toEqual([]);

		// Said once, however often it happens; and not contradicted by a claim to be watching.
		expect(logged.filter((line) => line.includes("it answered with status 500"))).toHaveLength(1);
		expect(logged.filter((line) => line.startsWith("Watching"))).toEqual([]);

		service.activeStatus = 200;
		await shows("ses_root:running");
		expect(logged.filter((line) => line.startsWith("Watching"))).toHaveLength(1);
	});

	it("still shows the other sessions when one cannot be asked what it waits for", async () => {
		service.active.add("ses_root");
		service.active.add("ses_other");
		service.permissions.set("ses_other", ["per_1"]);
		service.broken.add("ses_root");

		await connect();
		await shows("ses_root:running", "ses_other:waiting");
		expect(requested("/api/event")).toBe(1);
		expect(logged).toContain("OpenCode session ses_root could not be asked what it is waiting for");
	});

	it("does not connect when the process that registered is gone", async () => {
		// The real check: the registration names a process that has just exited.
		const gone = spawnSync("true").pid;
		register(serviceUrl, PASSWORD, gone);
		monitor = createMonitor({ verify: undefined });
		monitor.start();

		await until(() => logged.some((line) => line.includes("it is not running")), "the absence is logged");
		await pause(60);
		expect(service.requests).toEqual([]);
		expect(service.rejected).toBe(0);
	});

	it("does not send the password when another program holds the registered port", async () => {
		monitor = createMonitor({
			verify: async () => {
				throw new ServiceError("it is not the program listening at the address it registered");
			},
		});
		monitor.start();

		await until(() => logged.some((line) => line.includes("it is not the program listening")), "the refusal is logged");
		await pause(60);
		expect(service.requests).toEqual([]);
		expect(service.rejected).toBe(0);
	});

	it("sends its requests to the address that was checked, whatever the name resolves to", async () => {
		// The service is registered by name; the check found it on an address where nothing listens.
		register(serviceUrl.replace("127.0.0.1", "localhost"));
		let address = { family: 6 as 4 | 6, address: "::1" };
		monitor = createMonitor({ verify: async (registration) => ({ ...registration, address }) });
		monitor.start();

		await until(() => logged.some((line) => line.includes("it is not running")), "the connection is refused");
		expect(service.requests).toEqual([]);

		address = { family: 4, address: "127.0.0.1" };
		service.active.add("ses_root");
		await shows("ses_root:running");
	});

	it("finds the service again when it comes back at another address with another password", async () => {
		service.active.add("ses_root");
		await connect();
		await shows("ses_root:running");

		await service.stop();
		await shows();

		service = new FakeService();
		service.sessions.set("ses_root", { directory: "/work/project" });
		service.active.add("ses_root");
		serviceUrl = await service.start();
		register();
		await shows("ses_root:running");
	});
});

describe("following events", () => {
	it("follows a turn, a prompt and its answer", async () => {
		await connect();

		service.emit("session.execution.started", { sessionID: "ses_root" });
		await shows("ses_root:running");
		expect(store.get("ses_root")?.cwd).toBe("/work/project");

		service.emit("permission.asked", { id: "per_1", sessionID: "ses_root", action: "bash", resources: ["rm -rf build"] });
		await shows("ses_root:waiting");

		service.emit("permission.replied", { sessionID: "ses_root", requestID: "per_1", reply: "once" });
		await shows("ses_root:running");

		service.emit("session.execution.succeeded", { sessionID: "ses_root" });
		await shows();
	});

	it("counts a subagent it has to look up under the session that started it", async () => {
		await connect();

		service.emit("session.execution.started", { sessionID: "ses_child" });
		await shows("ses_root:running");

		service.emit("form.created", { form: { id: "frm_1", sessionID: "ses_child", title: "Which one?", fields: [] } });
		await shows("ses_root:waiting");
		expect(service.requests).toContain("/api/session/ses_child");
		expect(service.requests).toContain("/api/session/ses_root");
	});

	it("does not look up a session it was told about when it was created", async () => {
		await connect();

		service.emit("session.created", { sessionID: "ses_new", location: { directory: "/work/new" } });
		service.emit("session.execution.started", { sessionID: "ses_new" });
		await shows("ses_new:running");
		expect(store.get("ses_new")?.cwd).toBe("/work/new");
		expect(service.requests).not.toContain("/api/session/ses_new");
	});

	it("still counts a session the service will not describe", async () => {
		await connect();

		service.emit("session.execution.started", { sessionID: "ses_mystery" });
		await shows("ses_mystery:running");
		expect(store.get("ses_mystery")?.cwd).toBe("");
	});

	it("keeps events in order while a session is being looked up", async () => {
		await connect();
		const seen: string[] = [];
		store.subscribe(() => seen.push(sessions().join()));

		// The end of the turn arrives while the session of its start is still being looked up.
		service.emit("session.execution.started", { sessionID: "ses_child" });
		service.emit("session.execution.succeeded", { sessionID: "ses_child" });
		service.emit("session.execution.started", { sessionID: "ses_other" });
		await shows("ses_other:running");

		// Had the end overtaken the start, the first session would show up as running now, for good.
		await pause(100);
		expect(seen).toEqual(["ses_root:running", "", "ses_other:running"]);
	});

	it("reads text that is cut in the middle of a character", async () => {
		await connect();

		const event = { type: "session.created", data: { sessionID: "ses_new", location: { directory: "/work/проект" } } };
		const bytes = Buffer.from(`data: ${JSON.stringify(event)}\n\n`);
		const cut = bytes.indexOf(Buffer.from("п")) + 1;
		service.raw(bytes.subarray(0, cut));
		await pause(30);
		service.raw(bytes.subarray(cut));
		service.emit("session.execution.started", { sessionID: "ses_new" });

		await shows("ses_new:running");
		expect(store.get("ses_new")?.cwd).toBe("/work/проект");
	});

	it("ignores what it did not ask for and what it cannot read", async () => {
		await connect();

		service.emit("session.text.delta", { sessionID: "ses_root", delta: "The password is" });
		service.raw("data: not json\n\ndata: []\n\n: heartbeat\n\ndata: {}\n\n");
		service.emit("session.execution.started", { sessionID: "ses_root" });
		await shows("ses_root:running");
	});

	it("logs what happened, and nothing of what was said", async () => {
		await connect();

		service.emit("permission.asked", { id: "per_1", sessionID: "ses_root", action: "bash", resources: ["rm -rf build"] });
		await shows("ses_root:waiting");
		service.emit("permission.replied", { sessionID: "ses_root", requestID: "per_1" });
		await shows();

		expect(logged).toContain("ses_root new -> waiting (permission.asked)");
		expect(logged).toContain("ses_root waiting -> done (permission.replied)");
		expect(logged.join("\n")).not.toMatch(/rm -rf|Secret plans|correct horse/);
	});
});

describe("losing the connection", () => {
	it("withdraws its sessions, and picks them up again once it is back", async () => {
		service.active.add("ses_root");
		await connect();
		await shows("ses_root:running");

		// While the connection is down the turn ends and another session starts one.
		service.active.clear();
		service.active.add("ses_other");
		service.drop();
		await shows("ses_other:running");
		expect(logged).toContain("ses_root running -> done (disconnected)");
	});

	it("takes a stream that has gone silent for dead", async () => {
		monitor = createMonitor({ silenceTimeoutMs: 250 });
		service.active.add("ses_root");
		await connect();
		await shows("ses_root:running");

		await until(() => requested("/api/event") >= 2, "the monitor has connected again");
		expect(logged).toContainEqual(expect.stringContaining("its event stream went silent"));
	});

	it("stays connected to a stream that only sends heartbeats", async () => {
		// Several times the silence allowed, in beats far enough apart from the limit to survive a busy machine.
		monitor = createMonitor({ silenceTimeoutMs: 600 });
		service.active.add("ses_root");
		await connect();

		for (let beat = 0; beat < 30; beat++) {
			await pause(50);
			service.raw(": heartbeat\n\n");
		}

		expect(requested("/api/event")).toBe(1);
		expect(sessions()).toEqual(["ses_root:running"]);
	});

	it("does not wait for a greeting before asking what is going on", async () => {
		service.greets = false;
		service.active.add("ses_root");
		monitor.start();
		await until(() => service.streams === 1, "the stream is open");
		expect(sessions()).toEqual([]);

		service.emit("session.created", { sessionID: "ses_new" });
		await shows("ses_root:running");
	});

	it("leaves the sessions of Claude Code alone", async () => {
		store.apply({ hook_event_name: "UserPromptSubmit", session_id: "claude-1" });
		service.active.add("ses_root");
		await connect();
		await shows("claude-1:running", "ses_root:running");

		service.active.clear();
		service.drop();
		await shows("claude-1:running");
	});

	it("withdraws its sessions and hangs up when stopped", async () => {
		service.active.add("ses_root");
		await connect();
		await shows("ses_root:running");

		monitor.stop();
		await shows();
		await until(() => service.streams === 0, "the stream is closed");

		// And stays away.
		const requests = service.requests.length;
		await pause(80);
		expect(service.requests).toHaveLength(requests);
	});

	it("does not connect when stopped right after being started", async () => {
		service.active.add("ses_root");
		monitor.start();
		monitor.stop();

		await pause(120);
		expect(service.streams).toBe(0);
		expect(sessions()).toEqual([]);
	});

	it("keeps a single connection when stopped and started in one go", async () => {
		service.active.add("ses_root");
		monitor.start();
		monitor.stop();
		monitor.start();
		await shows("ses_root:running");
		await pause(120);
		expect(service.streams).toBe(1);

		await connect();
		monitor.stop();
		monitor.start();
		monitor.stop();
		await until(() => service.streams === 0, "every stream is closed");
		await pause(120);
		expect(service.streams).toBe(0);
		expect(sessions()).toEqual([]);
	});
});
