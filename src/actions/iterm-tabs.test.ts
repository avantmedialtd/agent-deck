import { readFileSync } from "node:fs";

import type { KeyDownEvent, WillAppearEvent, WillDisappearEvent } from "@elgato/streamdeck";
import { describe, expect, it } from "vitest";

import { ITERM_TAB_ACTION_UUID } from "../config";
import type { ITermMonitor, ITermSnapshot } from "../iterm/iterm-monitor";
import type { SelectResult } from "../iterm/select";
import { ITermTabAction, type ITermTabKeys, numberKeys } from "./iterm-tabs";

const LOG = { debug() {}, info() {}, warn() {}, error() {} };

/** Four tabs with a status, as iTerm's tab bar has them. */
const TABS: ITermSnapshot = {
	status: "ok",
	tabs: [
		{ sessionId: "session-1", title: "Lighthouse (claude)", status: "done" },
		{ sessionId: "session-2", title: "Paperwork (claude)", status: "working" },
		{ sessionId: "session-3", title: "list (claude)", status: "idle" },
		{ sessionId: "session-4", title: "review (opencode)", status: "waiting" },
	],
};

/** Stands in for a monitor, and records what is asked of it. */
function fakeMonitor(snapshot: ITermSnapshot = TABS) {
	const calls: string[] = [];
	const listeners: (() => void)[] = [];
	const state = { snapshot };
	const monitor = {
		snapshot: (): ITermSnapshot => state.snapshot,
		subscribe: (listener: () => void) => {
			listeners.push(listener);
			return () => {};
		},
		start: () => void calls.push("start"),
		stop: () => void calls.push("stop"),
	};
	return {
		monitor: monitor as unknown as ITermMonitor,
		calls,
		/** Makes the monitor know something else, and say so. */
		change: (next: ITermSnapshot) => {
			state.snapshot = next;
			listeners.forEach((listener) => listener());
		},
		throwing: () => {
			monitor.snapshot = () => {
				throw new Error("cannot be read");
			};
		},
	};
}

/** Builds an action around a stand-in for the monitor, and records which sessions it was asked to select. */
function build(rest: Partial<ITermTabKeys> & { snapshot?: ITermSnapshot; selects?: SelectResult } = {}) {
	const fake = fakeMonitor(rest.snapshot);
	const selected: (string | undefined)[] = [];
	const action = new ITermTabAction({
		monitor: fake.monitor,
		select: async (sessionId) => {
			selected.push(sessionId);
			return rest.selects ?? "session";
		},
		log: LOG,
		...rest,
	});
	return { action, selected, ...fake };
}

/** A key on the deck, and the images it was sent. */
type Key = { id: string; device: { id: string }; coordinates?: { row: number; column: number }; isKey: () => boolean; images: string[] };

/** Builds a key at a place of a device. */
function key(id: string, row: number, column: number, device = "deck"): Key & { setImage: (image: string) => Promise<void> } {
	const images: string[] = [];
	return {
		id,
		device: { id: device },
		coordinates: { row, column },
		isKey: () => true,
		images,
		setImage: async (image: string) => void images.push(decodeURIComponent(image)),
	};
}

/** Makes keys the visible ones of an action. The list can be changed afterwards. */
function show(action: ITermTabAction, keys: Key[]): Key[] {
	Object.defineProperty(action, "actions", { get: () => keys.values(), configurable: true });
	return keys;
}

/** Builds the event of a key appearing or disappearing. */
function visibility(id: string): WillAppearEvent & WillDisappearEvent {
	return { action: { id } } as unknown as WillAppearEvent & WillDisappearEvent;
}

/** Builds the event of a key being pressed, and records what the key was told to show. */
function press(id: string): { event: KeyDownEvent; shown: string[] } {
	const shown: string[] = [];
	const pressed = { id, showOk: async () => void shown.push("ok"), showAlert: async () => void shown.push("alert") };
	return { event: { action: pressed } as unknown as KeyDownEvent, shown };
}

/** Extracts the text elements of an image, in document order. */
function texts(image: string | undefined): string[] {
	return [...(image ?? "").matchAll(/<text[^>]*>([^<]*)<\/text>/g)].map((match) => match[1]);
}

/** Lets what was started without being waited for run to its end. */
function pause(): Promise<void> {
	return new Promise((resolve) => setTimeout(resolve, 5));
}

describe("numberKeys", () => {
	it("numbers the keys row by row, and from left to right within a row", () => {
		const numbers = numberKeys([
			{ id: "bottom-left", device: "deck", row: 2, column: 0 },
			{ id: "top-right", device: "deck", row: 0, column: 4 },
			{ id: "middle", device: "deck", row: 1, column: 2 },
			{ id: "top-left", device: "deck", row: 0, column: 1 },
		]);
		expect([...numbers]).toEqual([
			["top-left", 0],
			["top-right", 1],
			["middle", 2],
			["bottom-left", 3],
		]);
	});

	it("numbers the keys of each device from the start", () => {
		const numbers = numberKeys([
			{ id: "b1", device: "b", row: 0, column: 0 },
			{ id: "a2", device: "a", row: 0, column: 1 },
			{ id: "a1", device: "a", row: 0, column: 0 },
			{ id: "b2", device: "b", row: 1, column: 0 },
		]);
		expect(Object.fromEntries(numbers)).toEqual({ a1: 0, a2: 1, b1: 0, b2: 1 });
	});

	it("puts a key without a place of its own after those that have one, and always in the same order", () => {
		const keys = [
			{ id: "z", device: "deck" },
			{ id: "placed", device: "deck", row: 3, column: 7 },
			{ id: "a", device: "deck" },
		];
		expect(Object.fromEntries(numberKeys(keys))).toEqual({ placed: 0, a: 1, z: 2 });
		expect(Object.fromEntries(numberKeys(keys.reverse()))).toEqual({ placed: 0, a: 1, z: 2 });
	});

	it("numbers no keys at all", () => {
		expect(numberKeys([]).size).toBe(0);
	});
});

describe("the iTerm Tab action", () => {
	it("is registered under the identifier the manifest names, with the images the manifest names", () => {
		expect(build().action.manifestId).toBe(ITERM_TAB_ACTION_UUID);

		const root = "uk.avantmedia.agent-deck.sdPlugin";
		const manifest = JSON.parse(readFileSync(`${root}/manifest.json`, "utf8")) as {
			Actions: { Name: string; UUID: string; Icon: string; States: { Image: string }[] }[];
		};
		const entries = manifest.Actions.filter((entry) => entry.UUID === ITERM_TAB_ACTION_UUID);
		expect(entries.map((entry) => entry.Name)).toEqual(["iTerm Tab"]);
		expect(() => readFileSync(`${root}/${entries[0].Icon}.svg`)).not.toThrow();
		expect(() => readFileSync(`${root}/${entries[0].States[0].Image}.png`)).not.toThrow();
		expect(() => readFileSync(`${root}/${entries[0].States[0].Image}@2x.png`)).not.toThrow();
	});

	it("has iTerm asked only while one of its keys is visible", async () => {
		const { action, calls } = build();
		show(action, []);
		expect(calls).toEqual([]);

		await action.onWillAppear(visibility("first"));
		await action.onWillAppear(visibility("second"));
		await action.onWillDisappear(visibility("first"));
		expect(calls).toEqual(["start"]);

		await action.onWillDisappear(visibility("second"));
		expect(calls).toEqual(["start", "stop"]);

		await action.onWillAppear(visibility("first"));
		expect(calls).toEqual(["start", "stop", "start"]);
	});

	it("shows the tabs on its keys in reading order, wherever the keys were put first", async () => {
		const { action } = build();
		const [third, first, second] = show(action, [key("third", 1, 0), key("first", 0, 1), key("second", 0, 3)]);

		await action.onWillAppear(visibility("first"));
		expect(first.images[0]).toMatch(/^data:image\/svg\+xml,<svg /);
		expect(texts(first.images[0])).toEqual(["Lighthouse", "DONE"]);
		expect(texts(second.images[0])).toEqual(["Paperwork", "WORKING"]);
		expect(texts(third.images[0])).toEqual(["list", "IDLE"]);
	});

	it("leaves a key without a tab when there are more keys than tabs with a status", async () => {
		const { action } = build({ snapshot: { status: "ok", tabs: TABS.status === "ok" ? TABS.tabs.slice(0, 1) : [] } });
		const [first, second] = show(action, [key("first", 0, 0), key("second", 0, 1)]);

		await action.onWillAppear(visibility("first"));
		expect(texts(first.images[0])).toEqual(["Lighthouse", "DONE"]);
		expect(texts(second.images[0])).toEqual(["TAB"]);
	});

	it("starts from the first tab on every device", async () => {
		const { action } = build();
		const [one, other] = show(action, [key("one", 2, 2, "deck"), key("other", 0, 0, "xl")]);

		await action.onWillAppear(visibility("one"));
		expect(texts(one.images[0])).toEqual(["Lighthouse", "DONE"]);
		expect(texts(other.images[0])).toEqual(["Lighthouse", "DONE"]);
	});

	it("draws a key again when its tab changes, and leaves the others alone", async () => {
		const { action, change } = build();
		const [first, second] = show(action, [key("first", 0, 0), key("second", 0, 1)]);
		await action.onWillAppear(visibility("first"));

		change({
			status: "ok",
			tabs: [
				{ sessionId: "session-1", title: "Lighthouse (claude)", status: "done" },
				{ sessionId: "session-2", title: "Paperwork (claude)", status: "waiting" },
			],
		});
		await pause();
		expect(first.images).toHaveLength(1);
		expect(second.images).toHaveLength(2);
		expect(texts(second.images[1])).toEqual(["Paperwork", "WAITING"]);
	});

	it("moves the tabs up when one before them is closed", async () => {
		const { action, change } = build();
		const [first, second] = show(action, [key("first", 0, 0), key("second", 0, 1)]);
		await action.onWillAppear(visibility("first"));

		change({ status: "ok", tabs: TABS.status === "ok" ? TABS.tabs.slice(1) : [] });
		await pause();
		expect(texts(first.images.at(-1))).toEqual(["Paperwork", "WORKING"]);
		expect(texts(second.images.at(-1))).toEqual(["list", "IDLE"]);
	});

	it("moves the keys that stay up to the tabs of one that is taken away", async () => {
		const { action } = build();
		const keys = show(action, [key("first", 0, 0), key("second", 0, 1)]);
		const second = keys[1];
		await action.onWillAppear(visibility("first"));
		expect(texts(second.images.at(-1))).toEqual(["Paperwork", "WORKING"]);

		// Stream Deck takes the key off the list of visible ones before it says that it is gone.
		keys.shift();
		await action.onWillDisappear(visibility("first"));
		expect(texts(second.images.at(-1))).toEqual(["Lighthouse", "DONE"]);
	});

	it("draws a key that comes back, whatever it showed before", async () => {
		const { action } = build();
		const [first] = show(action, [key("first", 0, 0)]);
		await action.onWillAppear(visibility("first"));
		await action.onWillDisappear(visibility("first"));
		await action.onWillAppear(visibility("first"));
		expect(first.images).toHaveLength(3);
	});

	it("shows no tab while nothing has been read, and while iTerm is not running", async () => {
		for (const status of ["loading", "off"] as const) {
			const { action } = build({ snapshot: { status } });
			const [first] = show(action, [key("first", 0, 0)]);
			await action.onWillAppear(visibility("first"));
			expect(texts(first.images[0])).toEqual(["TAB"]);
		}
	});

	it("says on every key when iTerm cannot be asked", async () => {
		const { action } = build({ snapshot: { status: "unreadable", denied: true } });
		const [first, second] = show(action, [key("first", 0, 0), key("second", 0, 1)]);
		await action.onWillAppear(visibility("first"));
		expect(texts(first.images[0])).toEqual(["ITERM", "NO ACCESS", "allow in Settings"]);
		expect(texts(second.images[0])).toEqual(["ITERM", "NO ACCESS", "allow in Settings"]);
	});

	it("ends up with the latest of two changes that follow each other while the keys are drawn", async () => {
		const { action, change } = build();
		const slow = key("first", 0, 0);
		const sent = slow.setImage;
		slow.setImage = async (image) => {
			await pause();
			await sent(image);
		};
		show(action, [slow]);

		const appearing = action.onWillAppear(visibility("first"));
		change({ status: "ok", tabs: [{ sessionId: "a", title: "one", status: "working" }] });
		change({ status: "ok", tabs: [{ sessionId: "b", title: "two", status: "idle" }] });
		await appearing;
		expect(texts(slow.images.at(-1))).toEqual(["two", "IDLE"]);
	});

	it("brings the tab a key shows to the front when the key is pressed", async () => {
		const { action, selected } = build();
		show(action, [key("first", 0, 0), key("second", 0, 1)]);

		const { event, shown } = press("second");
		await action.onKeyDown(event);
		expect(selected).toEqual(["session-2"]);
		expect(shown).toEqual([]);
	});

	it("brings iTerm alone to the front at a press of a key that shows no tab", async () => {
		const { action, selected } = build({ snapshot: { status: "off" } });
		show(action, [key("first", 0, 0)]);
		await action.onKeyDown(press("first").event);
		expect(selected).toEqual([undefined]);
	});

	it("warns on the key when nothing could be brought to the front, and when trying failed", async () => {
		const none = build({ selects: "none" });
		show(none.action, [key("first", 0, 0)]);
		const first = press("first");
		await none.action.onKeyDown(first.event);
		expect(first.shown).toEqual(["alert"]);

		const failing = build({
			select: async () => {
				throw new Error("cannot run");
			},
		});
		show(failing.action, [key("first", 0, 0)]);
		const second = press("first");
		await failing.action.onKeyDown(second.event);
		expect(second.shown).toEqual(["alert"]);
	});

	it("survives a key that cannot be drawn: a failure there would end the plugin", async () => {
		const errors: unknown[] = [];
		const { action, throwing, change } = build({ log: { ...LOG, error: (...data: unknown[]) => errors.push(data) } });
		show(action, [key("first", 0, 0)]);
		throwing();

		await expect(action.onWillAppear(visibility("first"))).resolves.toBeUndefined();
		expect(() => change({ status: "off" })).not.toThrow();
		await pause();
		expect(errors.length).toBeGreaterThan(0);
	});

	it("leaves a dial alone", async () => {
		const { action } = build();
		const dial = { ...key("dial", 0, 0), isKey: () => false };
		const [, first] = show(action, [dial, key("first", 0, 1)]);
		await action.onWillAppear(visibility("first"));
		expect(dial.images).toEqual([]);
		expect(texts(first.images[0])).toEqual(["Lighthouse", "DONE"]);
	});
});
