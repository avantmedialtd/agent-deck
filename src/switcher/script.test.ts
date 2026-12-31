import { describe, expect, it } from "vitest";

import { helperCommand } from "../osascript/helper";
import type { SwitchAnswer, SwitchRequest } from "./helper";
import { SWITCH_SCRIPT } from "./script";

/** Lets the script be told that an application became active, in its own process: nothing on the screen changes. */
const TESTED_SCRIPT = SWITCH_SCRIPT.replace(
	"const request = JSON.parse(line);",
	`$&
	if (request.do === "pretend") {
		const app = $.NSRunningApplication.runningApplicationWithProcessIdentifier(request.pid);
		$.NSWorkspace.sharedWorkspace.notificationCenter.postNotificationNameObjectUserInfo(
			"NSWorkspaceDidActivateApplicationNotification", $.NSWorkspace.sharedWorkspace, $({ NSWorkspaceApplicationKey: app }));
		return {};
	}`,
);

// Needs macOS, and somebody logged in with a few applications open; the build runs on Linux.
describe.runIf(process.platform === "darwin")("SWITCH_SCRIPT", () => {
	it("notes which application becomes active, and keeps doing so", { timeout: 60_000 }, async ({ skip }) => {
		type Request = SwitchRequest | { do: "pretend"; pid: number };
		const helper = helperCommand<Request, SwitchAnswer>("/usr/bin/osascript", ["-l", "JavaScript", "-e", TESTED_SCRIPT], 20_000)(() => {});
		try {
			const list = async (): Promise<number[]> => ((await helper.ask({ do: "list" })).apps ?? []).map((app) => app.pid);
			skip((await list()).length < 4, "too few applications are open");
			// Many requests in between, since an observer that is not held on to is lost only after a while.
			for (let round = 0; round < 2; round++) {
				const last = (await list()).at(-1) as number;
				await helper.ask({ do: "pretend", pid: last });
				// The one that is really in front stays ahead of it.
				expect((await list()).slice(0, 2)).toContain(last);
				for (let count = 0; count < 20; count++) {
					await list();
				}
			}
		} finally {
			helper.stop();
		}
	});
});
