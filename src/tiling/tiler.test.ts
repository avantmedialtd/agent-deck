import { describe, expect, it } from "vitest";

import { helperCommand, type StartTileHelper, type TileAnswer, type TileRequest } from "./helper";
import type { Rect } from "./plan";
import { Tiler } from "./tiler";

const LOG = { debug() {}, info() {}, warn() {}, error() {} };
const SCREENS: Rect[] = [
	{ x: 1000, y: 0, width: 1000, height: 800 },
	{ x: 0, y: 0, width: 1000, height: 800 },
];

/** Stands in for the script and the one window it finds, which is never narrower than `minWidth`. */
function desktop({ minWidth = 0, refuse }: { minWidth?: number; refuse?: TileAnswer } = {}) {
	const state = { window: { x: 100, y: 100, width: 700, height: 300 }, starts: 0, stops: 0, placed: [] as number[], end: () => {} };
	const start: StartTileHelper = (onEnd) => {
		state.starts++;
		state.end = onEnd;
		return {
			ask: async (request: TileRequest) => {
				if (refuse) {
					return refuse;
				}

				if (request.do === "look") {
					return { window: { ...state.window }, same: state.placed.length > 0, screens: SCREENS };
				}

				const width = Math.max(request.frame.width, minWidth);
				state.window = { ...request.frame, width, x: request.frame.x - (request.right ? width - request.frame.width : 0) };
				state.placed.push(request.frame.x);
				return { window: { ...state.window } };
			},
			stop: () => void state.stops++,
		};
	};
	return { state, tiler: new Tiler(start, LOG) };
}

describe("Tiler", () => {
	it("walks a window over both displays and back", async () => {
		const { state, tiler } = desktop();
		for (const ticks of [1, 1, 1, 1, -1]) {
			await tiler.turn(ticks);
		}
		expect(state.placed).toEqual([500, 1000, 1500, 1500, 1000]);
		expect(state.starts).toBe(1);
	});

	it("does the same with a window that will not be as narrow as a half", async () => {
		const { state, tiler } = desktop({ minWidth: 650 });
		for (const ticks of [1, 1, 1, -1, -1]) {
			await tiler.turn(ticks);
		}
		expect(state.placed).toEqual([500, 1000, 1500, 1000, 500]);
	});

	it("adds up the turns that come in while it is busy, and loses none", async () => {
		const { state, tiler } = desktop();
		const results = await Promise.all([tiler.turn(1), tiler.turn(1), tiler.turn(1)]);
		expect(state.placed.at(-1)).toBe(1500);
		expect(results[0]).toEqual({ kind: "tiled", half: 3, screens: 2 });
	});

	it("says why nothing was moved", async () => {
		expect(await desktop({ refuse: { none: "denied" } }).tiler.turn(1)).toEqual({ kind: "denied" });
		expect(await desktop({ refuse: { none: "window" } }).tiler.turn(1)).toEqual({ kind: "none" });
		expect(await desktop({ refuse: { none: "error", message: "oops" } }).tiler.turn(1)).toEqual({ kind: "failed" });
	});

	it("starts the script again when it has ended, and stops it once", async () => {
		const { state, tiler } = desktop();
		tiler.start();
		tiler.start();
		expect(state.starts).toBe(1);
		state.end();
		await tiler.turn(1);
		expect(state.starts).toBe(2);
		tiler.stop();
		tiler.stop();
		expect(state.stops).toBe(1);
	});
});

describe("helperCommand", () => {
	const node = (program: string, timeoutMs = 5_000, onEnd = (): void => {}) =>
		helperCommand(process.execPath, ["-e", program], timeoutMs)(onEnd);

	it("answers what is asked, also before the program is ready", async () => {
		const helper = node(`console.log('{"ready":true}');
			require("readline").createInterface({ input: process.stdin }).on("line", (l) => console.log(JSON.stringify({ none: JSON.parse(l).do })));`);
		expect(await helper.ask({ do: "look" })).toEqual({ none: "look" });
		expect(await helper.ask({ do: "look" })).toEqual({ none: "look" });
		helper.stop();
	});

	it("rejects when the program ends, cannot be started, or does not answer, and says that it ended", async () => {
		await expect(node("process.exit(0)").ask({ do: "look" })).rejects.toThrow("ended");
		await expect(helperCommand("/nowhere/no-such-program", [], 5_000)(() => {}).ask({ do: "look" })).rejects.toThrow("ended");
		let ended = (): void => {};
		const end = new Promise<void>((resolve) => (ended = resolve));
		await expect(node("setInterval(() => {}, 1000)", 100, ended).ask({ do: "look" })).rejects.toThrow("did not answer");
		await end;
	});
});
