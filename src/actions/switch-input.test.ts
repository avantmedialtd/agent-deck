import { readFileSync } from "node:fs";

import type { DialDownEvent, DialRotateEvent, DidReceiveSettingsEvent, WillAppearEvent, WillDisappearEvent } from "@elgato/streamdeck";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { SWITCH_INPUT_ACTION_UUID } from "../config";
import type { InputMonitor, InputSnapshot } from "../monitors/input-monitor";
import { readDialSettings, SwitchInputAction } from "./switch-input";

const PLUGIN = "uk.avantmedia.agent-deck.sdPlugin";
const SETTINGS = {
	monitor: "SER1",
	inputs: [{ input: 19, label: "Laptop", color: "#3fd97f" }, { input: 15, label: "Tower" }, { input: 17 }],
};

beforeEach(() => void vi.useFakeTimers());
afterEach(() => void vi.useRealTimers());

/** Builds the action with one visible dial, and records what its monitor is told and what the dial shows. */
function build() {
	const state = { snapshot: { status: "ok", input: 19, stale: false } as InputSnapshot, switches: true };
	const switched: [string, number][] = [];
	const watched: string[][] = [];
	const errors: unknown[] = [];
	const images: string[] = [];
	const listeners: (() => void)[] = [];
	let gate: Promise<void> | undefined;
	let open = (): void => {};
	const change = (snapshot: InputSnapshot): void => {
		state.snapshot = snapshot;
		listeners.forEach((listener) => listener());
	};
	const monitor = {
		snapshot: () => state.snapshot,
		subscribe: (listener: () => void) => void listeners.push(listener),
		watch: (_: unknown, serials: string[]) => void watched.push(serials),
		switchTo: async (serial: string, input: number) => {
			switched.push([serial, input]);
			await gate;
			if (state.switches) {
				change({ status: "ok", input, stale: false });
			}
			return state.switches;
		},
	};
	const action = new SwitchInputAction(monitor as unknown as InputMonitor, {
		list: async () => ({ kind: "ok", value: [{ serial: "SER1", name: "Acme 27" }] }),
		reply: async () => {},
		log: { debug() {}, info() {}, warn() {}, error: (...data) => void errors.push(data) },
	});
	const dial = {
		id: "a",
		isDial: () => true,
		setFeedback: async (feedback: Record<string, string>) =>
			void images.push(Buffer.from(feedback["full-canvas"].split(",")[1], "base64").toString()),
	};
	Object.defineProperty(action, "actions", { configurable: true, get: () => [dial].values() });
	const event = (payload: object) => ({ action: { id: "a" }, payload });
	return {
		action,
		state,
		switched,
		watched,
		errors,
		images,
		change,
		hold: () => void (gate = new Promise((resolve) => (open = resolve))),
		release: () => open(),
		appear: (settings: unknown = SETTINGS) => action.onWillAppear(event({ settings }) as unknown as WillAppearEvent),
		set: (settings: unknown) => action.onDidReceiveSettings(event({ settings }) as unknown as DidReceiveSettingsEvent),
		disappear: () => action.onWillDisappear(event({}) as unknown as WillDisappearEvent),
		turn: (ticks: number) => action.onDialRotate(event({ ticks }) as unknown as DialRotateEvent),
		press: () => action.onDialDown(event({}) as unknown as DialDownEvent),
		/** The texts the touch strip shows now. */
		texts: () => [...(images.at(-1) ?? "").matchAll(/<text[^>]*>([^<]*)<\/text>/g)].map((match) => match[1]),
	};
}

describe("readDialSettings", () => {
	it("reads the inputs in order, with a name and a colour for those that have none", () => {
		expect(readDialSettings(SETTINGS)).toEqual({
			serial: "SER1",
			inputs: [
				{ input: 19, label: "Laptop", color: "#3fd97f" },
				{ input: 15, label: "Tower", color: "#58a6ff" },
				{ input: 17, label: "HDMI 1", color: "#58a6ff" },
			],
		});
	});

	it("leaves out what is not filled in, not an input, there already or too many", () => {
		const inputs = [{}, null, "x", { input: "15" }, { input: 15, label: "first" }, { input: 15, label: "second" }];
		expect(readDialSettings({ inputs }).inputs.map(({ label }) => label)).toEqual(["first"]);
		expect(readDialSettings({ inputs: Array.from({ length: 12 }, (_, input) => ({ input: input + 1 })) }).inputs).toHaveLength(10);
		for (const settings of [undefined, null, {}, { monitor: 5, inputs: {} }]) {
			expect(readDialSettings(settings)).toEqual({ serial: undefined, inputs: [] });
		}
	});
});

describe("SwitchInputAction", () => {
	it("is in the manifest, for dials", () => {
		const manifest = JSON.parse(readFileSync(`${PLUGIN}/manifest.json`, "utf8"));
		const entry = manifest.Actions.find((candidate: { UUID: string }) => candidate.UUID === SWITCH_INPUT_ACTION_UUID);
		expect(entry.Controllers).toEqual(["Encoder"]);
		expect(build().action.manifestId).toBe(SWITCH_INPUT_ACTION_UUID);
	});

	it("switches nothing by being turned, whatever time passes", async () => {
		const { appear, turn, switched, texts } = build();
		await appear();
		expect(texts()).toEqual(["Laptop"]);
		await turn(1);
		expect(texts()).toEqual(["PRESS TO SWITCH", "Tower"]);
		await vi.advanceTimersByTimeAsync(4_999);
		expect(texts()).toEqual(["PRESS TO SWITCH", "Tower"]);
		await vi.advanceTimersByTimeAsync(1);
		expect(texts()).toEqual(["Laptop"]);
		await vi.advanceTimersByTimeAsync(60_000);
		expect(switched).toEqual([]);
	});

	it("switches to the input shown when it is pressed, once", async () => {
		const { appear, turn, press, switched, texts } = build();
		await appear();
		await turn(1);
		await press();
		expect(switched).toEqual([["SER1", 15]]);
		expect(texts()).toEqual(["Tower"]);
		await press();
		expect(switched).toHaveLength(1);
	});

	it("does nothing at a press without a choice, or after the choice was dropped", async () => {
		const { appear, turn, press, switched } = build();
		await appear();
		await press();
		await turn(1);
		await vi.advanceTimersByTimeAsync(5_000);
		await press();
		expect(switched).toEqual([]);
	});

	it("goes round at both ends, a step per tick, from the input on screen", async () => {
		const { appear, turn, texts } = build();
		await appear();
		await turn(-1);
		expect(texts()[1]).toBe("HDMI 1");
		await turn(1);
		expect(texts()).toEqual(["ON SCREEN", "Laptop"]);
		await turn(-7);
		expect(texts()[1]).toBe("HDMI 1");
	});

	it.each<[InputSnapshot, string]>([
		[{ status: "loading" }, "INPUT"],
		[{ status: "unavailable" }, "NO ANSWER"],
		[{ status: "ok", input: 99, stale: false }, "INPUT 99"],
	])("can be used while the input on screen is none it knows (%j)", async (snapshot, text) => {
		const { appear, turn, press, switched, state, texts } = build();
		state.snapshot = snapshot;
		await appear();
		expect(texts()).toEqual([text, "turn to choose"]);
		await turn(-1);
		expect(texts()[1]).toBe("HDMI 1");
		await vi.advanceTimersByTimeAsync(5_000);
		await turn(1);
		await press();
		expect(switched).toEqual([["SER1", 19]]);
	});

	it("says when the switch failed, for a moment", async () => {
		const { appear, turn, press, state, texts } = build();
		state.switches = false;
		await appear();
		await turn(1);
		await press();
		expect(texts()[0]).toBe("FAILED");
		await vi.advanceTimersByTimeAsync(2_000);
		expect(texts()).toEqual(["Laptop"]);
	});

	it("sends one switch however often it is pressed meanwhile, and keeps a choice made meanwhile", async () => {
		const { appear, turn, press, hold, release, switched, texts } = build();
		await appear();
		await turn(1);
		hold();
		const pressed = press();
		await press();
		expect(switched).toEqual([["SER1", 15]]);
		await turn(1);
		release();
		await pressed;
		expect(texts()).toEqual(["PRESS TO SWITCH", "HDMI 1"]);
	});

	it("follows the monitor, but not away from what is being chosen", async () => {
		const { appear, turn, change, texts } = build();
		await appear();
		change({ status: "ok", input: 15, stale: false });
		await vi.advanceTimersByTimeAsync(0);
		expect(texts()).toEqual(["Tower"]);
		await turn(1);
		change({ status: "ok", input: 19, stale: false });
		await vi.advanceTimersByTimeAsync(0);
		expect(texts()).toEqual(["PRESS TO SWITCH", "HDMI 1"]);
	});

	it("has its monitor watched while it is set up and visible, and leaves no timer behind", async () => {
		const { appear, set, turn, disappear, watched, texts } = build();
		await appear({});
		expect(texts()[0]).toBe("SET UP");
		expect(watched.at(-1)).toEqual([]);
		await turn(1);
		expect(texts()[0]).toBe("SET UP");

		await set(SETTINGS);
		expect(watched.at(-1)).toEqual(["SER1"]);
		await turn(1);
		disappear();
		expect(watched.at(-1)).toEqual([]);
		expect(vi.getTimerCount()).toBe(0);
	});

	it("drops a choice when its settings change: it may be gone from them", async () => {
		const { appear, turn, set, press, switched } = build();
		await appear();
		await turn(2);
		await set({ ...SETTINGS, inputs: SETTINGS.inputs.slice(0, 1) });
		await press();
		expect(switched).toEqual([]);
	});

	it("says that m1ddc is missing, and switches to nothing it does not show", async () => {
		const { appear, change, turn, press, switched, texts } = build();
		await appear();
		await turn(1);
		change({ status: "missing" });
		await vi.advanceTimersByTimeAsync(0);
		expect(texts()).toEqual(["NO M1DDC", "brew install m1ddc"]);
		await press();
		await turn(1);
		await press();
		expect(switched).toEqual([]);
	});

	it("survives a dial that cannot be drawn: a failure there would end the plugin", async () => {
		const { action, appear, errors } = build();
		Object.defineProperty(action, "actions", {
			get: () => {
				throw new Error("cannot be listed");
			},
		});
		await appear();
		expect(errors).toHaveLength(1);
	});
});

/** A stand-in for an element of the settings page: as much of one as the page's script uses. */
class FakeElement {
	value = "";
	textContent = "";
	className = "";
	hidden = false;
	disabled = false;
	children: FakeElement[] = [];
	readonly listeners = new Map<string, () => void>();
	constructor(readonly tag: string) {}
	append(...children: FakeElement[]): void {
		this.children.push(...children);
	}
	replaceChildren(...children: FakeElement[]): void {
		this.children = children;
	}
	addEventListener(name: string, listener: () => void): void {
		this.listeners.set(name, listener);
	}
	focus(): void {}
}

/** Runs the settings page's script against stand-ins for the page and the socket. */
function settingsPage(settings?: unknown) {
	const manifest = JSON.parse(readFileSync(`${PLUGIN}/manifest.json`, "utf8")) as { Actions: { UUID: string; PropertyInspectorPath?: string }[] };
	const path = manifest.Actions.find((entry) => entry.UUID === SWITCH_INPUT_ACTION_UUID)?.PropertyInspectorPath ?? "";
	const html = readFileSync(`${PLUGIN}/${path}`, "utf8");
	const script = /<script>([\s\S]*)<\/script>/.exec(html)?.[1] ?? "";

	const elements = new Map([...html.matchAll(/ id="([^"]+)"/g)].map(([, id]) => [id, new FakeElement("div")]));
	const sent: Record<string, unknown>[] = [];
	const socket: { onopen?: () => void; onmessage?: (message: { data: string }) => void } = {};
	class WebSocket {
		constructor() {
			return Object.assign(socket, { send: (data: string) => void sent.push(JSON.parse(data)) }) as unknown as WebSocket;
		}
	}
	const window: { connectElgatoStreamDeckSocket?: (...args: string[]) => void } = {};
	const document = { getElementById: (id: string) => elements.get(id) ?? null, createElement: (tag: string) => new FakeElement(tag) };
	new Function("window", "document", "WebSocket", script)(window, document, WebSocket);
	window.connectElgatoStreamDeckSocket?.(
		"28196",
		"inspector",
		"registerPropertyInspector",
		"{}",
		JSON.stringify({ action: SWITCH_INPUT_ACTION_UUID, context: "dial-1", payload: { settings } }),
	);
	socket.onopen?.();

	const element = (id: string): FakeElement => elements.get(id) ?? new FakeElement("none");
	/** Finds the rows with a title: the monitor's first, then one per input. */
	const rows = (title: string): FakeElement[] =>
		[...element("monitor").children, ...element("inputs").children].filter(({ children }) => children[0]?.textContent === title);
	return {
		html,
		sent,
		element,
		rows,
		receive: (event: string, payload: unknown) => socket.onmessage?.({ data: JSON.stringify({ event, payload }) }),
		/** Does what the user does when they choose or enter something in a row. */
		set: (title: string, index: number, value: string, event = "change") => {
			const field = rows(title)[index].children[1];
			field.value = value;
			field.listeners.get(event)?.();
		},
		add: () => element("add").listeners.get("click")?.(),
		remove: (index: number) => rows(`Input ${index + 1}`)[0].children[1].listeners.get("click")?.(),
		/** The settings that were last saved. */
		saved: () => sent.filter(({ event }) => event === "setSettings").at(-1)?.payload,
	};
}

describe("the settings of a Switch Input dial", () => {
	it("load nothing from anywhere else, and speak in the page's name", () => {
		const { html, sent } = settingsPage();
		expect(html).not.toMatch(/\b(src|href)\s*=/);
		expect(html).not.toMatch(/https?:\/\//);
		expect(sent).toEqual([
			{ event: "registerPropertyInspector", uuid: "inspector" },
			{ event: "sendToPlugin", action: SWITCH_INPUT_ACTION_UUID, context: "inspector", payload: { event: "listMonitors" } },
		]);
	});

	it("are set up from nothing, and read by the plugin as they were set", () => {
		const page = settingsPage({});
		page.receive("sendToPropertyInspector", { event: "monitors", outcome: "ok", monitors: [{ serial: "SER1", name: "Acme 27" }] });
		page.set("Monitor", 0, "SER1");
		page.set("Input", 0, "19");
		page.set("Label", 0, "Laptop", "input");
		page.set("Colour", 0, "#3fd97f");
		page.add();
		page.set("Input", 1, "15");
		expect(page.saved()).toEqual({ monitor: "SER1", inputs: [{ input: 19, label: "Laptop", color: "#3fd97f" }, { input: 15 }] });
		expect(readDialSettings(page.saved()).inputs.map(({ label }) => label)).toEqual(["Laptop", "DP 1"]);
	});

	it("can be entered instead of chosen", () => {
		const page = settingsPage({});
		for (const [title, field, value] of [
			["Monitor", "Serial number", "SER9"],
			["Input", "Input code", "20"],
			["Colour", "Own colour", "#123456"],
		]) {
			expect(page.rows(field)[0].hidden).toBe(true);
			page.set(title, 0, "other");
			expect(page.rows(field)[0].hidden).toBe(false);
			page.set(field, 0, value);
		}
		expect(page.saved()).toEqual({ monitor: "SER9", inputs: [{ input: 20, color: "#123456" }] });
	});

	it("save what is typed without waiting for the field to be left", () => {
		const page = settingsPage({ monitor: "SER1", inputs: [{ input: 20 }] });
		page.set("Input code", 0, "21", "input");
		expect(page.saved()).toBeUndefined();
		vi.advanceTimersByTime(400);
		expect(page.saved()).toEqual({ monitor: "SER1", inputs: [{ input: 21 }] });
	});

	it("lose the input that is removed and no other, and keep one", () => {
		const page = settingsPage(SETTINGS);
		page.remove(1);
		expect(page.saved()).toEqual({ ...SETTINGS, inputs: [SETTINGS.inputs[0], SETTINGS.inputs[2]] });
		page.set("Label", 1, "Console", "input");
		expect(page.saved()).toEqual({ ...SETTINGS, inputs: [SETTINGS.inputs[0], { input: 17, label: "Console" }] });
		page.remove(1);
		expect(page.rows("Input 1")[0].children[1].disabled).toBe(true);
	});

	it("offer ten inputs at most", () => {
		const page = settingsPage({});
		for (let count = 1; count < 10; count++) {
			expect(page.element("add").disabled).toBe(false);
			page.add();
		}
		expect(page.element("add").disabled).toBe(true);
	});

	it("follow settings that are changed elsewhere", () => {
		const page = settingsPage(SETTINGS);
		page.receive("didReceiveSettings", { settings: { monitor: "SER2", inputs: [{ input: 18, label: "Console" }] } });
		expect(page.rows("Label").map(({ children }) => children[1].value)).toEqual(["Console"]);
		expect(page.rows("Serial number")[0].children[1].value).toBe("SER2");
	});
});
