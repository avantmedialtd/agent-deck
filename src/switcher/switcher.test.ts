import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { App, SwitchAnswer, SwitchRequest } from "./helper";
import { Switcher, type SwitchFace } from "./switcher";

const LOG = { debug() {}, info() {}, warn() {}, error() {} };
const SETTLE_MS = 600;
const SHOW_MS = 2_000;

/** Stands in for the script and the system, with applications named by letters, the last used first. */
function setUp({ names = "ABCDE", front = true, activates = true }: { names?: string; front?: boolean; activates?: boolean } = {}) {
	const apps: App[] = [...names].map((name, index) => ({ pid: index + 1, name, bundle: `/${name}.app` }));
	const state = { asked: [] as string[], activated: [] as string[], faces: [] as SwitchFace[], starts: 0, stops: 0, delay: 0, icons: true, end: () => {} };
	const switcher = new Switcher({
		startHelper: (onEnd) => {
			state.starts++;
			state.end = onEnd;
			let reject = (_error: Error): void => {};
			return {
				ask: (request: SwitchRequest) => {
					state.asked.push(request.do);
					return new Promise<SwitchAnswer>((resolve, refuse) => {
						reject = refuse;
						const answer = request.do === "list" ? { apps, front } : state.icons ? { large: `L${request.pid}`, small: `S${request.pid}` } : { error: "oops" };
						if (state.delay === 0) {
							resolve(answer);
						} else {
							setTimeout(() => resolve(answer), state.delay);
						}
					});
				},
				stop: () => {
					state.stops++;
					reject(new Error("the script ended"));
				},
			};
		},
		activate: async (app) => (state.activated.push(app.name), activates),
		settleMs: SETTLE_MS,
		showMs: SHOW_MS,
		log: LOG,
	});
	switcher.subscribe((face) => void state.faces.push(face));
	const turn = async (ticks: number): Promise<void> => {
		switcher.turn(ticks);
		await vi.advanceTimersByTimeAsync(1);
	};
	const chosen = (): unknown => {
		const face = state.faces.at(-1);
		return face?.kind === "choosing" ? [face.previous?.name, face.app.name, face.next?.name] : face?.kind;
	};
	return { state, switcher, turn, chosen };
}

describe("Switcher", () => {
	beforeEach(() => void vi.useFakeTimers());
	afterEach(() => void vi.useRealTimers());

	it("starts next to the active application, and goes round at the ends", async () => {
		const { turn, chosen } = setUp();
		await turn(1);
		expect(chosen()).toEqual(["A", "B", "C"]);
		await turn(3);
		expect(chosen()).toEqual(["D", "E", "A"]);
		await turn(1);
		expect(chosen()).toEqual(["E", "A", "B"]);
		await turn(-1);
		expect(chosen()).toEqual(["D", "E", "A"]);
		await turn(-11);
		expect(chosen()).toEqual(["C", "D", "E"]);
	});

	it("switches once the dial rests, not before, and then clears the strip", async () => {
		const { state, turn, chosen } = setUp();
		await turn(1);
		await vi.advanceTimersByTimeAsync(SETTLE_MS - 10);
		await turn(1);
		await vi.advanceTimersByTimeAsync(SETTLE_MS - 10);
		expect(state.activated).toEqual([]);
		await vi.advanceTimersByTimeAsync(10);
		expect(state.activated).toEqual(["C"]);
		expect(state.faces.at(-1)).toEqual({ kind: "switched", app: { name: "C", large: "L3", small: "S3" } });
		await vi.advanceTimersByTimeAsync(SHOW_MS);
		expect(chosen()).toBe("idle");
		expect(state.activated).toEqual(["C"]);
	});

	it("switches at once at a press, and only once", async () => {
		const { state, switcher, turn } = setUp();
		await turn(2);
		switcher.press();
		await vi.advanceTimersByTimeAsync(1);
		expect(state.activated).toEqual(["C"]);
		await vi.advanceTimersByTimeAsync(SETTLE_MS * 2);
		switcher.press();
		await vi.advanceTimersByTimeAsync(SETTLE_MS * 2);
		expect(state.activated).toEqual(["C"]);
	});

	it("takes in the turn before a press that comes while the applications are still being listed", async () => {
		const { state, switcher } = setUp();
		state.delay = 50;
		switcher.turn(1);
		switcher.turn(1);
		switcher.press();
		await vi.advanceTimersByTimeAsync(500);
		expect(state.activated).toEqual(["C"]);
		expect(state.asked.filter((asked) => asked === "list")).toHaveLength(1);
	});

	it("leaves everything as it is when the dial is turned back to the active application", async () => {
		const { state, turn, chosen } = setUp();
		await turn(1);
		await turn(-1);
		await vi.advanceTimersByTimeAsync(SETTLE_MS);
		expect(state.activated).toEqual([]);
		expect(chosen()).toBe("idle");
	});

	it("begins with the first application when the active one is not among them", async () => {
		const right = setUp({ front: false });
		await right.turn(1);
		expect(right.chosen()).toEqual(["E", "A", "B"]);
		await vi.advanceTimersByTimeAsync(SETTLE_MS);
		expect(right.state.activated).toEqual(["A"]);

		const left = setUp({ front: false });
		await left.turn(-1);
		expect(left.chosen()).toEqual(["D", "E", "A"]);
	});

	it("shows no neighbour twice", async () => {
		const two = setUp({ names: "AB" });
		await two.turn(1);
		expect(two.chosen()).toEqual([undefined, "B", "A"]);
		const one = setUp({ names: "A" });
		await one.turn(1);
		expect(one.chosen()).toEqual([undefined, "A", undefined]);
	});

	it("shows the names before it has the icons", async () => {
		const { state, turn } = setUp({ names: "AB" });
		await turn(1);
		expect(state.faces).toEqual([
			{ kind: "choosing", app: { name: "B" }, previous: undefined, next: { name: "A" } },
			{ kind: "choosing", app: { name: "B", large: "L2", small: "S2" }, previous: undefined, next: { name: "A", large: "L1", small: "S1" } },
		]);
	});

	it("asks for the applications anew for each choice, and for an icon once", async () => {
		const { state, turn } = setUp({ names: "ABC" });
		await turn(1);
		await vi.advanceTimersByTimeAsync(SETTLE_MS + SHOW_MS);
		await turn(1);
		expect(state.asked.filter((asked) => asked === "list")).toHaveLength(2);
		expect(state.asked.filter((asked) => asked === "icon")).toHaveLength(3);
	});

	it("asks again for an icon it did not get", async () => {
		const { state, turn } = setUp({ names: "AB" });
		state.icons = false;
		await turn(1);
		expect(state.faces.at(-1)).toMatchObject({ kind: "choosing", app: { name: "B" } });
		state.icons = true;
		await turn(1);
		expect(state.faces.at(-1)).toMatchObject({ kind: "choosing", app: { name: "A", large: "L1" }, next: { large: "L2" } });
	});

	it("says when it failed, and works again at the next turn", async () => {
		const { state, turn, chosen } = setUp({ activates: false });
		await turn(1);
		await vi.advanceTimersByTimeAsync(SETTLE_MS);
		expect(chosen()).toBe("failed");
		await turn(1);
		expect(chosen()).toEqual(["A", "B", "C"]);

		const none = setUp({ names: "" });
		await none.turn(1);
		expect(none.chosen()).toBe("failed");
		expect(state.starts).toBe(1);
	});

	it("starts the script again when it has ended", async () => {
		const { state, switcher, turn } = setUp();
		switcher.start();
		switcher.start();
		expect(state.starts).toBe(1);
		state.end();
		await turn(1);
		expect(state.starts).toBe(2);
	});

	it("drops a choice when the dial goes out of sight, and works when it is back at once", async () => {
		const { state, switcher, turn, chosen } = setUp();
		switcher.start();
		await turn(1);
		switcher.stop();
		await vi.advanceTimersByTimeAsync(SETTLE_MS + SHOW_MS);
		expect(state.activated).toEqual([]);

		switcher.start();
		state.delay = 50;
		switcher.turn(3);
		await vi.advanceTimersByTimeAsync(10);
		state.faces.length = 0;
		switcher.stop();
		switcher.start();
		switcher.turn(1);
		await vi.advanceTimersByTimeAsync(400);
		// Once with the names, and once more with the icons; nothing of the turn before.
		expect(state.faces).toHaveLength(2);
		expect(chosen()).toEqual(["A", "B", "C"]);
		expect(state.stops).toBe(2);
	});
});
