import type { KeyDownEvent, WillAppearEvent, WillDisappearEvent } from "@elgato/streamdeck";
import { describe, expect, it } from "vitest";

import { CHATGPT_USAGE_ACTION_UUID, CLAUDE_USAGE_ACTION_UUID, USAGE_PROVIDERS } from "../config";
import type { UsageMonitor } from "../usage/usage-monitor";
import { ChatGptUsageAction, ClaudeUsageAction } from "./usage";

const LOG = { debug() {}, info() {}, warn() {}, error() {} };

/** Stands in for a monitor, and records what is asked of it. */
function fakeMonitor(fresh = true): { monitor: UsageMonitor; calls: string[] } {
	const calls: string[] = [];
	const monitor = {
		snapshot: () => ({ status: "loading", stale: false, windows: [] }),
		subscribe: () => () => {},
		start: () => void calls.push("start"),
		stop: () => void calls.push("stop"),
		refresh: async () => {
			calls.push("refresh");
			return fresh;
		},
	};
	return { monitor: monitor as unknown as UsageMonitor, calls };
}

/** Builds the event of a key appearing or disappearing. */
function visibility(id: string): WillAppearEvent & WillDisappearEvent {
	return { action: { id } } as unknown as WillAppearEvent & WillDisappearEvent;
}

describe("usage actions", () => {
	it("are registered under the identifiers the manifest names", () => {
		expect(new ClaudeUsageAction(USAGE_PROVIDERS.claude, fakeMonitor().monitor, LOG).manifestId).toBe(CLAUDE_USAGE_ACTION_UUID);
		expect(new ChatGptUsageAction(USAGE_PROVIDERS.chatGpt, fakeMonitor().monitor, LOG).manifestId).toBe(CHATGPT_USAGE_ACTION_UUID);
	});

	it("read the usage only while one of their keys is visible", async () => {
		const { monitor, calls } = fakeMonitor();
		const action = new ClaudeUsageAction(USAGE_PROVIDERS.claude, monitor, LOG);
		expect(calls).toEqual([]);

		await action.onWillAppear(visibility("first"));
		await action.onWillAppear(visibility("second"));
		action.onWillDisappear(visibility("first"));
		expect(calls).not.toContain("stop");

		action.onWillDisappear(visibility("second"));
		expect(calls.at(-1)).toBe("stop");

		await action.onWillAppear(visibility("first"));
		expect(calls.at(-1)).toBe("start");
		action.onWillDisappear(visibility("first"));
	});

	it("survive a key that cannot be drawn: a failure there would end the plugin", async () => {
		const { monitor } = fakeMonitor();
		monitor.snapshot = () => {
			throw new Error("cannot be drawn");
		};
		const errors: unknown[] = [];
		const action = new ClaudeUsageAction(USAGE_PROVIDERS.claude, monitor, { ...LOG, error: (...data) => errors.push(data) });

		await expect(action.onWillAppear(visibility("first"))).resolves.toBeUndefined();
		expect(errors).toHaveLength(1);
		action.onWillDisappear(visibility("first"));
	});

	it.each([
		[true, "ok"],
		[false, "alert"],
	])("answer a press with a refresh, and show whether the reading is fresh (%s)", async (fresh, expected) => {
		const { monitor, calls } = fakeMonitor(fresh);
		const action = new ChatGptUsageAction(USAGE_PROVIDERS.chatGpt, monitor, LOG);
		const shown: string[] = [];
		const key = { showOk: async () => void shown.push("ok"), showAlert: async () => void shown.push("alert") };

		await action.onKeyDown({ action: key } as unknown as KeyDownEvent);
		expect(calls).toEqual(["refresh"]);
		expect(shown).toEqual([expected]);
	});
});
