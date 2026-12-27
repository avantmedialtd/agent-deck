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

	/** What `get_pull_request_seen` answers: the baselines, as pairs of a key and a baseline. */
	seen: unknown = [];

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
			get_pull_request_seen: this.seen,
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
		settleMs: 0,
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

/** What {@link ok} is given for the updated pull requests when SpecForge does not tell how many there are. */
const NOT_TOLD = "not told";

/** Builds a snapshot with numbers in it; no provider lists pull requests unless some are said to be open. */
function ok(changes: number, waiting: number, open = 0, updated: number | typeof NOT_TOLD = 0, listed = open > 0): SpecForgeSnapshot {
	return { status: "ok", changes, waiting, open, updated: updated === NOT_TOLD ? undefined : updated, listed };
}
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

		expect(monitor.snapshot()).toEqual(ok(4, 0));
		expect(monitor.port()).toBe(port);
		expect(specForge.streams).toBe(1);
		expect([...specForge.commands].sort()).toEqual([
			"get_active_count",
			"get_bitbucket_pull_requests",
			"get_github_pull_requests",
			"get_pull_request_seen",
		]);
		expect(logged).toContain(`Watching SpecForge at http://127.0.0.1:${port}`);
		expect(logged).toContain("SpecForge: 4 in flight; pull requests: not listed");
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
		await shows(ok(4, 0));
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

		expect(monitor.snapshot()).toEqual(ok(4, 5, 6));
	});

	it("still counts changes for a SpecForge that does not know the pull-request commands", async () => {
		specForge.statuses.set("get_github_pull_requests", 422);
		specForge.statuses.set("get_bitbucket_pull_requests", 422);
		specForge.statuses.set("get_pull_request_seen", 422);
		await connect();

		expect(monitor.snapshot()).toEqual(ok(4, 0, 0, NOT_TOLD));
		expect(logged).toContain("SpecForge: 4 in flight; pull requests: not listed");
	});
});

/** Builds a pull request that can be told from every other, as SpecForge lists one. */
function listedPullRequest(id: number, rest: Record<string, unknown> = {}): Record<string, unknown> {
	return {
		id,
		repoFullName: "acme/rockets",
		checks: "passing",
		review: { approvals: 0, changesRequested: 0, pending: 0 },
		unresolvedThreads: 0,
		openTasks: 0,
		headCommit: "abc123",
		commits: 1,
		comments: 0,
		...rest,
	};
}

/** Has GitHub list the user's own pull requests, and says so on the stream. */
function list(...authored: Record<string, unknown>[]): void {
	specForge.github = { status: "ok", stale: false, authored, reviewRequested: [] };
	specForge.emit("github-pull-requests-updated");
}

/** Has SpecForge keep these pull requests as they are for seen, as it does when they are read there, and say so. */
function see(...rows: Record<string, unknown>[]): void {
	specForge.seen = rows.map((row) => {
		const { approvals, changesRequested, pending } = row.review as Record<string, number>;
		const feedback = [approvals, changesRequested, pending, row.unresolvedThreads, row.openTasks].join(",");
		// A baseline as `updateSignals` in SpecForge writes it.
		const baseline = `${row.checks as string}:${feedback}:${row.headCommit as string}:${row.commits as number}:${row.comments as number}`;
		return [`github/acme/rockets/${row.id as number}`, baseline];
	});
	specForge.emit("pull-request-seen-changed", { set: specForge.seen, remove: [] });
}

describe("counting pull requests", () => {
	it("counts the open ones at both providers, each once", async () => {
		specForge.github = {
			status: "ok",
			authored: [listedPullRequest(1), listedPullRequest(2)],
			reviewRequested: [listedPullRequest(2), listedPullRequest(3)],
		};
		specForge.bitbucket = { status: "ok", pullRequests: [listedPullRequest(1)], reviewRequested: [] };
		await connect();

		// Two of GitHub's three await the user's review; nothing else waits.
		expect(monitor.snapshot()).toEqual(ok(4, 2, 4));
	});

	it("knows that a provider lists no pull request, as distinct from no provider listing any", async () => {
		specForge.github = { status: "ok", authored: [], reviewRequested: [] };
		await connect();

		expect(monitor.snapshot()).toEqual(ok(4, 0, 0, 0, true));
		expect(logged).toContain("SpecForge: 4 in flight; pull requests: 0 open, 0 waiting, 0 updated");
	});

	it("counts the pull requests that differ from the baseline SpecForge keeps of them", async () => {
		see(listedPullRequest(1), listedPullRequest(2), listedPullRequest(3));
		list(listedPullRequest(1, { comments: 1 }), listedPullRequest(2), listedPullRequest(3, { headCommit: "def456" }));
		await connect();

		expect(monitor.snapshot()).toEqual(ok(4, 0, 3, 2));
		expect(specForge.asked("get_pull_request_seen")).toBe(1);
		expect(logged).toContain("SpecForge: 4 in flight; pull requests: 3 open, 0 waiting, 2 updated");
	});

	it("does not count a pull request SpecForge keeps no baseline of: it has not shown it yet", async () => {
		see(listedPullRequest(1));
		list(listedPullRequest(1), listedPullRequest(2, { checks: "failing" }));
		await connect();

		expect(monitor.snapshot()).toEqual(ok(4, 1, 2));
	});

	it("counts a pull request as updated when it changes, at the event that says so", async () => {
		see(listedPullRequest(1));
		list(listedPullRequest(1));
		await connect();
		expect(monitor.snapshot()).toEqual(ok(4, 0, 1));

		list(listedPullRequest(1, { comments: 1 }));
		await shows(ok(4, 0, 1, 1));
	});

	it("stops counting a pull request once it is read in SpecForge, and tells its subscribers", async () => {
		see(listedPullRequest(1), listedPullRequest(2));
		list(listedPullRequest(1, { comments: 1 }), listedPullRequest(2, { checks: "failing" }));
		await connect();
		expect(monitor.snapshot()).toEqual(ok(4, 1, 2, 2));
		let notified = 0;
		monitor.subscribe(() => notified++);

		// The first is opened in SpecForge, which takes it for seen as it is and says so on the stream.
		see(listedPullRequest(1, { comments: 1 }), listedPullRequest(2));
		await shows(ok(4, 1, 2, 1));
		expect(notified).toBe(1);
		expect(logged).toContain("SpecForge: 4 in flight; pull requests: 2 open, 1 waiting, 1 updated");

		see(listedPullRequest(1, { comments: 1 }), listedPullRequest(2, { checks: "failing" }));
		await shows(ok(4, 1, 2, 0));
	});

	it("lets SpecForge settle after an event: a pull request that changes while it is read there is never counted", async () => {
		monitor = createMonitor({ settleMs: 80 });
		see(listedPullRequest(1));
		list(listedPullRequest(1));
		await connect();
		const counted: (number | undefined)[] = [];
		monitor.subscribe(() => {
			const snapshot = monitor.snapshot();
			counted.push(snapshot.status === "ok" ? snapshot.updated : undefined);
		});

		// It gets a comment, and SpecForge, where it is open, takes it for seen a moment later.
		list(listedPullRequest(1, { comments: 1, checks: "failing" }));
		await pause(20);
		see(listedPullRequest(1, { comments: 1, checks: "failing" }));

		await shows(ok(4, 1, 1, 0));
		expect(counted).toEqual([0]);
		// One reading for the two events, and the first reading of all did not wait.
		expect(specForge.asked("get_active_count")).toBe(2);
	});

	it("reads at once when it connects, however long it lets events settle", async () => {
		monitor = createMonitor({ settleMs: 60_000 });
		await connect();
		expect(specForge.asked("get_active_count")).toBe(1);
	});

	it("keeps no memory of its own: what SpecForge shows as updated is counted by a monitor that has only just started", async () => {
		see(listedPullRequest(1), listedPullRequest(2));
		list(listedPullRequest(1), listedPullRequest(2));
		await connect();
		monitor.stop();

		specForge.github = { status: "ok", authored: [listedPullRequest(1, { checks: "failing" }), listedPullRequest(2)], reviewRequested: [] };
		monitor.start();
		await shows(ok(4, 1, 2, 1));

		// One that was read while nobody was watching is not counted either.
		monitor.stop();
		see(listedPullRequest(1, { checks: "failing" }), listedPullRequest(2));
		monitor.start();
		await shows(ok(4, 1, 2, 0));
	});

	it("does not say how many are updated for a SpecForge that keeps its baselines to itself", async () => {
		specForge.statuses.set("get_pull_request_seen", 422);
		list(listedPullRequest(1, { checks: "failing" }));
		await connect();

		expect(monitor.snapshot()).toEqual(ok(4, 1, 1, NOT_TOLD));
		expect(logged).toContain("SpecForge: 4 in flight; pull requests: 1 open, 1 waiting, updated not told");
	});

	it.each([[null], [{}], ["nonsense"]])("does not say how many are updated when the baselines are no list (%j)", async (seen) => {
		specForge.seen = seen;
		list(listedPullRequest(1));
		await connect();

		expect(monitor.snapshot()).toEqual(ok(4, 0, 1, NOT_TOLD));
	});

	it("says how many are updated again once SpecForge tells its baselines", async () => {
		specForge.statuses.set("get_pull_request_seen", 422);
		list(listedPullRequest(1, { checks: "failing" }));
		await connect();

		// As after an update of SpecForge, which comes with a new connection in real life; here the next event.
		specForge.statuses.delete("get_pull_request_seen");
		see(listedPullRequest(1));
		await shows(ok(4, 1, 1, 1));
	});

	it("gives up on a server that fails to say its baselines, rather than count without them", async () => {
		specForge.statuses.set("get_pull_request_seen", 500);
		list(listedPullRequest(1));
		monitor.start();

		await until(() => loggedTimes("Not watching SpecForge: it answered get_pull_request_seen with status 500") === 1, "the failure is logged");
		expect(monitor.snapshot().status).not.toBe("ok");
	});

	it("counts nothing as updated for a provider that stops listing, and picks up where it was when it lists again", async () => {
		see(listedPullRequest(1));
		list(listedPullRequest(1, { checks: "failing" }));
		await connect();
		expect(monitor.snapshot()).toEqual(ok(4, 1, 1, 1));

		specForge.github = { status: "error", authored: [], reviewRequested: [] };
		specForge.emit("github-pull-requests-updated");
		await shows(ok(4, 0));

		list(listedPullRequest(1, { checks: "failing" }));
		await shows(ok(4, 1, 1, 1));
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

		await shows(ok(5, 1, 1));
		expect(notified).toBe(1);
		expect(logged).toContain("SpecForge: 5 in flight; pull requests: 1 open, 1 waiting, 0 updated");
	});

	it("reads again at an event of a kind nobody has heard of", async () => {
		await connect();
		specForge.changes = 0;
		specForge.emit("something-new-in-a-later-version", { anything: true });

		await shows(ok(0, 0));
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
		await shows(ok(9, 0));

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

		await shows(ok(14, 0));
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

		await shows(ok(7, 0));
		await until(() => specForge.asked("get_active_count") === 3, "a third reading follows");
		await pause(30);
		expect(specForge.asked("get_active_count")).toBe(3);
	});

	it("reads now and then without any event, since events can go missing", async () => {
		monitor = createMonitor({ rereadMs: 30 });
		await connect();

		specForge.changes = 6;
		await shows(ok(6, 0));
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

		await shows(ok(1, 0));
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
		await shows(ok(4, 0));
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
		await shows(ok(4, 0));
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
		await shows(ok(4, 0));
	});

	it("watches a server that listens although the settings say the app does not serve: the standalone one", async () => {
		configure({ enabled: false, port });
		await connect();

		expect(monitor.snapshot()).toEqual(ok(4, 0));
	});

	it("follows the settings to another port", async () => {
		await connect();
		const moved = new FakeSpecForge();
		moved.changes = 2;
		try {
			configure({ enabled: true, port: await moved.start() });
			await specForge.stop();

			await shows(ok(2, 0));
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
		await shows(ok(4, 0));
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
		await shows(ok(3, 0));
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
		await shows(ok(4, 0));
		await pause(60);
		expect(specForge.streams).toBe(1);
	});
});
