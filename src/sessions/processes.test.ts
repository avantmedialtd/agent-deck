import { describe, expect, it } from "vitest";

import { describeProcesses, describeSessionProcess, findHostOf, hostOf, run } from "./processes";

/** Finds a pid that no process has: `ps` rejects out-of-range ids outright, so it must be a plausible one. */
function unusedPid(): number {
	for (let pid = 99_000; pid > 1_000; pid--) {
		try {
			process.kill(pid, 0);
		} catch (error) {
			if ((error as NodeJS.ErrnoException).code === "ESRCH") {
				return pid;
			}
		}
	}

	throw new Error("no unused pid found");
}

// These run the real `ps`: the plugin is macOS only, and what matters here is how its output is read.
describe("describeProcesses", () => {
	it("describes a running process", async () => {
		const found = await describeProcesses([process.pid]);
		expect(found.get(process.pid)).toMatchObject({ pid: process.pid });
		expect(found.get(process.pid)?.startedAt).toMatch(/^\w{3} \w{3} \d{1,2} \d{2}:\d{2}:\d{2} \d{4}$/);
		expect(found.get(process.pid)?.command).not.toBe("");
	});

	it("reports the same start time each time, which is what detects a reused pid", async () => {
		const first = (await describeProcesses([process.pid])).get(process.pid)?.startedAt;
		const second = (await describeProcesses([process.pid])).get(process.pid)?.startedAt;
		expect(first).toBeDefined();
		expect(second).toBe(first);
	});

	it("leaves out processes that do not exist, without failing", async () => {
		const gone = unusedPid();
		expect((await describeProcesses([gone])).size).toBe(0);
		expect([...(await describeProcesses([process.pid, gone])).keys()]).toEqual([process.pid]);
	});

	it("asks nothing when there is nothing to look up", async () => {
		expect((await describeProcesses([])).size).toBe(0);
	});
});

describe("describeSessionProcess", () => {
	it("rejects a pid that is not Claude Code", async () => {
		// This test runs in Node.js, which is not Claude Code.
		expect(await describeSessionProcess(process.pid)).toBeUndefined();
	});

	it("rejects a pid that does not exist", async () => {
		expect(await describeSessionProcess(unusedPid())).toBeUndefined();
	});
});

describe("hostOf", () => {
	const HOME = "/Users/someone";

	it("knows the Claude desktop app by its own copy of Claude Code", () => {
		const command = `${HOME}/Library/Application Support/Claude/claude-code/2.1.358/2e91923ba1d1/claude.app/Contents/MacOS/claude`;
		expect(hostOf(command)).toBe("claude-desktop");
	});

	it("knows the Claude desktop app by itself and by the helper it starts programs through", () => {
		expect(hostOf("/Applications/Claude.app/Contents/MacOS/Claude")).toBe("claude-desktop");
		expect(hostOf("/Applications/Claude.app/Contents/Helpers/disclaimer")).toBe("claude-desktop");
		expect(hostOf(`${HOME}/Applications/Claude.app/Contents/MacOS/Claude`)).toBe("claude-desktop");
	});

	it("does not take Claude Code in a terminal for the desktop app", () => {
		// The copy a terminal runs sits in a `claude.app` too, and differs from the desktop app's by its case alone.
		const command = `${HOME}/.local/share/claude/versions/bundles/2.1.358@2e91923ba1d1.5504ecad/claude.app/Contents/MacOS/claude`;
		for (const terminal of ["claude", "claude bg-spare", "claude bg-pty-host", `${HOME}/.local/bin/claude`, command]) {
			expect(hostOf(terminal)).toBeUndefined();
		}
	});

	it("knows the terminals", () => {
		expect(hostOf("/Applications/iTerm.app/Contents/MacOS/iTerm2")).toBe("iterm");
		expect(hostOf(`${HOME}/Library/Application Support/iTerm2/iTermServer-3.7.7`)).toBe("iterm");
		expect(hostOf("/Applications/WezTerm.app/Contents/MacOS/wezterm-gui")).toBe("wezterm");
	});

	it("knows nothing else", () => {
		for (const command of ["-zsh", "/usr/bin/login", "/sbin/launchd", "/Applications/OpenCode.app/Contents/MacOS/OpenCode", ""]) {
			expect(hostOf(command)).toBeUndefined();
		}
	});
});

describe("findHostOf", () => {
	it("finds nothing for a process that does not exist", async () => {
		expect(await findHostOf(unusedPid())).toBeUndefined();
	});
});

describe("run", () => {
	it("reports the exit status", async () => {
		expect(await run("/usr/bin/true", [])).toMatchObject({ ok: true, status: 0 });
		expect(await run("/usr/bin/false", [])).toMatchObject({ ok: false, status: 1 });
	});

	it("reports no status when the command cannot be started or times out", async () => {
		expect(await run("/nonexistent/command", [])).toMatchObject({ ok: false, status: undefined });
		expect(await run("/bin/sleep", ["5"], 100)).toMatchObject({ ok: false, status: undefined });
	});
});
