import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { FetchResult, UsageSnapshot, UsageWindow } from "./types";
import { nextSnapshot, UsageMonitor } from "./usage-monitor";

const WINDOWS: UsageWindow[] = [{ label: "5h", utilization: 40, windowSecs: 18_000 }];
const OK: FetchResult = { kind: "ok", windows: WINDOWS };
const READING: UsageSnapshot = { status: "ok", stale: false, windows: WINDOWS };

const SECOND = 1_000;
const MINUTE = 60 * SECOND;

describe("nextSnapshot", () => {
	const loading: UsageSnapshot = { status: "loading", stale: false, windows: [] };

	it("takes in a reading", () => {
		expect(nextSnapshot(loading, OK)).toEqual(READING);
		expect(nextSnapshot({ ...READING, stale: true }, OK)).toEqual(READING);
	});

	it("is unauthenticated without usable credentials, and when they are refused", () => {
		const unauthenticated = { status: "unauthenticated", stale: false, windows: [] };
		expect(nextSnapshot(READING, undefined)).toEqual(unauthenticated);
		expect(nextSnapshot(READING, { kind: "unauthenticated" })).toEqual(unauthenticated);
	});

	it("is unavailable when the answer holds no usage", () => {
		expect(nextSnapshot(READING, { kind: "unavailable" })).toEqual({ status: "unavailable", stale: false, windows: [] });
	});

	it.each<FetchResult>([{ kind: "transient" }, { kind: "rateLimited" }])("keeps the last reading, as stale, after a $kind failure", (result) => {
		expect(nextSnapshot(READING, result)).toEqual({ ...READING, stale: true });
		expect(nextSnapshot({ ...READING, stale: true }, result)).toEqual({ ...READING, stale: true });
	});

	it.each<FetchResult>([{ kind: "transient" }, { kind: "rateLimited" }])("is unavailable after a $kind failure with no reading to keep", (result) => {
		const unavailable = { status: "unavailable", stale: false, windows: [] };
		expect(nextSnapshot(loading, result)).toEqual(unavailable);
		expect(nextSnapshot({ status: "unauthenticated", stale: false, windows: [] }, result)).toEqual(unavailable);
	});
});

describe("UsageMonitor", () => {
	/** What the provider answers to each reading, in order; the last one is repeated. */
	let answers: (FetchResult | undefined | Error)[];

	/** When each reading was started, in milliseconds since the start of the test. */
	let readings: number[];
	let logged: string[];
	let monitor: UsageMonitor;

	beforeEach(() => {
		vi.useFakeTimers({ now: 0 });
		answers = [OK];
		readings = [];
		logged = [];
		const log = (...data: unknown[]): void => void logged.push(data.map(String).join(" "));
		monitor = new UsageMonitor({
			name: "Claude",
			fetch: async () => {
				readings.push(Date.now());
				const answer = answers.length > 1 ? answers.shift() : answers[0];
				if (answer instanceof Error) {
					throw answer;
				}

				return answer;
			},
			refreshMs: MINUTE,
			minRefreshMs: 30 * SECOND,
			backoffMs: 5 * MINUTE,
			maxBackoffMs: 60 * MINUTE,
			log: { debug: log, info: log, warn: log, error: log },
		});
	});

	afterEach(() => {
		monitor.stop();
		vi.useRealTimers();
	});

	it("reads nothing until it is started", async () => {
		await vi.advanceTimersByTimeAsync(10 * MINUTE);
		expect(readings).toEqual([]);
		expect(monitor.snapshot()).toEqual({ status: "loading", stale: false, windows: [] });
	});

	it("reads at once when started, and then at every interval", async () => {
		monitor.start();
		await vi.advanceTimersByTimeAsync(0);
		expect(monitor.snapshot()).toEqual(READING);

		await vi.advanceTimersByTimeAsync(2 * MINUTE);
		expect(readings).toEqual([0, MINUTE, 2 * MINUTE]);
	});

	it("tells its subscribers when the snapshot changes, and only then", async () => {
		let changes = 0;
		const unsubscribe = monitor.subscribe(() => changes++);
		answers = [OK, OK, { kind: "transient" }, OK];
		monitor.start();

		await vi.advanceTimersByTimeAsync(0);
		expect(changes).toBe(1);
		await vi.advanceTimersByTimeAsync(MINUTE);
		expect(changes).toBe(1);
		await vi.advanceTimersByTimeAsync(MINUTE);
		expect(changes).toBe(2);
		expect(monitor.snapshot().stale).toBe(true);

		unsubscribe();
		await vi.advanceTimersByTimeAsync(MINUTE);
		expect(monitor.snapshot()).toEqual(READING);
		expect(changes).toBe(2);
	});

	it("is not stopped by a subscriber that throws", async () => {
		let reached = false;
		monitor.subscribe(() => {
			throw new Error("faulty");
		});
		monitor.subscribe(() => (reached = true));
		monitor.start();
		await vi.advanceTimersByTimeAsync(MINUTE);
		expect(reached).toBe(true);
		expect(readings).toHaveLength(2);
	});

	it("stops reading when stopped, and keeps what it knows", async () => {
		monitor.start();
		await vi.advanceTimersByTimeAsync(0);
		monitor.stop();
		await vi.advanceTimersByTimeAsync(10 * MINUTE);
		expect(readings).toEqual([0]);
		expect(monitor.snapshot()).toEqual(READING);
	});

	it("does not read again at once when started again soon after a reading", async () => {
		monitor.start();
		await vi.advanceTimersByTimeAsync(0);
		monitor.stop();

		await vi.advanceTimersByTimeAsync(20 * SECOND);
		monitor.start();
		await vi.advanceTimersByTimeAsync(0);
		expect(readings).toEqual([0]);

		await vi.advanceTimersByTimeAsync(40 * SECOND);
		expect(readings).toEqual([0, MINUTE]);
	});

	it("reads at once when started again long after a reading", async () => {
		monitor.start();
		await vi.advanceTimersByTimeAsync(0);
		monitor.stop();

		await vi.advanceTimersByTimeAsync(10 * MINUTE);
		monitor.start();
		await vi.advanceTimersByTimeAsync(0);
		expect(readings).toEqual([0, 10 * MINUTE]);
	});

	it("leaves the provider alone for as long as a rate limit asks", async () => {
		answers = [OK, { kind: "rateLimited", retryAfterSecs: 150 }, OK];
		monitor.start();
		await vi.advanceTimersByTimeAsync(MINUTE);
		expect(monitor.snapshot()).toEqual({ ...READING, stale: true });

		await vi.advanceTimersByTimeAsync(149 * SECOND);
		expect(readings).toEqual([0, MINUTE]);
		await vi.advanceTimersByTimeAsync(SECOND);
		expect(readings).toEqual([0, MINUTE, MINUTE + 150 * SECOND]);
		expect(monitor.snapshot()).toEqual(READING);
	});

	it("waits five minutes after a rate limit that does not say for how long", async () => {
		answers = [{ kind: "rateLimited" }, OK];
		monitor.start();
		await vi.advanceTimersByTimeAsync(5 * MINUTE - SECOND);
		expect(readings).toEqual([0]);
		await vi.advanceTimersByTimeAsync(SECOND);
		expect(readings).toEqual([0, 5 * MINUTE]);
	});

	it("never waits more than an hour, whatever a rate limit asks for", async () => {
		answers = [{ kind: "rateLimited", retryAfterSecs: 10_000_000_000 }, OK];
		monitor.start();
		await vi.advanceTimersByTimeAsync(60 * MINUTE - SECOND);
		expect(readings).toEqual([0]);
		await vi.advanceTimersByTimeAsync(SECOND);
		expect(readings).toEqual([0, 60 * MINUTE]);
	});

	it("keeps to the interval when a rate limit asks for less", async () => {
		answers = [{ kind: "rateLimited", retryAfterSecs: 1 }, OK];
		monitor.start();
		await vi.advanceTimersByTimeAsync(59 * SECOND);
		expect(readings).toEqual([0]);
		await vi.advanceTimersByTimeAsync(SECOND);
		expect(readings).toEqual([0, MINUTE]);
	});

	describe("with a reading that takes a while", () => {
		/** Ends the reading under way with a result. */
		let release: (result: FetchResult) => void;
		let started: number[];
		let slow: UsageMonitor;

		beforeEach(() => {
			started = [];
			slow = new UsageMonitor({
				name: "Claude",
				fetch: () => {
					started.push(Date.now());
					return new Promise<FetchResult>((resolve) => (release = resolve));
				},
				refreshMs: MINUTE,
				minRefreshMs: 30 * SECOND,
				backoffMs: 5 * MINUTE,
				maxBackoffMs: 60 * MINUTE,
				log: { debug() {}, info() {}, warn() {}, error() {} },
			});
		});

		afterEach(() => slow.stop());

		it("leaves the provider alone after a rate limit, even when stopped and started during the reading", async () => {
			slow.start();
			await vi.advanceTimersByTimeAsync(SECOND);
			slow.stop();
			slow.start();
			release({ kind: "rateLimited", retryAfterSecs: 600 });

			// The reading ended a second in, so the ten minutes run until a second past them.
			await vi.advanceTimersByTimeAsync(10 * MINUTE - SECOND);
			expect(started).toEqual([0]);
			await vi.advanceTimersByTimeAsync(SECOND);
			expect(started).toEqual([0, SECOND + 10 * MINUTE]);
		});

		it("does not read again when stopped during a reading", async () => {
			slow.start();
			await vi.advanceTimersByTimeAsync(SECOND);
			slow.stop();
			release(OK);

			await vi.advanceTimersByTimeAsync(10 * MINUTE);
			expect(started).toEqual([0]);
			expect(slow.snapshot()).toEqual(READING);
		});

		it("never has two readings under way", async () => {
			slow.start();
			await vi.advanceTimersByTimeAsync(10 * MINUTE);
			slow.stop();
			slow.start();
			await vi.advanceTimersByTimeAsync(10 * MINUTE);
			expect(started).toEqual([0]);

			release(OK);
			await vi.advanceTimersByTimeAsync(0);
			expect(started).toEqual([0, 20 * MINUTE]);
		});
	});

	it("carries on when the clock is set back while it is stopped", async () => {
		vi.setSystemTime(2 * 60 * MINUTE);
		monitor.start();
		await vi.advanceTimersByTimeAsync(0);
		monitor.stop();

		vi.setSystemTime(60 * MINUTE);
		monitor.start();
		await vi.advanceTimersByTimeAsync(0);
		expect(readings).toEqual([2 * 60 * MINUTE, 60 * MINUTE]);
	});

	it("reads on a press after the clock was set back", async () => {
		vi.setSystemTime(2 * 60 * MINUTE);
		answers = [{ kind: "rateLimited", retryAfterSecs: 60 }, OK];
		monitor.start();
		await vi.advanceTimersByTimeAsync(0);
		monitor.stop();

		vi.setSystemTime(0);
		expect(await monitor.refresh()).toBe(true);
		expect(readings).toEqual([2 * 60 * MINUTE, 0]);
	});

	it("takes a reading that fails unexpectedly for a passing failure, and carries on", async () => {
		answers = [OK, new Error("boom"), OK];
		monitor.start();
		await vi.advanceTimersByTimeAsync(MINUTE);
		expect(monitor.snapshot()).toEqual({ ...READING, stale: true });
		await vi.advanceTimersByTimeAsync(MINUTE);
		expect(monitor.snapshot()).toEqual(READING);
	});

	it("logs what a reading came to once, not at every attempt", async () => {
		answers = [undefined, undefined, OK, OK, { kind: "transient" }];
		monitor.start();
		await vi.advanceTimersByTimeAsync(4 * MINUTE);
		expect(logged).toEqual(["Claude's usage: no usable credentials", "Claude's usage: ok", "Claude's usage: transient"]);
	});

	describe("refresh", () => {
		it("reads again at once, and says that the reading is fresh", async () => {
			monitor.start();
			await vi.advanceTimersByTimeAsync(45 * SECOND);

			expect(await monitor.refresh()).toBe(true);
			expect(readings).toEqual([0, 45 * SECOND]);
		});

		it("counts the interval from the refresh on", async () => {
			monitor.start();
			await vi.advanceTimersByTimeAsync(45 * SECOND);
			await monitor.refresh();

			await vi.advanceTimersByTimeAsync(59 * SECOND);
			expect(readings).toHaveLength(2);
			await vi.advanceTimersByTimeAsync(SECOND);
			expect(readings).toEqual([0, 45 * SECOND, 105 * SECOND]);
		});

		it("does not read again within half a minute of the last reading", async () => {
			monitor.start();
			await vi.advanceTimersByTimeAsync(29 * SECOND);

			expect(await monitor.refresh()).toBe(true);
			expect(readings).toEqual([0]);

			// The reading that was due anyway still happens on time.
			await vi.advanceTimersByTimeAsync(31 * SECOND);
			expect(readings).toEqual([0, MINUTE]);
		});

		it("does not read while the provider is to be left alone", async () => {
			answers = [{ kind: "rateLimited", retryAfterSecs: 600 }, OK];
			monitor.start();
			await vi.advanceTimersByTimeAsync(5 * MINUTE);

			expect(await monitor.refresh()).toBe(false);
			expect(readings).toEqual([0]);
		});

		it("says that the reading is not fresh when it failed", async () => {
			answers = [OK, { kind: "transient" }];
			monitor.start();
			await vi.advanceTimersByTimeAsync(45 * SECOND);
			expect(await monitor.refresh()).toBe(false);

			answers = [undefined];
			await vi.advanceTimersByTimeAsync(45 * SECOND);
			expect(await monitor.refresh()).toBe(false);
		});

		it("waits for a reading that is under way instead of starting another", async () => {
			let release: (result: FetchResult) => void = () => {};
			let started = 0;
			const slow = new UsageMonitor({
				name: "Claude",
				fetch: () => {
					started++;
					return new Promise<FetchResult>((resolve) => (release = resolve));
				},
				refreshMs: MINUTE,
				minRefreshMs: 0,
				backoffMs: 5 * MINUTE,
				maxBackoffMs: 60 * MINUTE,
				log: { debug() {}, info() {}, warn() {}, error() {} },
			});
			slow.start();
			await vi.advanceTimersByTimeAsync(0);

			const first = slow.refresh();
			const second = slow.refresh();
			release(OK);
			expect(await Promise.all([first, second])).toEqual([true, true]);
			expect(started).toBe(1);
			slow.stop();
		});
	});
});
