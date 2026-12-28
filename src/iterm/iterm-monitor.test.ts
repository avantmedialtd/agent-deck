import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { ITermMonitor, type ITermSnapshot } from "./iterm-monitor";
import { FIELD_END, ROW_END } from "./script";
import type { WatcherEvents } from "./watcher";

const RETRY_MS = 5_000;
const MAX_RETRY_MS = 60_000;
const SILENCE_MS = 30_000;

/** A report of tabs, each given as its title and status, all in one window. */
function tabs(...rows: [title: string, status: string][]): string {
	return ["on", ...rows.map(([title, status], index) => [1, index + 1, `session-${index + 1}`, title, status].join(FIELD_END))].join(
		ROW_END,
	);
}

const DENIED = `error${ROW_END}-1743${FIELD_END}Not authorised to send Apple events to iTerm.`;

/** Builds a monitor around watchers that say what the test tells them to. */
function monitored() {
	/** Every watcher that was started, the running one last. */
	const watchers: (WatcherEvents & { stopped: boolean })[] = [];
	const logged: string[] = [];
	const note = (...data: unknown[]) => void logged.push(String(data[0]));
	const monitor = new ITermMonitor({
		watch: (events) => {
			const watcher = { ...events, stopped: false };
			watchers.push(watcher);
			return () => void (watcher.stopped = true);
		},
		retryMs: RETRY_MS,
		maxRetryMs: MAX_RETRY_MS,
		silenceTimeoutMs: SILENCE_MS,
		log: { debug: note, info: note, warn: note, error: note },
	});

	const seen: ITermSnapshot[] = [];
	monitor.subscribe(() => void seen.push(monitor.snapshot()));
	return { monitor, watchers, logged, seen, running: () => watchers[watchers.length - 1] };
}

describe("ITermMonitor", () => {
	beforeEach(() => {
		vi.useFakeTimers({ now: 0 });
	});

	afterEach(() => {
		vi.useRealTimers();
	});

	it("asks nothing until it is started, and knows nothing until it has been told", () => {
		const { monitor, watchers } = monitored();
		expect(watchers).toHaveLength(0);
		expect(monitor.snapshot()).toEqual({ status: "loading" });

		monitor.start();
		expect(watchers).toHaveLength(1);
		expect(monitor.snapshot()).toEqual({ status: "loading" });
	});

	it("starts one watcher, however often it is started", () => {
		const { monitor, watchers } = monitored();
		monitor.start();
		monitor.start();
		expect(watchers).toHaveLength(1);
	});

	it("keeps the tabs that have a status, and tells its subscribers", () => {
		const { monitor, running, seen } = monitored();
		monitor.start();
		running().onReport(tabs(["Lighthouse (claude)", "done"], ["-zsh", ""], ["Paperwork (claude)", "working"]));

		const expected = {
			status: "ok",
			tabs: [
				{ sessionId: "session-1", title: "Lighthouse (claude)", status: "done" },
				{ sessionId: "session-3", title: "Paperwork (claude)", status: "working" },
			],
		};
		expect(monitor.snapshot()).toEqual(expected);
		expect(seen).toEqual([expected]);
	});

	it("says nothing when a report repeats the last, nor when it changes nothing that shows", () => {
		const { monitor, running, seen } = monitored();
		monitor.start();
		running().onReport(tabs(["api", "working"], ["-zsh", ""]));
		running().onReport(tabs(["api", "working"], ["-zsh", ""]));
		// A shell whose title changes has no key.
		running().onReport(tabs(["api", "working"], ["vim", ""]));
		expect(seen).toHaveLength(1);

		running().onReport(tabs(["api", "idle"], ["vim", ""]));
		expect(seen).toHaveLength(2);
	});

	it("knows when iTerm is not running, and when it is again", () => {
		const { monitor, running } = monitored();
		monitor.start();
		running().onReport("off");
		expect(monitor.snapshot()).toEqual({ status: "off" });

		running().onReport(tabs(["api", "idle"]));
		expect(monitor.snapshot()).toMatchObject({ status: "ok" });
	});

	it("ignores what is not a report", () => {
		const { monitor, running, seen } = monitored();
		monitor.start();
		running().onReport("execution error");
		expect(monitor.snapshot()).toEqual({ status: "loading" });
		expect(seen).toEqual([]);
	});

	it("says that nothing is known when the watcher ends, rather than show what may no longer be true", () => {
		const { monitor, running, seen } = monitored();
		monitor.start();
		running().onReport(tabs(["api", "working"]));
		running().onEnd();
		expect(monitor.snapshot()).toEqual({ status: "unreadable", denied: false });
		expect(seen).toHaveLength(2);
	});

	it("says that macOS refused when that is what the watcher ended with", () => {
		const { monitor, running, logged } = monitored();
		monitor.start();
		running().onReport(DENIED);
		// The report alone changes nothing: the watcher's end follows it.
		expect(monitor.snapshot()).toEqual({ status: "loading" });

		running().onEnd();
		expect(monitor.snapshot()).toEqual({ status: "unreadable", denied: true });
		expect(logged.at(-1)).toContain("not allowed to control");
	});

	it("starts another watcher after a while, and takes its word", () => {
		const { monitor, watchers, running } = monitored();
		monitor.start();
		running().onEnd();
		vi.advanceTimersByTime(RETRY_MS - 1);
		expect(watchers).toHaveLength(1);

		vi.advanceTimersByTime(1);
		expect(watchers).toHaveLength(2);
		expect(monitor.snapshot()).toEqual({ status: "unreadable", denied: false });

		running().onReport(tabs(["api", "idle"]));
		expect(monitor.snapshot()).toMatchObject({ status: "ok" });
	});

	it("still says that macOS refused when the next watcher ends with the same words", () => {
		const { monitor, running } = monitored();
		monitor.start();
		running().onReport(DENIED);
		running().onEnd();
		vi.advanceTimersByTime(RETRY_MS);

		running().onReport(DENIED);
		running().onEnd();
		expect(monitor.snapshot()).toEqual({ status: "unreadable", denied: true });
	});

	it("waits twice as long after each watcher that came to nothing, up to a limit", () => {
		const { monitor, watchers, running } = monitored();
		monitor.start();

		const waits: number[] = [];
		for (let attempt = 0; attempt < 6; attempt++) {
			running().onEnd();
			const started = watchers.length;
			let waited = 0;
			while (watchers.length === started) {
				vi.advanceTimersByTime(1_000);
				waited += 1_000;
			}

			waits.push(waited);
		}

		expect(waits).toEqual([5_000, 10_000, 20_000, 40_000, 60_000, 60_000]);
	});

	it("waits the short time again once a watcher has read something", () => {
		const { monitor, watchers, running } = monitored();
		monitor.start();
		running().onEnd();
		vi.advanceTimersByTime(RETRY_MS);
		running().onEnd();
		vi.advanceTimersByTime(2 * RETRY_MS);
		expect(watchers).toHaveLength(3);

		running().onReport("off");
		running().onEnd();
		vi.advanceTimersByTime(RETRY_MS);
		expect(watchers).toHaveLength(4);
	});

	it("takes a watcher that goes silent for stuck: stops it, and starts another", () => {
		const { monitor, watchers, running } = monitored();
		monitor.start();
		const first = running();
		first.onReport(tabs(["api", "working"]));

		// A report that says the same again still shows that the watcher is alive.
		vi.advanceTimersByTime(SILENCE_MS - 1);
		first.onReport(tabs(["api", "working"]));
		vi.advanceTimersByTime(SILENCE_MS - 1);
		expect(first.stopped).toBe(false);
		expect(monitor.snapshot()).toMatchObject({ status: "ok" });

		vi.advanceTimersByTime(1);
		expect(first.stopped).toBe(true);
		expect(monitor.snapshot()).toEqual({ status: "unreadable", denied: false });

		vi.advanceTimersByTime(RETRY_MS);
		expect(watchers).toHaveLength(2);
	});

	it("gives a watcher that never says anything the same time", () => {
		const { monitor, running } = monitored();
		monitor.start();
		vi.advanceTimersByTime(SILENCE_MS);
		expect(running().stopped).toBe(true);
		expect(monitor.snapshot()).toEqual({ status: "unreadable", denied: false });
	});

	it("no longer listens to a watcher it has given up on", () => {
		const { monitor, watchers, running } = monitored();
		monitor.start();
		const first = running();
		vi.advanceTimersByTime(SILENCE_MS);

		first.onReport(tabs(["api", "working"]));
		first.onEnd();
		expect(monitor.snapshot()).toEqual({ status: "unreadable", denied: false });

		// Its end is not counted a second time either: one watcher follows, after the short wait.
		vi.advanceTimersByTime(RETRY_MS);
		expect(watchers).toHaveLength(2);
	});

	it("stops the watcher when it is stopped, drops what it knew, and asks nothing more", () => {
		const { monitor, watchers, running, seen } = monitored();
		monitor.start();
		const first = running();
		first.onReport(tabs(["api", "working"]));

		monitor.stop();
		expect(first.stopped).toBe(true);
		expect(monitor.snapshot()).toEqual({ status: "loading" });
		expect(seen.at(-1)).toEqual({ status: "loading" });

		first.onReport(tabs(["api", "idle"]));
		first.onEnd();
		vi.advanceTimersByTime(10 * MAX_RETRY_MS);
		expect(monitor.snapshot()).toEqual({ status: "loading" });
		expect(watchers).toHaveLength(1);
	});

	it("does not start again by itself when it is stopped while waiting to", () => {
		const { monitor, watchers, running } = monitored();
		monitor.start();
		running().onEnd();
		monitor.stop();
		vi.advanceTimersByTime(10 * MAX_RETRY_MS);
		expect(watchers).toHaveLength(1);
		expect(monitor.snapshot()).toEqual({ status: "loading" });
	});

	it("starts afresh after a stop: at once, and with the same report read anew", () => {
		const { monitor, watchers, running } = monitored();
		monitor.start();
		running().onReport(tabs(["api", "working"]));
		monitor.stop();

		monitor.start();
		expect(watchers).toHaveLength(2);
		running().onReport(tabs(["api", "working"]));
		expect(monitor.snapshot()).toMatchObject({ status: "ok", tabs: [{ title: "api" }] });
	});

	it("copes with a watcher that ends as it is started", () => {
		const logged: string[] = [];
		const note = (...data: unknown[]) => void logged.push(String(data[0]));
		let started = 0;
		let stopped = 0;
		const monitor = new ITermMonitor({
			watch: ({ onEnd }) => {
				started += 1;
				onEnd();
				return () => void (stopped += 1);
			},
			retryMs: RETRY_MS,
			maxRetryMs: MAX_RETRY_MS,
			silenceTimeoutMs: SILENCE_MS,
			log: { debug: note, info: note, warn: note, error: note },
		});

		monitor.start();
		expect(monitor.snapshot()).toEqual({ status: "unreadable", denied: false });
		expect(started).toBe(1);

		vi.advanceTimersByTime(RETRY_MS);
		expect(started).toBe(2);
		expect(stopped).toBe(2);
	});

	it("logs what it sees once, counts and no titles", () => {
		const { monitor, running, logged } = monitored();
		monitor.start();
		running().onReport(tabs(["secret project", "working"], ["another one", "working"], ["third", "done"], ["odd", "Compiling"]));
		running().onReport(tabs(["secret project renamed", "working"], ["another one", "working"], ["third", "done"], ["odd", "Compiling"]));
		expect(logged).toEqual(["iTerm: 4 tabs with a status: 1 done, 2 working, 1 other"]);

		running().onReport(tabs(["-zsh", ""]));
		running().onReport("off");
		expect(logged.slice(1)).toEqual(["iTerm: no tab has a status", "iTerm is not running"]);
	});

	it("survives a subscriber that fails", () => {
		const { monitor, running, logged, seen } = monitored();
		monitor.subscribe(() => {
			throw new Error("cannot draw");
		});
		monitor.start();
		expect(() => running().onReport(tabs(["api", "idle"]))).not.toThrow();
		expect(seen).toHaveLength(1);
		expect(logged).toContain("A subscriber to iTerm's tabs failed");
	});
});
