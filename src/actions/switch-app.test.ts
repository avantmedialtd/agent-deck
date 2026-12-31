import { readFileSync } from "node:fs";

import type { DialDownEvent, DialRotateEvent, WillAppearEvent, WillDisappearEvent } from "@elgato/streamdeck";
import { describe, expect, it } from "vitest";

import { SWITCH_ACTION_UUID } from "../config";
import type { Switcher, SwitchFace } from "../switcher/switcher";
import { SwitchAppAction } from "./switch-app";

const PLUGIN = "uk.avantmedia.agent-deck.sdPlugin";
const LOG = { debug() {}, info() {}, warn() {}, error() {} };

type Feedback = Record<string, unknown>;

/** Builds the action with one visible dial, and records what its switcher is told and what the dial shows. */
function setUp() {
	const calls: unknown[] = [];
	const shown: Feedback[] = [];
	let show: (face: SwitchFace) => void = () => {};
	const switcher = {
		subscribe: (listener: typeof show) => void (show = listener),
		start: () => void calls.push("start"),
		stop: () => void calls.push("stop"),
		turn: (ticks: number) => void calls.push(ticks),
		press: () => void calls.push("press"),
	};
	const action = new SwitchAppAction(switcher as unknown as Switcher, LOG);
	const dial = { id: "a", isDial: () => true, setFeedback: async (feedback: Feedback) => void shown.push(feedback) };
	Object.defineProperty(action, "actions", { value: [dial] });
	return { action, calls, shown, show: (face: SwitchFace) => show(face) };
}

describe("SwitchAppAction", () => {
	it("is in the manifest, for dials, with a layout that has every item it draws", () => {
		const manifest = JSON.parse(readFileSync(`${PLUGIN}/manifest.json`, "utf8"));
		const entry = manifest.Actions.find((candidate: { UUID: string }) => candidate.UUID === SWITCH_ACTION_UUID);
		expect(entry.Controllers).toEqual(["Encoder"]);

		const layout = JSON.parse(readFileSync(`${PLUGIN}/${entry.Encoder.layout}`, "utf8"));
		const { shown, show } = setUp();
		show({ kind: "idle" });
		expect(layout.items.map((item: { key: string }) => item.key).sort()).toEqual(Object.keys(shown[0]).sort());
	});

	it("runs the switcher while a dial is visible, and hands turns and presses on", async () => {
		const { action, calls } = setUp();
		const event = { action: { id: "a" }, payload: { ticks: -2 } };
		await action.onWillAppear(event as unknown as WillAppearEvent);
		action.onDialRotate(event as unknown as DialRotateEvent);
		action.onDialDown(event as unknown as DialDownEvent);
		action.onWillDisappear(event as unknown as WillDisappearEvent);
		expect(calls).toEqual(["start", -2, "press", "stop"]);
	});

	it("draws the chosen application between its neighbours, and alone once it is in front", () => {
		const { shown, show } = setUp();
		const app = { name: "Editor", large: "AAAA", small: "aaaa" };
		show({ kind: "choosing", app, previous: { name: "Mail", small: "bbbb" }, next: { name: "Notes", small: "cccc" } });
		show({ kind: "switched", app });
		const drawn = { app: "data:image/png;base64,AAAA", name: "Editor" };
		expect(shown).toEqual([
			{
				...drawn,
				previous: { enabled: true, value: "data:image/png;base64,bbbb" },
				next: { enabled: true, value: "data:image/png;base64,cccc" },
			},
			{ ...drawn, previous: { enabled: false }, next: { enabled: false } },
		]);
	});

	it("says when it failed", () => {
		const { shown, show } = setUp();
		show({ kind: "failed" });
		expect(shown[0].name).toBe("FAILED");
	});
});
