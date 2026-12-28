import { describe, expect, it } from "vitest";

import type { Log } from "../server/hook-server";
import { bundleOf, openSpecForge, type OpenSystem, parseListenerPids } from "./open";

const APP = "/Applications/SpecForge.app/Contents/MacOS/specforge";
const DEV_BUILD = "/Users/ada/Developer/specforge/target/debug/specforge";

/**
 * Builds a system and records the commands that were run.
 * @param options What `lsof` prints, the executable of each process by pid, what the script that activates a
 * process prints, and the commands that fail; every other command succeeds and prints nothing. A run of the
 * script is recorded as `activate` and the pid.
 */
function fakeSystem(options: {
	lsof?: string;
	processes?: Record<number, string>;
	activating?: string;
	failing?: (file: string, args: string[]) => boolean;
}) {
	const commands: string[] = [];
	const system: OpenSystem = {
		run: async (file, args) => {
			const script = file.endsWith("/osascript");
			commands.push(script ? `activate ${args.slice(args.indexOf("--") + 1).join(" ")}` : [file, ...args].join(" "));
			if (options.failing?.(file, args)) {
				return { ok: false, status: 1, stdout: "" };
			}

			if (file.endsWith("/lsof")) {
				return options.lsof === undefined ? { ok: false, status: 1, stdout: "" } : { ok: true, status: 0, stdout: options.lsof };
			}

			if (file.endsWith("/ps")) {
				const command = options.processes?.[Number(args.at(-1))];
				return command === undefined ? { ok: false, status: 1, stdout: "" } : { ok: true, status: 0, stdout: `${command}\n` };
			}

			return { ok: true, status: 0, stdout: script ? `${options.activating ?? ""}\n` : "" };
		},
	};

	return { system, commands };
}

/** Builds a logger that keeps what it is told. */
function recorder(): { log: Log; lines: string[] } {
	const lines: string[] = [];
	const record = (...data: unknown[]): void => void lines.push(data.join(" "));
	return { log: { debug() {}, info: record, warn: record, error: record }, lines };
}

/** Lists the commands that opened something. */
function opened(commands: string[]): string[] {
	return commands.filter((command) => command.startsWith("/usr/bin/open "));
}

describe("parseListenerPids", () => {
	it("reads the process that listens on the loopback address", () => {
		expect(parseListenerPids("p75601\nf17\nn127.0.0.1:4317\n", 4317)).toEqual([75601]);
	});

	it("takes a socket bound to every address, which gets what is sent to the loopback address when no other does", () => {
		expect(parseListenerPids("p812\nf9\nn*:4317\n", 4317)).toEqual([812]);
	});

	it("leaves out a process bound to every address when another holds the loopback address itself", () => {
		// What is sent to the loopback address goes to the second alone, whichever lsof lists first.
		expect(parseListenerPids("p812\nf9\nn*:4317\np75601\nf17\nn127.0.0.1:4317\n", 4317)).toEqual([75601]);
		expect(parseListenerPids("p75601\nf17\nn127.0.0.1:4317\np812\nf9\nn*:4317\n", 4317)).toEqual([75601]);
	});

	it("leaves out a process that listens on the port at another address, or on another port", () => {
		const output = "p100\nf3\nn[::1]:4317\np200\nf4\nn192.168.1.20:4317\np300\nf5\nn127.0.0.1:43170\np400\nf6\nn127.0.0.1:4317\n";
		expect(parseListenerPids(output, 4317)).toEqual([400]);
	});

	it("names a process once, however many of its sockets listen", () => {
		expect(parseListenerPids("p500\nf3\nn127.0.0.1:4317\nf4\nn*:4317\n", 4317)).toEqual([500]);
	});

	it.each(["", "n127.0.0.1:4317\n", "pabc\nn127.0.0.1:4317\n", "p1\nn127.0.0.1:4317\n", "p0\nn127.0.0.1:4317\n"])(
		"finds nobody in output that names no process to speak of (%j)",
		(output) => {
			expect(parseListenerPids(output, 4317)).toEqual([]);
		},
	);
});

describe("bundleOf", () => {
	it("finds the application an executable is the program of", () => {
		expect(bundleOf(APP)).toBe("/Applications/SpecForge.app");
		expect(bundleOf("/Users/ada/My Apps/SpecForge Beta.app/Contents/MacOS/specforge")).toBe("/Users/ada/My Apps/SpecForge Beta.app");
	});

	it.each([
		// SpecForge's standalone server, and a development build of its app.
		"/opt/homebrew/lib/node_modules/@avantmedia/specforge/bin/specforge-serve",
		"/Users/ada/Developer/specforge/target/debug/specforge",
		"specforge",
		"",
		// Not the program of a bundle, though inside one.
		"/Applications/SpecForge.app/Contents/Resources/specforge-serve",
		"SpecForge.app/Contents/MacOS/specforge",
	])("finds none for %j", (command) => {
		expect(bundleOf(command)).toBeUndefined();
	});
});

describe("openSpecForge", () => {
	it("activates the app that serves, by its bundle", async () => {
		const { system, commands } = fakeSystem({ lsof: "p75601\nf17\nn127.0.0.1:4317\n", processes: { 75601: APP } });
		const { log, lines } = recorder();

		expect(await openSpecForge(4317, log, system)).toBe("app");
		expect(commands[0]).toBe("/usr/sbin/lsof -nP -iTCP:4317 -sTCP:LISTEN -Fpn");
		expect(commands[1]).toBe("/bin/ps -o comm= -p 75601");
		expect(opened(commands)).toEqual(["/usr/bin/open /Applications/SpecForge.app"]);
		expect(lines).toEqual(["Activated the SpecForge app"]);
	});

	it("activates SpecForge, not an app that listens on the same port on every address", async () => {
		const { system, commands } = fakeSystem({
			lsof: "p812\nf9\nn*:4317\np75601\nf17\nn127.0.0.1:4317\n",
			processes: { 812: "/Applications/Docker.app/Contents/MacOS/com.docker.backend", 75601: APP },
		});

		expect(await openSpecForge(4317, recorder().log, system)).toBe("app");
		expect(opened(commands)).toEqual(["/usr/bin/open /Applications/SpecForge.app"]);
		expect(commands).not.toContain("/bin/ps -o comm= -p 812");
	});

	it("activates the copy that serves, not the installed one", async () => {
		const beta = "/Users/ada/Applications/SpecForge Beta.app";
		const { system, commands } = fakeSystem({ lsof: "p9\nn127.0.0.1:5000\n", processes: { 9: `${beta}/Contents/MacOS/specforge` } });

		expect(await openSpecForge(5000, recorder().log, system)).toBe("app");
		expect(opened(commands)).toEqual([`/usr/bin/open ${beta}`]);
	});

	it("activates a development build of the app, which has no bundle, by its process", async () => {
		const { system, commands } = fakeSystem({ lsof: "p42\nn127.0.0.1:4317\n", processes: { 42: DEV_BUILD }, activating: "app" });
		const { log, lines } = recorder();

		expect(await openSpecForge(4317, log, system)).toBe("app");
		expect(commands.slice(2)).toEqual(["activate 42"]);
		expect(lines).toEqual(["Activated a development build of the SpecForge app"]);
	});

	it("opens the web UI when a development build cannot be activated, and says why", async () => {
		const { system, commands } = fakeSystem({ lsof: "p42\nn127.0.0.1:4317\n", processes: { 42: DEV_BUILD }, activating: "failed -1743" });
		const { log, lines } = recorder();

		expect(await openSpecForge(4317, log, system)).toBe("browser");
		expect(opened(commands)).toEqual(["/usr/bin/open http://127.0.0.1:4317/"]);
		expect(lines[0]).toBe("Could not activate the program that serves SpecForge: failed -1743");
	});

	it("opens the web UI when the script that activates a process does not finish", async () => {
		const { system, commands } = fakeSystem({
			lsof: "p42\nn127.0.0.1:4317\n",
			processes: { 42: DEV_BUILD },
			failing: (file) => file.endsWith("/osascript"),
		});
		const { log, lines } = recorder();

		expect(await openSpecForge(4317, log, system)).toBe("browser");
		expect(opened(commands)).toEqual(["/usr/bin/open http://127.0.0.1:4317/"]);
		expect(lines[0]).toBe("Could not activate the program that serves SpecForge: osascript failed or timed out");
	});

	it("opens the web UI in the browser when the standalone server serves, which is no application", async () => {
		const { system, commands } = fakeSystem({ lsof: "p42\nn127.0.0.1:4317\n", processes: { 42: "/usr/local/bin/specforge-serve" } });
		const { log, lines } = recorder();

		expect(await openSpecForge(4317, log, system)).toBe("browser");
		expect(opened(commands)).toEqual(["/usr/bin/open http://127.0.0.1:4317/"]);
		expect(lines).toEqual(["Opened SpecForge's web UI in the browser: no desktop app that serves it was activated"]);
	});

	it("opens the web UI when it cannot be told what serves", async () => {
		for (const options of [{}, { lsof: "" }, { lsof: "p42\nn127.0.0.1:4317\n" }]) {
			const { system, commands } = fakeSystem(options);
			expect(await openSpecForge(4444, recorder().log, system)).toBe("browser");
			expect(opened(commands)).toEqual(["/usr/bin/open http://127.0.0.1:4444/"]);
		}
	});

	it("opens the web UI when the app that serves cannot be activated", async () => {
		const { system, commands } = fakeSystem({
			lsof: "p75601\nn127.0.0.1:4317\n",
			processes: { 75601: APP },
			failing: (file, args) => file.endsWith("/open") && args[0].endsWith(".app"),
		});

		expect(await openSpecForge(4317, recorder().log, system)).toBe("browser");
		expect(opened(commands)).toEqual(["/usr/bin/open /Applications/SpecForge.app", "/usr/bin/open http://127.0.0.1:4317/"]);
	});

	it("activates the installed app, or starts it, while no server is being watched", async () => {
		const { system, commands } = fakeSystem({});
		const { log, lines } = recorder();

		expect(await openSpecForge(undefined, log, system)).toBe("app");
		expect(commands).toEqual(["/usr/bin/open -b com.avantmedia.specforge"]);
		expect(lines).toEqual(["Opened the SpecForge app"]);
	});

	it("says so when there is nothing to open", async () => {
		const { system } = fakeSystem({ failing: (file) => file.endsWith("/open") });
		const { log, lines } = recorder();

		expect(await openSpecForge(undefined, log, system)).toBe("none");
		expect(lines).toEqual(["Failed to open the SpecForge app"]);
	});

	it("falls back to the installed app when neither the serving app nor the web UI opens", async () => {
		const { system, commands } = fakeSystem({ failing: (file, args) => file.endsWith("/open") && args[0] !== "-b" });

		expect(await openSpecForge(4317, recorder().log, system)).toBe("app");
		expect(opened(commands)).toEqual(["/usr/bin/open http://127.0.0.1:4317/", "/usr/bin/open -b com.avantmedia.specforge"]);
	});
});
