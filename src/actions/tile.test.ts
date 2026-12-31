import { readFileSync } from "node:fs";

import type { DialRotateEvent, WillAppearEvent, WillDisappearEvent } from "@elgato/streamdeck";
import { describe, expect, it } from "vitest";

import { TILE_ACTION_UUID } from "../config";
import type { Tiler, TileResult } from "../tiling/tiler";
import { TileAction } from "./tile";

const LOG = { debug() {}, info() {}, warn() {}, error() {} };

/** Builds the action with one visible dial, and records what its tiler is told and what the dial shows. */
function setUp(result: TileResult) {
	const calls: unknown[] = [];
	const shown: string[] = [];
	const tiler = {
		start: () => void calls.push("start"),
		stop: () => void calls.push("stop"),
		turn: async (ticks: number) => (calls.push(ticks), result),
	};
	const action = new TileAction(tiler as unknown as Tiler, LOG);
	const dial = {
		id: "a",
		isDial: () => true,
		setFeedback: async (feedback: Record<string, string>) =>
			void shown.push(Buffer.from(feedback["full-canvas"].split("base64,")[1], "base64").toString()),
	};
	Object.defineProperty(action, "actions", { value: [dial] });
	return { action, calls, shown };
}

describe("TileAction", () => {
	it("is in the manifest, for dials", () => {
		const manifest = JSON.parse(readFileSync("uk.avantmedia.agent-deck.sdPlugin/manifest.json", "utf8"));
		const entry = manifest.Actions.find((candidate: { UUID: string }) => candidate.UUID === TILE_ACTION_UUID);
		expect(entry.Controllers).toEqual(["Encoder"]);
	});

	it("runs the tiler while a dial is visible, and hands the turns on", async () => {
		const { action, calls, shown } = setUp({ kind: "tiled", half: 2, screens: 2 });
		const event = { action: { id: "a" }, payload: { ticks: -2 } };
		await action.onWillAppear(event as unknown as WillAppearEvent);
		await action.onDialRotate(event as unknown as DialRotateEvent);
		action.onWillDisappear(event as unknown as WillDisappearEvent);
		expect(calls).toEqual(["start", -2, "stop"]);
		expect(shown.at(-1)).toContain("#58a6ff");
	});

	it("says when macOS does not allow it", async () => {
		const { action, shown } = setUp({ kind: "denied" });
		await action.onDialRotate({ payload: { ticks: 1 } } as unknown as DialRotateEvent);
		expect(shown.at(-1)).toContain("NO ACCESS");
	});
});
