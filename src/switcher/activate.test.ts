import { describe, expect, it } from "vitest";

import type { CommandResult } from "../sessions/processes";
import { activateApp } from "./activate";

/** Records the commands that are run, and answers each the same. */
function system(result: Partial<CommandResult>) {
	const commands: string[][] = [];
	const run = async (file: string, args: string[]): Promise<CommandResult> => {
		commands.push([file, ...args]);
		return { ok: true, status: 0, stdout: "", ...result } as CommandResult;
	};
	return { commands, run };
}

describe("activateApp", () => {
	it("opens the bundle of an application that has one", async () => {
		const { commands, run } = system({});
		expect(await activateApp({ pid: 7, name: "Notes", bundle: "/Applications/My Notes.app" }, run)).toBe(true);
		expect(commands).toEqual([["/usr/bin/open", "-a", "/Applications/My Notes.app"]]);
		expect(await activateApp({ pid: 7, name: "Notes", bundle: "/x.app" }, system({ ok: false }).run)).toBe(false);
	});

	it("never opens a bare executable, but activates its process", async () => {
		const { commands, run } = system({ stdout: "app\n" });
		expect(await activateApp({ pid: 7, name: "notes" }, run)).toBe(true);
		expect(commands).toHaveLength(1);
		expect(commands[0][0]).toBe("/usr/bin/osascript");
		expect(commands[0].at(-1)).toBe("7");
		expect(await activateApp({ pid: 7, name: "notes" }, system({ stdout: "failed -1743" }).run)).toBe(false);
	});
});
