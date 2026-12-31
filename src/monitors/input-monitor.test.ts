import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { InputMonitor } from "./input-monitor";
import type { Answer } from "./m1ddc";

const FAILED: Answer<never> = { kind: "failed", reason: "no valid reply" };
const input = (value: number): Answer<number> => ({ kind: "ok", value });

beforeEach(() => void vi.useFakeTimers());
afterEach(() => void vi.useRealTimers());

/** Builds a monitor around a stand-in for m1ddc, which answers with `state` and records what it is asked. */
function build() {
	const state: { read: Answer<number>; write: Answer<void> } = { read: input(19), write: { kind: "ok", value: undefined } };
	const calls: string[] = [];
	const log: string[] = [];
	/** While set, what is asked waits for {@link release}. */
	let gate: Promise<void> | undefined;
	let open = (): void => {};
	const say = (message: unknown) => void log.push(String(message));
	const monitor = new InputMonitor({
		m1ddc: {
			getInput: async (serial) => {
				calls.push(`get ${serial}`);
				const answer = state.read;
				await gate;
				return answer;
			},
			setInput: async (serial, code) => {
				calls.push(`set ${serial} ${code}`);
				await gate;
				return state.write;
			},
		},
		pollMs: 5_000,
		settleMs: 3_000,
		log: { debug() {}, info: say, warn: say, error: say },
	});
	let changes = 0;
	monitor.subscribe(() => void (changes += 1));
	return {
		monitor,
		state,
		calls,
		log,
		changes: () => changes,
		hold: () => void (gate = new Promise((resolve) => (open = resolve))),
		release: async () => {
			gate = undefined;
			open();
			await vi.advanceTimersByTimeAsync(0);
		},
	};
}

describe("InputMonitor", () => {
	it("asks nothing until a monitor is watched, then at once and at intervals", async () => {
		const { monitor, calls, state, changes } = build();
		await vi.advanceTimersByTimeAsync(20_000);
		expect(calls).toEqual([]);
		expect(monitor.snapshot("A")).toEqual({ status: "loading" });

		monitor.watch("keys", ["A"]);
		await vi.advanceTimersByTimeAsync(0);
		expect(monitor.snapshot("A")).toEqual({ status: "ok", input: 19, stale: false });

		state.read = input(17);
		await vi.advanceTimersByTimeAsync(5_000);
		expect(monitor.snapshot("A")).toEqual({ status: "ok", input: 17, stale: false });

		await vi.advanceTimersByTimeAsync(5_000);
		expect(calls).toHaveLength(3);
		expect(changes()).toBe(2);
	});

	it("asks a monitor once however often it is named, and stops when it no longer is", async () => {
		const { monitor, calls } = build();
		monitor.watch("keys", ["A", "A"]);
		monitor.watch("keys", ["A", "B"]);
		await vi.advanceTimersByTimeAsync(0);
		expect(calls).toEqual(["get A", "get B"]);

		monitor.watch("keys", ["B"]);
		await vi.advanceTimersByTimeAsync(5_000);
		expect(calls).toEqual(["get A", "get B", "get B"]);
		expect(monitor.snapshot("A")).toEqual({ status: "loading" });

		monitor.watch("keys", []);
		await vi.advanceTimersByTimeAsync(20_000);
		expect(calls).toHaveLength(3);
		expect(vi.getTimerCount()).toBe(0);
	});

	it("goes on watching a monitor for as long as anybody wants it watched", async () => {
		const { monitor, calls } = build();
		monitor.watch("keys", ["A"]);
		monitor.watch("dials", ["A", "B"]);
		await vi.advanceTimersByTimeAsync(0);
		expect(calls).toEqual(["get A", "get B"]);

		monitor.watch("keys", []);
		await vi.advanceTimersByTimeAsync(5_000);
		expect(calls).toEqual(["get A", "get B", "get A", "get B"]);

		monitor.watch("dials", []);
		expect(vi.getTimerCount()).toBe(0);
	});

	it("drops a reading that arrives after the monitor was let go", async () => {
		const { monitor, hold, release, changes } = build();
		hold();
		monitor.watch("keys", ["A"]);
		monitor.watch("keys", []);
		await release();
		expect(changes()).toBe(0);
		expect(vi.getTimerCount()).toBe(0);
	});

	it("shows a switch at once, and leaves the monitor time for it before asking again", async () => {
		const { monitor, calls, state } = build();
		monitor.watch("keys", ["A"]);
		await vi.advanceTimersByTimeAsync(0);
		expect(await monitor.switchTo("A", 17)).toBe(true);
		expect(monitor.snapshot("A")).toEqual({ status: "ok", input: 17, stale: false });

		await vi.advanceTimersByTimeAsync(2_999);
		expect(calls).toEqual(["get A", "set A 17"]);

		// The monitor went back, as one may that finds no signal on the input.
		state.read = input(19);
		await vi.advanceTimersByTimeAsync(1);
		expect(monitor.snapshot("A")).toEqual({ status: "ok", input: 19, stale: false });
	});

	it("does not let a reading from before a switch undo it", async () => {
		const { monitor, hold, release, calls } = build();
		hold();
		monitor.watch("keys", ["A"]);
		const switched = monitor.switchTo("A", 17);
		await release();
		await switched;
		expect(monitor.snapshot("A")).toEqual({ status: "ok", input: 17, stale: false });

		await vi.advanceTimersByTimeAsync(3_000);
		expect(calls).toEqual(["get A", "set A 17", "get A"]);
	});

	it("remembers a switch when its page is left and come back to before the monitor is through with it", async () => {
		const { monitor, calls } = build();
		monitor.watch("keys", ["A"]);
		await vi.advanceTimersByTimeAsync(0);
		await monitor.switchTo("A", 17);
		monitor.watch("keys", []);
		await vi.advanceTimersByTimeAsync(1_000);
		monitor.watch("keys", ["A"]);
		expect(monitor.snapshot("A")).toEqual({ status: "ok", input: 17, stale: false });
		await vi.advanceTimersByTimeAsync(1_999);
		expect(calls).toEqual(["get A", "set A 17"]);
		await vi.advanceTimersByTimeAsync(1);
		expect(calls).toEqual(["get A", "set A 17", "get A"]);

		// Once that is over, coming back starts with a reading like the first time.
		monitor.watch("keys", []);
		monitor.watch("keys", ["A"]);
		expect(monitor.snapshot("A")).toEqual({ status: "loading" });
		expect(calls).toHaveLength(4);
	});

	it("shows a switch that gets through after its page was left and come back to", async () => {
		const { monitor, hold, release, calls } = build();
		monitor.watch("keys", ["A"]);
		await vi.advanceTimersByTimeAsync(0);
		hold();
		const switched = monitor.switchTo("A", 17);
		monitor.watch("keys", []);
		monitor.watch("keys", ["A"]);
		await release();
		await switched;
		expect(monitor.snapshot("A")).toEqual({ status: "ok", input: 17, stale: false });
		expect(calls).toEqual(["get A", "set A 17"]);
		await vi.advanceTimersByTimeAsync(3_000);
		expect(calls.at(-1)).toBe("get A");
	});

	it("shows the last of several switches, and asks once after them", async () => {
		const { monitor, calls } = build();
		monitor.watch("keys", ["A"]);
		await vi.advanceTimersByTimeAsync(0);
		await Promise.all([monitor.switchTo("A", 17), monitor.switchTo("A", 15)]);
		expect(monitor.snapshot("A")).toEqual({ status: "ok", input: 15, stale: false });
		await vi.advanceTimersByTimeAsync(3_000);
		expect(calls).toEqual(["get A", "set A 17", "set A 15", "get A"]);
	});

	it("says when a switch failed, keeps what is known and asks again", async () => {
		const { monitor, state, calls, log } = build();
		monitor.watch("keys", ["A"]);
		await vi.advanceTimersByTimeAsync(0);
		state.write = FAILED;
		expect(await monitor.switchTo("A", 17)).toBe(false);
		expect(monitor.snapshot("A")).toEqual({ status: "ok", input: 19, stale: false });
		expect(log.at(-1)).toMatch(/Could not switch.*no valid reply/);
		await vi.advanceTimersByTimeAsync(3_000);
		expect(calls.at(-1)).toBe("get A");
	});

	it("switches a monitor nobody watches, and starts no watching by it", async () => {
		const { monitor, calls } = build();
		expect(await monitor.switchTo("A", 17)).toBe(true);
		await vi.advanceTimersByTimeAsync(20_000);
		expect(calls).toEqual(["set A 17"]);
	});

	it("keeps what a monitor last said while it does not answer, and logs that once", async () => {
		const { monitor, state, log } = build();
		monitor.watch("keys", ["A"]);
		await vi.advanceTimersByTimeAsync(0);
		state.read = FAILED;
		await vi.advanceTimersByTimeAsync(15_000);
		expect(monitor.snapshot("A")).toEqual({ status: "ok", input: 19, stale: true });
		expect(log.filter((entry) => entry.includes("Could not read"))).toHaveLength(1);

		state.read = input(19);
		await vi.advanceTimersByTimeAsync(5_000);
		expect(monitor.snapshot("A")).toEqual({ status: "ok", input: 19, stale: false });
	});

	it("tells a monitor that never answered from a program that is not there", async () => {
		const { monitor, state } = build();
		state.read = FAILED;
		monitor.watch("keys", ["A"]);
		await vi.advanceTimersByTimeAsync(0);
		expect(monitor.snapshot("A")).toEqual({ status: "unavailable" });
		state.read = { kind: "missing" };
		await vi.advanceTimersByTimeAsync(5_000);
		expect(monitor.snapshot("A")).toEqual({ status: "missing" });
	});
});
