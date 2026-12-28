import { describe, expect, it } from "vitest";

import type { Log } from "../server/hook-server";
import { SELECT_SCRIPT } from "./script";
import { type SelectSystem, selectITermTab } from "./select";

const log: Log = { debug: () => {}, info: () => {}, warn: () => {}, error: () => {} };

/**
 * Builds a system that records the commands that were run.
 * @param answers What `osascript` prints, and whether `open` succeeds.
 */
function fakeSystem(answers: { script?: string; scriptFails?: boolean; openFails?: boolean }) {
	const commands: string[][] = [];
	const system: SelectSystem = {
		run: async (file, args) => {
			commands.push([file, ...args]);
			if (file === "/usr/bin/osascript") {
				return { ok: !answers.scriptFails, status: answers.scriptFails ? 1 : 0, stdout: answers.script ?? "" };
			}

			return { ok: !answers.openFails, status: answers.openFails ? 1 : 0, stdout: "" };
		},
	};
	return { system, commands };
}

describe("selectITermTab", () => {
	it("asks iTerm for the session by its id, which is passed beside the script and not in it", async () => {
		const { system, commands } = fakeSystem({ script: "session\n" });
		expect(await selectITermTab("0A1B2C3D-4E5F", log, system)).toBe("session");
		expect(commands).toEqual([["/usr/bin/osascript", "-e", SELECT_SCRIPT, "--", "0A1B2C3D-4E5F"]]);
		expect(SELECT_SCRIPT).not.toContain("0A1B2C3D");
	});

	it("hands nothing to osascript that is not an id: one that begins with a dash would be an option, -e a script", async () => {
		for (const forged of ['-edo shell script "touch /tmp/pwned"', "-e", "--", "", "a b", "a\nb", "x".repeat(200)]) {
			const { system, commands } = fakeSystem({ script: "session" });
			expect(await selectITermTab(forged, log, system)).toBe("app");
			expect(commands).toEqual([["/usr/bin/open", "-b", "com.googlecode.iterm2"]]);
		}
	});

	it("brings iTerm alone to the front when the tab is gone", async () => {
		const { system, commands } = fakeSystem({ script: "" });
		expect(await selectITermTab("gone", log, system)).toBe("app");
		expect(commands.at(-1)).toEqual(["/usr/bin/open", "-b", "com.googlecode.iterm2"]);
	});

	it("does the same when iTerm may not be scripted", async () => {
		const { system } = fakeSystem({ scriptFails: true, script: "session" });
		expect(await selectITermTab("any", log, system)).toBe("app");
	});

	it("does not ask iTerm for a tab when the key shows none", async () => {
		const { system, commands } = fakeSystem({});
		expect(await selectITermTab(undefined, log, system)).toBe("app");
		expect(commands).toEqual([["/usr/bin/open", "-b", "com.googlecode.iterm2"]]);
	});

	it("says so when not even iTerm could be brought to the front", async () => {
		const { system } = fakeSystem({ openFails: true });
		expect(await selectITermTab(undefined, log, system)).toBe("none");
		expect(await selectITermTab("gone", log, system)).toBe("none");
	});
});
