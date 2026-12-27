import { describe, expect, it } from "vitest";

import { KeySwitch } from "./key-switch";

/** Builds a switch that records what it does. */
function recorded(): { keys: KeySwitch; calls: string[] } {
	const calls: string[] = [];
	return {
		keys: new KeySwitch(
			() => void calls.push("on"),
			() => void calls.push("off"),
		),
		calls,
	};
}

describe("KeySwitch", () => {
	it("does nothing until a key appears", () => {
		expect(recorded().calls).toEqual([]);
	});

	it("turns on at the first key, and not again at the next", () => {
		const { keys, calls } = recorded();
		keys.appear("first");
		keys.appear("second");
		expect(calls).toEqual(["on"]);
	});

	it("turns off when the last key is gone, not before", () => {
		const { keys, calls } = recorded();
		keys.appear("first");
		keys.appear("second");
		keys.disappear("first");
		expect(calls).toEqual(["on"]);

		keys.disappear("second");
		expect(calls).toEqual(["on", "off"]);
	});

	it("turns on again at a key that appears after the last one went", () => {
		const { keys, calls } = recorded();
		keys.appear("first");
		keys.disappear("first");
		keys.appear("first");
		expect(calls).toEqual(["on", "off", "on"]);
	});

	it("takes a key that appears twice for one key", () => {
		const { keys, calls } = recorded();
		keys.appear("first");
		keys.appear("first");
		keys.disappear("first");
		expect(calls).toEqual(["on", "off"]);
	});

	it("is not turned off by a key it never saw, nor twice by one that goes twice", () => {
		const { keys, calls } = recorded();
		keys.disappear("stranger");
		expect(calls).toEqual([]);

		keys.appear("first");
		keys.disappear("stranger");
		expect(calls).toEqual(["on"]);

		keys.disappear("first");
		keys.disappear("first");
		expect(calls).toEqual(["on", "off"]);
	});
});
