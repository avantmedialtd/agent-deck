import type { KeyDownEvent, WillAppearEvent, WillDisappearEvent } from "@elgato/streamdeck";
import { describe, expect, it } from "vitest";

import { SPECFORGE_ACTION_UUID } from "../config";
import type { OpenResult } from "../specforge/open";
import type { SpecForgeMonitor } from "../specforge/specforge-monitor";
import { SpecForgeAction } from "./specforge";

const LOG = { debug() {}, info() {}, warn() {}, error() {} };

/** Stands in for a monitor, and records what is asked of it. */
function fakeMonitor(port?: number): { monitor: SpecForgeMonitor; calls: string[]; notify: () => void } {
	const calls: string[] = [];
	const listeners: (() => void)[] = [];
	const monitor = {
		snapshot: () => ({ status: "ok", changes: 4, waiting: 1 }),
		port: () => port,
		subscribe: (listener: () => void) => {
			listeners.push(listener);
			return () => {};
		},
		start: () => void calls.push("start"),
		stop: () => void calls.push("stop"),
	};
	return { monitor: monitor as unknown as SpecForgeMonitor, calls, notify: () => listeners.forEach((listener) => listener()) };
}

/** Builds the event of a key appearing or disappearing. */
function visibility(id: string): WillAppearEvent & WillDisappearEvent {
	return { action: { id } } as unknown as WillAppearEvent & WillDisappearEvent;
}

/** Builds the event of a key being pressed, and records what the key was told to show. */
function press(): { event: KeyDownEvent; shown: string[] } {
	const shown: string[] = [];
	const key = { showOk: async () => void shown.push("ok"), showAlert: async () => void shown.push("alert") };
	return { event: { action: key } as unknown as KeyDownEvent, shown };
}

const never = async (): Promise<OpenResult> => "none";

/** Lets what was started without being waited for run to its end. */
function pause(): Promise<void> {
	return new Promise((resolve) => setTimeout(resolve, 5));
}

describe("the SpecForge action", () => {
	it("is registered under the identifier the manifest names", () => {
		expect(new SpecForgeAction(fakeMonitor().monitor, never, LOG).manifestId).toBe(SPECFORGE_ACTION_UUID);
	});

	it("watches SpecForge only while one of its keys is visible", async () => {
		const { monitor, calls } = fakeMonitor();
		const action = new SpecForgeAction(monitor, never, LOG);
		expect(calls).toEqual([]);

		await action.onWillAppear(visibility("first"));
		await action.onWillAppear(visibility("second"));
		action.onWillDisappear(visibility("first"));
		expect(calls).not.toContain("stop");

		action.onWillDisappear(visibility("second"));
		expect(calls.at(-1)).toBe("stop");

		await action.onWillAppear(visibility("first"));
		expect(calls.at(-1)).toBe("start");
	});

	it("draws what the monitor knows on its visible keys, and again when that changes", async () => {
		const { monitor, notify } = fakeMonitor();
		const action = new SpecForgeAction(monitor, never, LOG);
		const images: string[] = [];
		const key = { id: "first", isKey: () => true, setImage: async (image: string) => void images.push(decodeURIComponent(image)) };
		Object.defineProperty(action, "actions", { value: [key] });

		await action.onWillAppear(visibility("first"));
		expect(images).toHaveLength(1);
		expect(images[0]).toMatch(/^data:image\/svg\+xml,<svg /);
		expect(images[0]).toContain(">4</text>");
		expect(images[0]).toContain(">1</text>");

		// The same numbers are not sent twice.
		notify();
		await pause();
		expect(images).toHaveLength(1);

		monitor.snapshot = () => ({ status: "offline", webOff: false });
		notify();
		await pause();
		expect(images).toHaveLength(2);
		expect(images[1]).toContain(">OFFLINE</text>");
	});

	it("survives a key that cannot be drawn: a failure there would end the plugin", async () => {
		const { monitor, notify } = fakeMonitor();
		monitor.snapshot = () => {
			throw new Error("cannot be drawn");
		};
		const errors: unknown[] = [];
		const action = new SpecForgeAction(monitor, never, { ...LOG, error: (...data) => errors.push(data) });

		await expect(action.onWillAppear(visibility("first"))).resolves.toBeUndefined();
		expect(errors).toHaveLength(1);

		// Nor when the monitor has news.
		expect(notify).not.toThrow();
		await Promise.resolve();
		expect(errors).toHaveLength(2);
	});

	it.each([[4317], [undefined]])("answers a press by opening SpecForge, given where its server is (%s)", async (port) => {
		const asked: (number | undefined)[] = [];
		const action = new SpecForgeAction(
			fakeMonitor(port).monitor,
			async (where) => {
				asked.push(where);
				return "app";
			},
			LOG,
		);
		const { event, shown } = press();

		await action.onKeyDown(event);
		expect(asked).toEqual([port]);
		expect(shown).toEqual([]);
	});

	it("shows nothing on the key when the web UI was opened instead of the app", async () => {
		const action = new SpecForgeAction(fakeMonitor(4317).monitor, async () => "browser", LOG);
		const { event, shown } = press();

		await action.onKeyDown(event);
		expect(shown).toEqual([]);
	});

	it("shows a warning when nothing could be opened", async () => {
		const action = new SpecForgeAction(fakeMonitor().monitor, never, LOG);
		const { event, shown } = press();

		await action.onKeyDown(event);
		expect(shown).toEqual(["alert"]);
	});

	it("shows a warning, and logs, when opening fails outright", async () => {
		const errors: unknown[] = [];
		const action = new SpecForgeAction(
			fakeMonitor().monitor,
			async () => {
				throw new Error("no such command");
			},
			{ ...LOG, error: (...data) => errors.push(data) },
		);
		const { event, shown } = press();

		await action.onKeyDown(event);
		expect(shown).toEqual(["alert"]);
		expect(errors).toHaveLength(1);
	});
});
