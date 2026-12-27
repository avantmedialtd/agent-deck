import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type IncomingHttpHeaders, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import type { SpecForgeSnapshot } from "../render/specforge-image";
import { SpecForgeMonitor, type SpecForgeMonitorOptions } from "./specforge-monitor";

/** A pull request whose checks fail, as SpecForge lists one. */
const FAILING = { id: 1, checks: "failing", review: { approvals: 0, changesRequested: 0, pending: 0 } };

/** A stand-in for SpecForge's server: the event stream and the commands the monitor asks. */
class FakeSpecForge {
	/** What `get_active_count` answers. */
	changes: unknown = 4;

	/** What the two pull-request commands answer. */
	github: unknown = { status: "disabled", stale: false, withheld: 0, authored: [], reviewRequested: [] };
	bitbucket: unknown = { status: "disabled", stale: false, pullRequests: [], reviewRequested: [] };

	/** Status to answer a command with, for the commands that are not answered with 200. */
	readonly statuses = new Map<string, number>();

	/** How the event stream is answered. */
	eventsStatus = 200;
	eventsType = "text/event-stream";

	/** While set, commands are answered only once it settles. */
	gate?: Promise<void>;

	/** The commands that were asked for, in order. */
	readonly commands: string[] = [];

	/** The headers of every request, in order. */
	readonly headers: IncomingHttpHeaders[] = [];

	/** How many times the event stream was asked for. */
	opened = 0;

	readonly #streams = new Set<ServerResponse>();
	readonly #server: Server;

	constructor() {
		this.#server = createServer((req, res) => {
			let body = "";
			req.setEncoding("utf8");
			req.on("data", (chunk: string) => (body += chunk));
			req.on("end", () => void this.#handle(req, res, body));
		});
	}

	/** Starts listening on a port of the loopback interface: a free one, or the one given. */
	async start(port = 0): Promise<number> {
		await new Promise<void>((resolve) => this.#server.listen(port, "127.0.0.1", resolve));
		return (this.#server.address() as AddressInfo).port;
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

	/** Number of times a command was asked for. */
	asked(command: string): number {
		return this.commands.filter((each) => each === command).length;
	}

	/** Sends an event on every open stream, as the server frames it. */
	emit(name: string, payload: unknown = null): void {
		this.raw(`event: ${name}\ndata: ${JSON.stringify(payload)}\n\n`);
	}

	/** Sends the heartbeat the server sends while nothing happens. */
	heartbeat(): void {
		this.raw(":\n\n");
	}

	/** Sends text as it is on every open stream. */
	raw(text: string): void {
		for (const stream of this.#streams) {
			stream.write(text);
		}
	}

	/** Cuts every open stream, as when SpecForge quits. */
	drop(): void {
		for (const stream of this.#streams) {
			stream.destroy();
		}
	}

	async #handle(req: IncomingMessage, res: ServerResponse, body: string): Promise<void> {
		this.headers.push(req.headers);

		if (req.method === "GET" && req.url === "/api/events") {
			this.opened++;
			res.writeHead(this.eventsStatus, { "Content-Type": this.eventsType });
			if (this.eventsStatus !== 200 || this.eventsType !== "text/event-stream") {
				res.end("<html></html>");
				return;
			}

			// Like the real one, the stream opens with its headers and says nothing until something happens.
			res.flushHeaders();
			this.#streams.add(res);
			res.on("close", () => this.#streams.delete(res));
			return;
		}

		if (req.method !== "POST" || req.url !== "/api/invoke") {
			res.writeHead(404).end();
			return;
		}

		const { command } = JSON.parse(body) as { command: string };
		this.commands.push(command);
		await this.gate;

		const answers: Record<string, unknown> = {
			get_active_count: this.changes,
			get_github_pull_requests: this.github,
			get_bitbucket_pull_requests: this.bitbucket,
		};
		const status = this.statuses.get(command) ?? (command in answers ? 200 : 422);
		res.writeHead(status, { "Content-Type": "application/json" });
		res.end(JSON.stringify(status === 200 ? answers[command] : { error: `unknown command: ${command}` }));
	}
}

let root: string;
let settingsPath: string;
let specForge: FakeSpecForge;
let port: number;
let monitor: SpecForgeMonitor;
let logged: string[];

beforeEach(async () => {
	root = mkdtempSync(join(tmpdir(), "agent-deck-"));
	settingsPath = join(root, "settings.json");
	specForge = new FakeSpecForge();
	port = await specForge.start();
	configure();

	logged = [];
	monitor = createMonitor();
});

afterEach(async () => {
	monitor.stop();
	await specForge.stop();
	rmSync(root, { recursive: true, force: true });
});

/** Builds a monitor that logs into `logged`. */
function createMonitor(options: Partial<SpecForgeMonitorOptions> = {}): SpecForgeMonitor {
	const record = (...data: unknown[]): void => void logged.push(data.join(" "));
	return new SpecForgeMonitor({
		settingsPath,
		retryMs: 20,
		silenceTimeoutMs: 2_000,
		requestTimeoutMs: 1_000,
		minReadGapMs: 0,
		// Too long to play a part, unless a test is about it.
		rereadMs: 60_000,
		log: { debug() {}, info: record, warn: record, error: record },
		...options,
	});
}

/** Writes SpecForge's settings file, as SpecForge does. */
function configure(web: Record<string, unknown> = { enabled: true, port }): void {
	writeFileSync(settingsPath, JSON.stringify({ notificationsEnabled: true, web }));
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

/** Waits until the monitor's snapshot is the given one. */
async function shows(expected: SpecForgeSnapshot): Promise<void> {
	const wanted = JSON.stringify(expected);
	await until(
		() => JSON.stringify(monitor.snapshot()) === wanted,
		() => `the snapshot is ${wanted}, not ${JSON.stringify(monitor.snapshot())}`,
	);
}

/** Starts the monitor and waits until it has read the numbers. */
async function connect(): Promise<void> {
	monitor.start();
	await until(() => monitor.snapshot().status === "ok", "the monitor has read the numbers");
}

/** Counts the log lines that contain a text. */
function loggedTimes(text: string): number {
	return logged.filter((line) => line.includes(text)).length;
}

const LOADING: SpecForgeSnapshot = { status: "loading" };
const OFFLINE: SpecForgeSnapshot = { status: "offline", webOff: false };

describe("connecting", () => {
	it("knows nothing before it is started, and asks nothing", async () => {
		expect(monitor.snapshot()).toEqual(LOADING);
		expect(monitor.port()).toBeUndefined();
		await pause(30);
		expect(specForge.headers).toEqual([]);
	});

	it("opens the event stream on the port the settings name, then reads the numbers", async () => {
		await connect();

		expect(monitor.snapshot()).toEqual({ status: "ok", changes: 4, waiting: 0 });
		expect(monitor.port()).toBe(port);
		expect(specForge.streams).toBe(1);
		expect([...specForge.commands].sort()).toEqual(["get_active_count", "get_bitbucket_pull_requests", "get_github_pull_requests"]);
		expect(logged).toContain(`Watching SpecForge at http://127.0.0.1:${port}`);
		expect(logged).toContain("SpecForge: 4 in flight, 0 waiting");
	});

	it("says that nothing is known yet, not that the server is out of reach, while the first reading is under way", async () => {
		let release = (): void => {};
		specForge.gate = new Promise((resolve) => (release = resolve));
		const seen: string[] = [];
		monitor.subscribe(() => seen.push(monitor.snapshot().status));
		monitor.start();
		await until(() => specForge.asked("get_active_count") === 1, "the first reading is under way");

		expect(monitor.snapshot()).toEqual(LOADING);
		expect(monitor.port()).toBeUndefined();

		release();
		await shows({ status: "ok", changes: 4, waiting: 0 });
		expect(seen).toEqual(["ok"]);
	});

	it("reaches the server as its own machine does, and tells it nothing about itself", async () => {
		await connect();

		for (const headers of specForge.headers) {
			expect(headers.host).toBe(`127.0.0.1:${port}`);
			expect(headers.origin).toBeUndefined();
			expect(headers.authorization).toBeUndefined();
			expect(headers.cookie).toBeUndefined();
		}
	});

	it("asks only for commands that read", async () => {
		await connect();
		specForge.emit("cache-updated");
		await until(() => specForge.asked("get_active_count") === 2, "the numbers are read again");

		expect(specForge.commands.every((command) => command.startsWith("get_"))).toBe(true);
	});

	it("counts the pull requests that wait on the user at both providers", async () => {
		specForge.github = { status: "ok", stale: false, authored: [FAILING, { id: 2, checks: "passing" }], reviewRequested: [{ id: 3 }] };
		specForge.bitbucket = {
			status: "ok",
			stale: false,
			pullRequests: [{ id: 4, checks: "passing", review: { changesRequested: 1 } }],
			reviewRequested: [{ id: 5 }, { id: 6 }],
		};
		await connect();

		expect(monitor.snapshot()).toEqual({ status: "ok", changes: 4, waiting: 5 });
	});

	it("still counts changes for a SpecForge that does not know the pull-request commands", async () => {
		specForge.statuses.set("get_github_pull_requests", 422);
		specForge.statuses.set("get_bitbucket_pull_requests", 422);
		await connect();

		expect(monitor.snapshot()).toEqual({ status: "ok", changes: 4, waiting: 0 });
	});
});

describe("following events", () => {
	it("reads the numbers again when something happens, and tells its subscribers", async () => {
		await connect();
		let notified = 0;
		monitor.subscribe(() => notified++);

		specForge.changes = 5;
		specForge.github = { status: "ok", stale: false, authored: [], reviewRequested: [{ id: 3 }] };
		specForge.emit("logical-change-added", { repoId: "r", changeName: "c" });

		await shows({ status: "ok", changes: 5, waiting: 1 });
		expect(notified).toBe(1);
		expect(logged).toContain("SpecForge: 5 in flight, 1 waiting");
	});

	it("reads again at an event of a kind nobody has heard of", async () => {
		await connect();
		specForge.changes = 0;
		specForge.emit("something-new-in-a-later-version", { anything: true });

		await shows({ status: "ok", changes: 0, waiting: 0 });
	});

	it("does not tell its subscribers when the numbers are what they were", async () => {
		await connect();
		let notified = 0;
		monitor.subscribe(() => notified++);

		specForge.emit("graph-changed");
		await until(() => specForge.asked("get_active_count") === 2, "the numbers are read again");
		await pause(20);

		expect(notified).toBe(0);
	});

	it("stops telling a subscriber that has left, and survives one that fails", async () => {
		await connect();
		const seen: string[] = [];
		monitor.subscribe(() => {
			throw new Error("cannot draw");
		});
		const leave = monitor.subscribe(() => seen.push("left"));
		monitor.subscribe(() => seen.push("stayed"));
		leave();

		specForge.changes = 9;
		specForge.emit("cache-updated");
		await shows({ status: "ok", changes: 9, waiting: 0 });

		expect(seen).toEqual(["stayed"]);
		expect(loggedTimes("A SpecForge subscriber failed")).toBe(1);
	});

	it("does not read at a heartbeat", async () => {
		await connect();
		specForge.heartbeat();
		specForge.heartbeat();
		await pause(40);

		expect(specForge.asked("get_active_count")).toBe(1);
	});

	it("reads once for a burst of events, and ends up with the numbers as they are after it", async () => {
		// Long enough for the whole burst to arrive before the reading it leads to, even on a busy machine.
		monitor = createMonitor({ minReadGapMs: 600 });
		await connect();

		// One at a time, so that each event arrives on its own and asks for a reading of its own.
		for (let change = 5; change <= 14; change++) {
			specForge.changes = change;
			specForge.emit("cache-updated");
			await pause(3);
		}

		await shows({ status: "ok", changes: 14, waiting: 0 });
		await pause(150);
		// The reading on connecting, and one for the burst.
		expect(specForge.asked("get_active_count")).toBe(2);
	});

	it("reads once more after a reading during which something happened", async () => {
		await connect();

		let release = (): void => {};
		specForge.gate = new Promise((resolve) => (release = resolve));
		specForge.emit("cache-updated");
		await until(() => specForge.asked("get_active_count") === 2, "the second reading is under way");

		// What that reading will be answered with is decided already; these events come after.
		specForge.emit("cache-updated");
		specForge.emit("cache-updated");
		await pause(20);
		expect(specForge.asked("get_active_count")).toBe(2);

		specForge.changes = 7;
		specForge.gate = undefined;
		release();

		await shows({ status: "ok", changes: 7, waiting: 0 });
		await until(() => specForge.asked("get_active_count") === 3, "a third reading follows");
		await pause(30);
		expect(specForge.asked("get_active_count")).toBe(3);
	});

	it("reads now and then without any event, since events can go missing", async () => {
		monitor = createMonitor({ rereadMs: 30 });
		await connect();

		specForge.changes = 6;
		await shows({ status: "ok", changes: 6, waiting: 0 });
	});
});

describe("losing the server", () => {
	it("drops the numbers when the stream ends, and reads them again once the server is back", async () => {
		await connect();
		let notified = 0;
		monitor.subscribe(() => notified++);

		specForge.changes = 1;
		specForge.drop();
		await until(() => notified >= 1, "the subscribers hear of the loss");
		expect(loggedTimes("Not watching SpecForge: its event stream")).toBe(1);

		await shows({ status: "ok", changes: 1, waiting: 0 });
		expect(specForge.opened).toBe(2);
		expect(loggedTimes("Watching SpecForge at")).toBe(2);
	});

	it("shows nothing while the stream is down", async () => {
		await connect();
		await specForge.stop();

		await shows(OFFLINE);
		expect(monitor.port()).toBeUndefined();

		specForge = new FakeSpecForge();
		await specForge.start(port);
		await shows({ status: "ok", changes: 4, waiting: 0 });
	});

	it("waits between one attempt and the next", async () => {
		monitor = createMonitor({ retryMs: 80 });
		specForge.eventsType = "text/html";
		monitor.start();
		await pause(300);

		// At once, and then every 80 ms: four attempts or so, where no wait at all would make hundreds.
		expect(specForge.opened).toBeGreaterThanOrEqual(2);
		expect(specForge.opened).toBeLessThanOrEqual(5);
	});

	it("says once that the server is out of reach, not again at every attempt", async () => {
		await specForge.stop();
		const seen: string[] = [];
		monitor.subscribe(() => seen.push(monitor.snapshot().status));
		monitor.start();
		await pause(150);

		expect(seen).toEqual(["offline"]);
	});

	it("keeps looking for a server that is not running, and says so once", async () => {
		await specForge.stop();
		monitor.start();
		await pause(120);

		expect(monitor.snapshot()).toEqual(OFFLINE);
		expect(loggedTimes("Not watching SpecForge: it is not running; will keep trying")).toBe(1);

		specForge = new FakeSpecForge();
		await specForge.start(port);
		await shows({ status: "ok", changes: 4, waiting: 0 });
	});

	it("says that the web UI is switched off when the settings say so and nothing listens", async () => {
		await specForge.stop();
		configure({ enabled: false, port });
		monitor.start();

		await shows({ status: "offline", webOff: true });
		expect(logged).toContain("Not watching SpecForge: its web UI is switched off in its settings; will keep trying");

		// Switched on, and SpecForge started again.
		configure({ enabled: true, port });
		specForge = new FakeSpecForge();
		await specForge.start(port);
		await shows({ status: "ok", changes: 4, waiting: 0 });
	});

	it("watches a server that listens although the settings say the app does not serve: the standalone one", async () => {
		configure({ enabled: false, port });
		await connect();

		expect(monitor.snapshot()).toEqual({ status: "ok", changes: 4, waiting: 0 });
	});

	it("follows the settings to another port", async () => {
		await connect();
		const moved = new FakeSpecForge();
		moved.changes = 2;
		try {
			configure({ enabled: true, port: await moved.start() });
			await specForge.stop();

			await shows({ status: "ok", changes: 2, waiting: 0 });
			expect(monitor.port()).not.toBe(port);
		} finally {
			await moved.stop();
		}
	});

	it("takes a silent stream for a dead one, and connects again", async () => {
		monitor = createMonitor({ silenceTimeoutMs: 60 });
		await connect();

		await until(() => specForge.opened >= 2, "the monitor connects again");
		expect(loggedTimes("Not watching SpecForge: its event stream went silent")).toBe(1);
	});

	it("keeps a stream that sends nothing but heartbeats", async () => {
		monitor = createMonitor({ silenceTimeoutMs: 300 });
		await connect();

		// Twice as long as the silence that is put up with, a heartbeat at a time.
		for (let beat = 0; beat < 12; beat++) {
			await pause(50);
			specForge.heartbeat();
		}

		expect(specForge.opened).toBe(1);
		expect(monitor.snapshot().status).toBe("ok");
	});
});

describe("what is not SpecForge, or not as expected", () => {
	it("does not take another program on the port for SpecForge", async () => {
		specForge.eventsType = "text/html";
		monitor.start();

		await until(() => specForge.opened >= 2, "the monitor has tried twice");
		expect(monitor.snapshot()).toEqual(OFFLINE);
		expect(monitor.port()).toBeUndefined();
		expect(specForge.commands).toEqual([]);
		expect(loggedTimes("Not watching SpecForge: another program answers at its address")).toBe(1);
	});

	it.each(["4", -1, 2.5, null, { count: 4 }])("shows nothing when the number of changes comes as %j", async (changes) => {
		specForge.changes = changes;
		monitor.start();

		await until(() => specForge.opened >= 2, "the monitor has tried twice");
		expect(monitor.snapshot()).toEqual(OFFLINE);
		expect(monitor.port()).toBeUndefined();
		expect(loggedTimes("Not watching SpecForge: it did not say how many changes are in flight")).toBe(1);
	});

	it("shows nothing when the server declines to count the changes", async () => {
		specForge.statuses.set("get_active_count", 422);
		monitor.start();

		await until(() => specForge.opened >= 2, "the monitor has tried twice");
		expect(monitor.snapshot()).toEqual(OFFLINE);
		expect(loggedTimes("Not watching SpecForge: it answered get_active_count with status 422")).toBe(1);
	});

	it("drops the numbers rather than keep them when a later reading fails", async () => {
		await connect();
		specForge.statuses.set("get_github_pull_requests", 500);
		specForge.emit("github-pull-requests-updated");

		await shows(OFFLINE);
		expect(loggedTimes("Not watching SpecForge: it answered get_github_pull_requests with status 500")).toBe(1);

		specForge.statuses.clear();
		await shows({ status: "ok", changes: 4, waiting: 0 });
	});

	it("gives up on a server that does not answer a command in time", async () => {
		monitor = createMonitor({ requestTimeoutMs: 40 });
		specForge.gate = new Promise(() => {});
		monitor.start();

		await until(() => specForge.opened >= 2, "the monitor has tried twice");
		expect(monitor.snapshot()).toEqual(OFFLINE);
		expect(loggedTimes("Not watching SpecForge: it did not answer in time")).toBe(1);
	});
});

describe("stopping", () => {
	it("drops the numbers at once, closes the stream and asks nothing more", async () => {
		await connect();
		let notified = 0;
		monitor.subscribe(() => notified++);

		monitor.stop();
		expect(monitor.snapshot()).toEqual(LOADING);
		expect(monitor.port()).toBeUndefined();
		expect(notified).toBe(1);

		await until(() => specForge.streams === 0, "the stream is closed");
		const asked = specForge.commands.length;
		specForge.emit("cache-updated");
		await pause(60);
		expect(specForge.commands).toHaveLength(asked);
		expect(specForge.opened).toBe(1);
	});

	it("does not take in a reading that was under way", async () => {
		await connect();
		let release = (): void => {};
		specForge.gate = new Promise((resolve) => (release = resolve));
		specForge.emit("cache-updated");
		await until(() => specForge.asked("get_active_count") === 2, "a reading is under way");

		monitor.stop();
		specForge.changes = 9;
		release();
		await pause(40);

		expect(monitor.snapshot()).toEqual(LOADING);
	});

	it("stops looking for a server that is not running", async () => {
		await specForge.stop();
		monitor.start();
		await shows(OFFLINE);
		monitor.stop();
		// Out of reach is what was found while looking; nobody is looking now.
		expect(monitor.snapshot()).toEqual(LOADING);

		specForge = new FakeSpecForge();
		await specForge.start(port);
		await pause(80);
		expect(specForge.opened).toBe(0);
		expect(monitor.snapshot()).toEqual(LOADING);
	});

	it("watches again when started again, without saying twice where", async () => {
		await connect();
		monitor.stop();
		await until(() => specForge.streams === 0, "the stream is closed");

		specForge.changes = 3;
		monitor.start();
		await shows({ status: "ok", changes: 3, waiting: 0 });
		expect(specForge.opened).toBe(2);
		expect(loggedTimes("Watching SpecForge at")).toBe(1);
	});

	it("is not started twice by two starts, nor troubled by two stops", async () => {
		monitor.start();
		monitor.start();
		await until(() => monitor.snapshot().status === "ok", "the monitor has read the numbers");
		expect(specForge.opened).toBe(1);

		monitor.stop();
		monitor.stop();
		expect(monitor.snapshot()).toEqual(LOADING);

		// A second start that had begun a run of its own would be connecting again by now.
		await pause(120);
		expect(monitor.snapshot()).toEqual(LOADING);
		expect(specForge.opened).toBe(1);
		expect(specForge.streams).toBe(0);
	});

	it("leaves nothing behind when stopped at any moment of connecting", async () => {
		// After so many turns of the event loop, which is while the settings are being read. Each attempt starts
		// from rest: a start that has to wait for the last run to wind down gets no further than waiting.
		for (let turns = 0; turns <= 6; turns++) {
			monitor.start();
			for (let turn = 0; turn < turns; turn++) {
				await Promise.resolve();
			}

			monitor.stop();
			await pause(25);
			expect(specForge.opened).toBe(0);
			expect(monitor.snapshot()).toEqual(LOADING);
		}

		// ... and after so many milliseconds, which is while the stream is being opened or the numbers read.
		for (const delay of [0, 1, 2, 4, 8]) {
			monitor.start();
			await pause(delay);
			monitor.stop();
			expect(monitor.snapshot()).toEqual(LOADING);
		}

		await pause(120);
		expect(monitor.snapshot()).toEqual(LOADING);
		expect(specForge.streams).toBe(0);
		const asked = specForge.commands.length;
		const opened = specForge.opened;
		await pause(80);
		expect(specForge.commands).toHaveLength(asked);
		expect(specForge.opened).toBe(opened);
	});

	it("survives being stopped and started in quick succession", async () => {
		for (let turn = 0; turn < 5; turn++) {
			monitor.start();
			monitor.stop();
		}

		monitor.start();
		await shows({ status: "ok", changes: 4, waiting: 0 });
		await pause(60);
		expect(specForge.streams).toBe(1);
	});
});
