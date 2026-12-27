import { readFileSync } from "node:fs";

import type { KeyDownEvent, WillAppearEvent, WillDisappearEvent } from "@elgato/streamdeck";
import { describe, expect, it } from "vitest";

import {
	SPECFORGE_ACTION_UUID,
	SPECFORGE_OPEN_PRS_ACTION_UUID,
	SPECFORGE_SPECS_ACTION_UUID,
	SPECFORGE_UPDATED_PRS_ACTION_UUID,
} from "../config";
import type { SpecForgeSnapshot } from "../render/specforge-image";
import type { OpenResult } from "../specforge/open";
import type { SpecForgeMonitor } from "../specforge/specforge-monitor";
import { KeySwitch } from "./key-switch";
import { ActiveSpecsAction, OpenPullRequestsAction, SpecForgeAction, type SpecForgeKeys, UpdatedPullRequestsAction } from "./specforge";

const LOG = { debug() {}, info() {}, warn() {}, error() {} };

/** The four actions, each with the identifier it is registered under and what it draws of the numbers below. */
const ACTIONS = [
	["SpecForge", SpecForgeAction, SPECFORGE_ACTION_UUID, ["SPEC", "4", "PR", "1"]],
	["Active Specs", ActiveSpecsAction, SPECFORGE_SPECS_ACTION_UUID, ["SPECS", "4"]],
	["Updated PRs", UpdatedPullRequestsAction, SPECFORGE_UPDATED_PRS_ACTION_UUID, ["UPDATED PRS", "2"]],
	["Open PRs", OpenPullRequestsAction, SPECFORGE_OPEN_PRS_ACTION_UUID, ["OPEN PRS", "7"]],
] as const;

const NUMBERS: SpecForgeSnapshot = { status: "ok", changes: 4, waiting: 1, open: 7, updated: 2, listed: true };

/** Stands in for a monitor, and records what is asked of it. */
function fakeMonitor(port?: number): { monitor: SpecForgeMonitor; calls: string[]; notify: () => void } {
	const calls: string[] = [];
	const listeners: (() => void)[] = [];
	const monitor = {
		snapshot: (): SpecForgeSnapshot => NUMBERS,
		port: () => port,
		subscribe: (listener: () => void) => {
			listeners.push(listener);
			return () => {};
		},
		start: () => void calls.push("start"),
		stop: () => void calls.push("stop"),
		look: () => {
			calls.push("look");
			return () => void calls.push("seen");
		},
	};
	return { monitor: monitor as unknown as SpecForgeMonitor, calls, notify: () => listeners.forEach((listener) => listener()) };
}

/** Builds what the actions share, as the plugin does, around a stand-in for the monitor. */
function share(rest: Partial<SpecForgeKeys> & { port?: number } = {}): SpecForgeKeys & { calls: string[]; notify: () => void } {
	const { monitor, calls, notify } = fakeMonitor(rest.port);
	const keys = new KeySwitch(
		() => monitor.start(),
		() => monitor.stop(),
	);
	return { monitor, keys, open: never, log: LOG, calls, notify, ...rest };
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

/** Gives an action one visible key, and records the images it is sent. */
function watch(action: SpecForgeAction, id: string): string[] {
	const images: string[] = [];
	const key = { id, isKey: () => true, setImage: async (image: string) => void images.push(decodeURIComponent(image)) };
	Object.defineProperty(action, "actions", { value: [key] });
	return images;
}

/** Extracts the text elements of an image, in document order. */
function texts(image: string): string[] {
	return [...image.matchAll(/<text[^>]*>([^<]*)<\/text>/g)].map((match) => match[1]);
}

const never = async (): Promise<OpenResult> => "none";

/** Lets what was started without being waited for run to its end. */
function pause(): Promise<void> {
	return new Promise((resolve) => setTimeout(resolve, 5));
}

describe.each(ACTIONS)("the %s action", (name, Action, uuid, drawn) => {
	it("is registered under the identifier the manifest names, with the images the manifest names", () => {
		expect(new Action(share()).manifestId).toBe(uuid);

		const root = "uk.avantmedia.agent-deck.sdPlugin";
		const manifest = JSON.parse(readFileSync(`${root}/manifest.json`, "utf8")) as {
			Actions: { Name: string; UUID: string; Icon: string; States: { Image: string }[] }[];
		};
		const entries = manifest.Actions.filter((entry) => entry.UUID === uuid);
		expect(entries.map((entry) => entry.Name)).toEqual([name]);
		expect(() => readFileSync(`${root}/${entries[0].Icon}.svg`)).not.toThrow();
		expect(() => readFileSync(`${root}/${entries[0].States[0].Image}.png`)).not.toThrow();
		expect(() => readFileSync(`${root}/${entries[0].States[0].Image}@2x.png`)).not.toThrow();
	});

	it("watches SpecForge only while one of its keys is visible", async () => {
		const shared = share();
		const action = new Action(shared);
		expect(shared.calls).toEqual([]);

		await action.onWillAppear(visibility("first"));
		await action.onWillAppear(visibility("second"));
		action.onWillDisappear(visibility("first"));
		expect(shared.calls).toEqual(["start"]);

		action.onWillDisappear(visibility("second"));
		expect(shared.calls).toEqual(["start", "stop"]);

		await action.onWillAppear(visibility("first"));
		expect(shared.calls).toEqual(["start", "stop", "start"]);
	});

	it("draws its part of what the monitor knows on its visible keys, and again when that changes", async () => {
		const shared = share();
		const action = new Action(shared);
		const images = watch(action, "first");

		await action.onWillAppear(visibility("first"));
		expect(images).toHaveLength(1);
		expect(images[0]).toMatch(/^data:image\/svg\+xml,<svg /);
		expect(texts(images[0])).toEqual(drawn);

		// The same numbers are not sent twice.
		shared.notify();
		await pause();
		expect(images).toHaveLength(1);

		shared.monitor.snapshot = () => ({ status: "offline", webOff: false });
		shared.notify();
		await pause();
		expect(images).toHaveLength(2);
		expect(texts(images[1]).at(-1)).toBe("OFFLINE");
	});

	it("survives a key that cannot be drawn: a failure there would end the plugin", async () => {
		const errors: unknown[] = [];
		const shared = share({ log: { ...LOG, error: (...data) => errors.push(data) } });
		shared.monitor.snapshot = () => {
			throw new Error("cannot be drawn");
		};
		const action = new Action(shared);

		await expect(action.onWillAppear(visibility("first"))).resolves.toBeUndefined();
		expect(errors).toHaveLength(1);

		// Nor when the monitor has news.
		expect(shared.notify).not.toThrow();
		await Promise.resolve();
		expect(errors).toHaveLength(2);
	});

	it.each([[4317], [undefined]])("answers a press by opening SpecForge, given where its server is (%s)", async (port) => {
		const asked: (number | undefined)[] = [];
		const open = async (where: number | undefined): Promise<OpenResult> => {
			asked.push(where);
			return "app";
		};
		const action = new Action(share({ port, open }));
		const { event, shown } = press();

		await action.onKeyDown(event);
		expect(asked).toEqual([port]);
		expect(shown).toEqual([]);
	});

	it("shows nothing on the key when the web UI was opened instead of the app", async () => {
		const action = new Action(share({ port: 4317, open: async () => "browser" }));
		const { event, shown } = press();

		await action.onKeyDown(event);
		expect(shown).toEqual([]);
	});

	it("shows a warning when nothing could be opened", async () => {
		const action = new Action(share());
		const { event, shown } = press();

		await action.onKeyDown(event);
		expect(shown).toEqual(["alert"]);
	});

	it("shows a warning, and logs, when opening fails outright", async () => {
		const errors: unknown[] = [];
		const open = async (): Promise<OpenResult> => {
			throw new Error("no such command");
		};
		const action = new Action(share({ open, log: { ...LOG, error: (...data) => errors.push(data) } }));
		const { event, shown } = press();

		await action.onKeyDown(event);
		expect(shown).toEqual(["alert"]);
		expect(errors).toHaveLength(1);
	});
});

describe("the SpecForge actions together", () => {
	it("watch SpecForge once, from the first key of any of them to the last", async () => {
		const shared = share();
		const actions = ACTIONS.map(([, Action]) => new Action(shared));

		for (const [index, action] of actions.entries()) {
			await action.onWillAppear(visibility(`key-${index}`));
		}
		expect(shared.calls).toEqual(["start"]);

		for (const [index, action] of actions.slice(0, -1).entries()) {
			action.onWillDisappear(visibility(`key-${index}`));
		}
		expect(shared.calls).toEqual(["start"]);

		actions.at(-1)!.onWillDisappear(visibility(`key-${actions.length - 1}`));
		expect(shared.calls).toEqual(["start", "stop"]);
	});

	it("draw a key again that comes back while another keeps SpecForge watched, although the numbers are the same", async () => {
		const shared = share();
		const staying = new SpecForgeAction(shared);
		const returning = new OpenPullRequestsAction(shared);
		watch(staying, "staying");
		const images = watch(returning, "returning");

		await staying.onWillAppear(visibility("staying"));
		await returning.onWillAppear(visibility("returning"));
		expect(images).toHaveLength(1);

		// Stream Deck shows the image of the manifest on a key that appears, whatever it showed before.
		returning.onWillDisappear(visibility("returning"));
		await returning.onWillAppear(visibility("returning"));
		expect(images).toHaveLength(2);
		expect(images[1]).toBe(images[0]);
		expect(shared.calls).toEqual(["start"]);
	});

	it("each draw their own part of the same numbers", async () => {
		const shared = share();
		const drawn: string[][] = [];
		for (const [index, [, Action]] of ACTIONS.entries()) {
			const action = new Action(shared);
			const images = watch(action, `key-${index}`);
			await action.onWillAppear(visibility(`key-${index}`));
			drawn.push(texts(images[0]));
		}

		expect(drawn).toEqual(ACTIONS.map(([, , , expected]) => expected));
	});
});

describe("taking the updated pull requests for seen", () => {
	it.each<[OpenResult]>([["app"], ["browser"]])("happens at a press of the Updated PRs key that opened SpecForge (%s)", async (result) => {
		const shared = share({ port: 4317, open: async () => result });
		await new UpdatedPullRequestsAction(shared).onKeyDown(press().event);
		expect(shared.calls).toEqual(["look", "seen"]);
	});

	it("looks as the key is pressed, and sees only once SpecForge has been opened", async () => {
		const order: string[] = [];
		const shared = share({
			port: 4317,
			open: async () => {
				order.push("opening");
				await pause();
				order.push("opened");
				return "app";
			},
		});
		shared.monitor.look = () => {
			order.push("looked");
			return () => void order.push("seen");
		};

		await new UpdatedPullRequestsAction(shared).onKeyDown(press().event);
		expect(order).toEqual(["looked", "opening", "opened", "seen"]);
	});

	it("does not happen when nothing could be opened: nothing was shown", async () => {
		const shared = share();
		await new UpdatedPullRequestsAction(shared).onKeyDown(press().event);
		expect(shared.calls).toEqual(["look"]);
	});

	it("does not happen when opening fails outright", async () => {
		const shared = share({
			open: async () => {
				throw new Error("no such command");
			},
		});
		await new UpdatedPullRequestsAction(shared).onKeyDown(press().event);
		expect(shared.calls).toEqual(["look"]);
	});

	it.each([
		["SpecForge", SpecForgeAction],
		["Active Specs", ActiveSpecsAction],
		["Open PRs", OpenPullRequestsAction],
	] as const)("does not happen at a press of the %s key, which does not count them", async (_, Action) => {
		const shared = share({ port: 4317, open: async () => "app" });
		await new Action(shared).onKeyDown(press().event);
		expect(shared.calls).toEqual([]);
	});
});
