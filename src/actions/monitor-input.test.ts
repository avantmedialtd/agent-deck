import { readFileSync } from "node:fs";

import type { DidReceiveSettingsEvent, KeyDownEvent, WillAppearEvent, WillDisappearEvent } from "@elgato/streamdeck";
import { describe, expect, it, vi } from "vitest";

import { MONITOR_INPUT_ACTION_UUID } from "../config";
import type { InputMonitor, InputSnapshot } from "../monitors/input-monitor";
import type { Answer, Display } from "../monitors/m1ddc";
import { type InputFace, renderInputImage } from "../render/input-image";
import { toDataUrl } from "../render/key-image";
import { MonitorInputAction, readSettings } from "./monitor-input";

const LAPTOP = { monitor: "SER1", input: 19, label: "Laptop", color: "#3fd97f" };
const TOWER = { monitor: "SER1", input: 17, label: "Tower" };

/** Builds an action around stand-ins, and records what is asked of them. */
function build({ switches = true, list = { kind: "ok", value: [] } as Answer<Display[]> } = {}) {
	const state = { snapshot: { status: "ok", input: 19, stale: false } as InputSnapshot };
	const watched: string[][] = [];
	const switched: [string, number][] = [];
	const replies: unknown[] = [];
	const errors: unknown[] = [];
	const listeners: (() => void)[] = [];
	const monitor = {
		snapshot: () => state.snapshot,
		subscribe: (listener: () => void) => void listeners.push(listener),
		watch: (_: unknown, serials: string[]) => void watched.push(serials),
		switchTo: async (serial: string, input: number) => {
			switched.push([serial, input]);
			return switches;
		},
	};
	const action = new MonitorInputAction({
		monitor: monitor as unknown as InputMonitor,
		list: async () => list,
		reply: async (payload) => void replies.push(payload),
		log: { debug() {}, info() {}, warn() {}, error: (...data) => void errors.push(data) },
	});

	const keys: { id: string; isKey: () => boolean; setImage: (image: string) => Promise<void> }[] = [];
	Object.defineProperty(action, "actions", { configurable: true, get: () => keys.values() });
	const images = new Map<string, string[]>();
	return {
		action,
		state,
		watched,
		switched,
		replies,
		errors,
		change: async (snapshot: InputSnapshot) => {
			state.snapshot = snapshot;
			listeners.forEach((listener) => listener());
			await new Promise((resolve) => setImmediate(resolve));
		},
		appear: async (id: string, settings: unknown) => {
			images.set(id, []);
			keys.push({ id, isKey: () => true, setImage: async (image) => void images.get(id)?.push(decodeURIComponent(image)) });
			await action.onWillAppear({ action: { id }, payload: { settings } } as unknown as WillAppearEvent);
		},
		/** The images a key was sent. */
		images: (id: string) => images.get(id) ?? [],
	};
}

/** Builds the event of a press, and records what the key shows. */
function press(settings: unknown) {
	const shown: string[] = [];
	const ev = { action: { showAlert: async () => void shown.push("alert") }, payload: { settings } } as unknown as KeyDownEvent;
	return { ev, shown };
}

const filled = (image: string | undefined, color: string): boolean => image?.includes(`height="144" fill="${color}"`) ?? false;

describe("readSettings", () => {
	it("reads what the settings page saves", () => {
		expect(readSettings(LAPTOP)).toEqual({ serial: "SER1", input: 19, label: "Laptop", color: "#3fd97f" });
	});

	it("names an input that has no label, and gives a key without a colour one", () => {
		expect(readSettings({ monitor: "S", input: 17 })).toEqual({ serial: "S", input: 17, label: "HDMI 1", color: "#58a6ff" });
		expect(readSettings({ monitor: "S", input: 99, label: "  " }).label).toBe("INPUT 99");
	});

	it.each([undefined, null, "x", {}, { monitor: "", input: 0 }, { monitor: "a\0b", input: "17" }, { monitor: 5, input: 1.5, color: "red" }])(
		"takes %j for a key that is not set up",
		(settings) => {
			expect(readSettings(settings)).toEqual({ serial: undefined, input: undefined, label: "", color: "#58a6ff" });
		},
	);
});

describe("MonitorInputAction", () => {
	it("is registered under the identifier the manifest names", () => {
		expect(build().action.manifestId).toBe(MONITOR_INPUT_ACTION_UUID);
	});

	it("fills in the key of the input on screen, in its colour, and follows a change", async () => {
		const { appear, images, change } = build();
		await appear("laptop", LAPTOP);
		await appear("tower", TOWER);
		expect(filled(images("laptop").at(-1), "#3fd97f")).toBe(true);
		expect(filled(images("tower").at(-1), "#58a6ff")).toBe(false);

		await change({ status: "ok", input: 17, stale: false });
		expect(filled(images("laptop").at(-1), "#3fd97f")).toBe(false);
		expect(filled(images("tower").at(-1), "#58a6ff")).toBe(true);
	});

	it.each<[InputSnapshot, InputFace]>([
		[{ status: "loading" }, { kind: "input", label: "Laptop", color: "#3fd97f", state: "off" }],
		[{ status: "ok", input: 19, stale: true }, { kind: "input", label: "Laptop", color: "#3fd97f", state: "last" }],
		[{ status: "ok", input: 17, stale: true }, { kind: "input", label: "Laptop", color: "#3fd97f", state: "off" }],
		[{ status: "unavailable" }, { kind: "input", label: "Laptop", color: "#3fd97f", state: "unavailable" }],
		[{ status: "missing" }, { kind: "missing" }],
	])("draws a key by what is known of its monitor (%j)", async (snapshot, face) => {
		const { appear, images, change } = build();
		await appear("laptop", LAPTOP);
		await change(snapshot);
		expect(images("laptop").at(-1)).toBe(decodeURIComponent(toDataUrl(renderInputImage(face))));
	});

	it("has only the monitors watched that visible keys are set to", async () => {
		const { action, appear, watched } = build();
		await appear("laptop", LAPTOP);
		await appear("new", {});
		expect(watched.at(-1)).toEqual(["SER1"]);

		await action.onDidReceiveSettings({
			action: { id: "new" },
			payload: { settings: { monitor: "SER2", input: 15 } },
		} as unknown as DidReceiveSettingsEvent);
		expect(watched.at(-1)).toEqual(["SER1", "SER2"]);

		action.onWillDisappear({ action: { id: "laptop" } } as unknown as WillDisappearEvent);
		action.onWillDisappear({ action: { id: "new" } } as unknown as WillDisappearEvent);
		expect(watched.at(-1)).toEqual([]);
	});

	it("switches at a press, also to the input that is thought to be on screen", async () => {
		const { action, switched } = build();
		const { ev, shown } = press(LAPTOP);
		await action.onKeyDown(ev);
		expect(switched).toEqual([["SER1", 19]]);
		expect(shown).toEqual([]);
	});

	it("warns when the switch failed, or the key is not set up", async () => {
		const failing = build({ switches: false });
		const failed = press(TOWER);
		await failing.action.onKeyDown(failed.ev);
		expect(failed.shown).toEqual(["alert"]);

		const { action, switched } = build();
		const unset = press({ monitor: "SER1" });
		await action.onKeyDown(unset.ev);
		expect(unset.shown).toEqual(["alert"]);
		expect(switched).toEqual([]);
	});

	it("survives a key that cannot be drawn: a failure there would end the plugin", async () => {
		const { action, appear, errors } = build();
		Object.defineProperty(action, "actions", {
			get: () => {
				throw new Error("cannot be listed");
			},
		});
		await appear("laptop", LAPTOP);
		expect(errors).toHaveLength(1);
	});

	it("tells the settings page which monitors there are, when it asks", async () => {
		const { action, replies } = build({ list: { kind: "ok", value: [{ serial: "SER1", name: "Acme 27" }] } });
		const ask = (payload: unknown) => action.onSendToPlugin({ payload } as unknown as Parameters<typeof action.onSendToPlugin>[0]);
		await ask({ event: "else" });
		await ask(null);
		expect(replies).toEqual([]);
		await ask({ event: "listMonitors" });
		expect(replies).toEqual([{ event: "monitors", outcome: "ok", monitors: [{ serial: "SER1", name: "Acme 27" }] }]);
	});

	it("tells it why there are none", async () => {
		const { action, replies } = build({ list: { kind: "missing" } });
		await action.onSendToPlugin({ payload: { event: "listMonitors" } } as unknown as Parameters<typeof action.onSendToPlugin>[0]);
		expect(replies).toEqual([{ event: "monitors", outcome: "missing", monitors: [] }]);
	});
});

/** A stand-in for an element of the settings page: as much of one as the page's script uses. */
class FakeElement {
	value = "";
	textContent = "";
	hidden = false;
	disabled = false;
	children: FakeElement[] = [];
	readonly listeners = new Map<string, () => void>();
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
	const root = "uk.avantmedia.agent-deck.sdPlugin";
	const manifest = JSON.parse(readFileSync(`${root}/manifest.json`, "utf8")) as {
		Actions: { UUID: string; PropertyInspectorPath?: string }[];
	};
	const path = manifest.Actions.find((entry) => entry.UUID === MONITOR_INPUT_ACTION_UUID)?.PropertyInspectorPath ?? "";
	const html = readFileSync(`${root}/${path}`, "utf8");
	const script = /<script>([\s\S]*)<\/script>/.exec(html)?.[1] ?? "";

	const elements = new Map([...html.matchAll(/ id="([^"]+)"/g)].map(([, id]) => [id, new FakeElement()]));
	const sent: Record<string, unknown>[] = [];
	const socket: { url?: string; onopen?: () => void; onmessage?: (message: { data: string }) => void } = {};
	class WebSocket {
		constructor(url: string) {
			socket.url = url;
			return Object.assign(socket, { send: (data: string) => void sent.push(JSON.parse(data)) }) as unknown as WebSocket;
		}
	}
	const window: { connectElgatoStreamDeckSocket?: (...args: string[]) => void } = {};
	const document = { getElementById: (id: string) => elements.get(id) ?? null, createElement: () => new FakeElement() };
	new Function("window", "document", "WebSocket", script)(window, document, WebSocket);
	window.connectElgatoStreamDeckSocket?.(
		"28196",
		"inspector",
		"registerPropertyInspector",
		"{}",
		JSON.stringify({ action: MONITOR_INPUT_ACTION_UUID, context: "key-1", payload: { settings } }),
	);
	socket.onopen?.();

	const element = (id: string): FakeElement => elements.get(id) ?? new FakeElement();
	return {
		html,
		sent,
		socket,
		element,
		receive: (event: string, payload: unknown) => socket.onmessage?.({ data: JSON.stringify({ event, payload }) }),
		/** Does what the user does when they choose or enter something. */
		set: (id: string, value: string, event = "change") => {
			element(id).value = value;
			element(id).listeners.get(event)?.();
		},
		/** The settings that were last saved. */
		saved: () => sent.filter(({ event }) => event === "setSettings").at(-1)?.payload,
	};
}

const MONITORS = { event: "monitors", outcome: "ok", monitors: [{ serial: "SER1", name: "Acme 27" }] };

describe("the settings of a Monitor Input key", () => {
	it("load nothing from anywhere else", () => {
		const { html } = settingsPage();
		expect(html).not.toMatch(/\b(src|href)\s*=/);
		expect(html).not.toMatch(/https?:\/\//);
	});

	it("register with Stream Deck, and ask the plugin for the monitors", () => {
		const { socket, sent } = settingsPage();
		expect(socket.url).toBe("ws://127.0.0.1:28196");
		expect(sent).toEqual([
			{ event: "registerPropertyInspector", uuid: "inspector" },
			{ event: "sendToPlugin", action: MONITOR_INPUT_ACTION_UUID, context: "inspector", payload: { event: "listMonitors" } },
		]);
	});

	it("are chosen from lists, and read by the plugin as they were chosen", () => {
		const page = settingsPage({});
		page.receive("sendToPropertyInspector", MONITORS);
		expect(page.element("monitor").children.map(({ value }) => value)).toEqual(["", "SER1", "other"]);

		page.set("monitor", "SER1");
		page.set("input", "17");
		page.set("label", "Tower", "input");
		page.set("color", "#f472b6");
		expect(page.saved()).toEqual({ monitor: "SER1", input: 17, label: "Tower", color: "#f472b6" });
		expect(readSettings(page.saved())).toEqual({ serial: "SER1", input: 17, label: "Tower", color: "#f472b6" });
	});

	it("are saved in the name of the page, not of the key, which Stream Deck refuses", () => {
		const page = settingsPage({});
		page.set("input", "17");
		expect(page.sent.at(-1)).toEqual({
			event: "setSettings",
			action: MONITOR_INPUT_ACTION_UUID,
			context: "inspector",
			payload: { input: 17 },
		});
	});

	it("can be entered instead", () => {
		const page = settingsPage({});
		for (const [name, value] of [
			["monitor", "SER9"],
			["input", "20"],
			["color", "#123456"],
		]) {
			const before = page.saved();
			expect(page.element(`${name}-item`).hidden).toBe(true);
			page.set(name, "other");
			expect(page.element(`${name}-item`).hidden).toBe(false);
			expect(page.saved()).toEqual(before);
			page.set(`${name}-other`, value);
		}
		expect(page.saved()).toEqual({ monitor: "SER9", input: 20, color: "#123456" });
	});

	it("show an entered value as one, and a listed one in its list once the monitors are known", () => {
		const page = settingsPage({ monitor: "SER1", input: 20, label: "Tower", color: "#123456" });
		expect(page.element("monitor-other").value).toBe("SER1");
		expect(page.element("input-other").value).toBe("20");
		expect(page.element("color-other").value).toBe("#123456");
		expect(page.element("label").value).toBe("Tower");

		page.receive("sendToPropertyInspector", MONITORS);
		expect(page.element("monitor").value).toBe("SER1");
		expect(page.element("monitor-item").hidden).toBe(true);
	});

	it("save no input for what is none, and no label for an empty one", () => {
		const page = settingsPage({ monitor: "SER1", input: 17, label: "Tower" });
		page.set("input", "other");
		page.set("input-other", "1.5");
		page.set("label", " ", "input");
		expect(page.saved()).toEqual({ monitor: "SER1" });
	});

	it("save what is typed without waiting for the field to be left, and keep the field open", () => {
		vi.useFakeTimers();
		try {
			const page = settingsPage({ monitor: "SER1", input: 20 });
			page.set("input-other", "2", "input");
			vi.advanceTimersByTime(200);
			page.set("input-other", "27", "input");
			vi.advanceTimersByTime(399);
			expect(page.saved()).toBeUndefined();
			vi.advanceTimersByTime(1);
			expect(page.saved()).toEqual({ monitor: "SER1", input: 27 });
			expect(page.element("input-item").hidden).toBe(false);

			page.set("input-other", "");
			expect(page.saved()).toEqual({ monitor: "SER1" });
			expect(page.element("input-item").hidden).toBe(false);
		} finally {
			vi.useRealTimers();
		}
	});

	it("say what is wrong when there is no monitor to choose", () => {
		const page = settingsPage({});
		page.receive("sendToPropertyInspector", { event: "monitors", outcome: "missing", monitors: [] });
		expect(page.element("note").textContent).toMatch(/brew install m1ddc/);
		page.receive("sendToPropertyInspector", { event: "monitors", outcome: "ok", monitors: [] });
		expect(page.element("note").textContent).toMatch(/No monitor was found/);
	});

	it("follow settings that are changed elsewhere", () => {
		const page = settingsPage({});
		page.receive("didReceiveSettings", { settings: { input: 18 } });
		expect(page.element("input").value).toBe("18");
	});
});
