import { describe, expect, it } from "vitest";

import type { Log } from "../server/hook-server";
import type { Host } from "../sessions/processes";
import type { Session } from "../sessions/types";
import { claudeDesktopLink, type FocusSystem, focusSession, openCodeDesktopLink } from "./focus";

const CLAUDE_ID = "c1951b22-7825-4189-b765-47c59569725a";
const OPENCODE_ID = "ses_01JABCDEFGHJKMNPQRSTVWXYZ";

const log: Log = { debug: () => {}, info: () => {}, warn: () => {}, error: () => {} };

/** Builds a waiting session. */
function session(agent: Session["agent"], id: string, process?: Session["process"]): Session {
	return {
		id,
		agent,
		state: "waiting",
		cwd: "/work/project",
		firstSeenAt: 0,
		lastEventAt: 0,
		stateSince: 0,
		backgroundTasks: 0,
		scheduledWakeups: 0,
		process,
	};
}

/**
 * Builds a system in which nothing is found in a terminal, and records the commands that were run.
 * @param options The application the session's process runs under, the names of the processes `pgrep` finds, and
 * the commands that fail; every other command succeeds and prints nothing.
 */
function fakeSystem(options: { host?: Host; running?: string[]; failing?: (file: string, args: string[]) => boolean }) {
	const commands: string[] = [];
	const system: FocusSystem = {
		findHostOf: async () => options.host,
		run: async (file, args) => {
			commands.push([file, ...args.filter((arg) => !arg.includes("\n"))].join(" "));
			const ok = file.endsWith("/pgrep")
				? (options.running ?? []).includes(args.at(-1) ?? "")
				: !(options.failing?.(file, args) ?? false);
			return { ok, status: ok ? 0 : 1, stdout: "" };
		},
	};

	return { system, commands };
}

const PROCESS = { pid: 4242, startedAt: "Sat Dec 26 12:00:00 2026" };

describe("claudeDesktopLink", () => {
	it("names the session by the id Claude Code's hooks report", () => {
		expect(claudeDesktopLink(CLAUDE_ID)).toBe(`claude://resume?session=${CLAUDE_ID}`);
	});

	it("refuses an id that is not a UUID, which could carry parameters of its own", () => {
		expect(claudeDesktopLink(`${CLAUDE_ID}&folder=/`)).toBeUndefined();
		expect(claudeDesktopLink("last")).toBeUndefined();
		expect(claudeDesktopLink("")).toBeUndefined();
	});
});

describe("openCodeDesktopLink", () => {
	it("names the session by the id OpenCode's service reports", () => {
		expect(openCodeDesktopLink(OPENCODE_ID)).toBe(`opencode://session?id=${OPENCODE_ID}`);
	});

	it("refuses an id that could carry parameters of its own", () => {
		expect(openCodeDesktopLink("ses_1&directory=/")).toBeUndefined();
		expect(openCodeDesktopLink("ses_1 2")).toBeUndefined();
		expect(openCodeDesktopLink("")).toBeUndefined();
	});
});

describe("focusSession", () => {
	it("sends the Claude desktop app to a session that runs under it", async () => {
		const { system, commands } = fakeSystem({ host: "claude-desktop" });

		expect(await focusSession(session("claude", CLAUDE_ID, PROCESS), log, system)).toBe("session");
		expect(commands).toEqual([`/usr/bin/open -b com.anthropic.claudefordesktop claude://resume?session=${CLAUDE_ID}`]);
	});

	it("never sends the Claude desktop app to a session that runs in a terminal: it would copy the session in", async () => {
		for (const host of ["iterm", "wezterm", undefined] as const) {
			const { system, commands } = fakeSystem({ host, running: ["Claude", "iTerm2"] });

			await focusSession(session("claude", CLAUDE_ID, { ...PROCESS, tty: "/dev/ttys003" }), log, system);
			expect(commands.filter((command) => command.includes("claude"))).toEqual([]);
		}
	});

	it("never sends the Claude desktop app to a session whose process is not known", async () => {
		const { system, commands } = fakeSystem({ host: "claude-desktop", running: ["Claude"] });

		await focusSession(session("claude", CLAUDE_ID), log, system);
		expect(commands.filter((command) => command.includes("claude"))).toEqual([]);
	});

	it("only activates the Claude desktop app when it does not take the link", async () => {
		const { system, commands } = fakeSystem({ host: "claude-desktop", failing: (_file, args) => args.length > 2 });

		expect(await focusSession(session("claude", CLAUDE_ID, PROCESS), log, system)).toBe("app");
		expect(commands.at(-1)).toBe("/usr/bin/open -b com.anthropic.claudefordesktop");
	});

	it("looks in the terminals when the Claude desktop app cannot even be activated", async () => {
		const { system, commands } = fakeSystem({
			host: "claude-desktop",
			running: ["iTerm2"],
			failing: (_file, args) => args.includes("com.anthropic.claudefordesktop"),
		});

		expect(await focusSession(session("claude", CLAUDE_ID, PROCESS), log, system)).toBe("app");
		expect(commands.at(-1)).toBe("/usr/bin/open -b com.googlecode.iterm2");
	});

	it("sends the OpenCode desktop app to a session while that app is running", async () => {
		const { system, commands } = fakeSystem({ running: ["OpenCode", "iTerm2"] });

		expect(await focusSession(session("opencode", OPENCODE_ID), log, system)).toBe("session");
		expect(commands).toEqual([
			"/usr/bin/pgrep -x OpenCode",
			`/usr/bin/open -b ai.opencode.desktop opencode://session?id=${OPENCODE_ID}`,
		]);
	});

	it("does not start the OpenCode desktop app for a session: it looks in the terminals", async () => {
		const { system, commands } = fakeSystem({ running: ["iTerm2"] });

		expect(await focusSession(session("opencode", OPENCODE_ID), log, system)).toBe("app");
		expect(commands.filter((command) => command.includes("opencode"))).toEqual([]);
		expect(commands.at(-1)).toBe("/usr/bin/open -b com.googlecode.iterm2");
	});

	it("opens no desktop app when no session is waiting", async () => {
		const { system, commands } = fakeSystem({ host: "claude-desktop", running: ["OpenCode", "Claude", "iTerm2"] });

		expect(await focusSession(undefined, log, system)).toBe("app");
		expect(commands.filter((command) => /claude|opencode/i.test(command))).toEqual([]);
	});

	it("reports that nothing could be brought to the front", async () => {
		const { system } = fakeSystem({ failing: () => true });

		expect(await focusSession(session("claude", CLAUDE_ID, PROCESS), log, system)).toBe("none");
	});
});
