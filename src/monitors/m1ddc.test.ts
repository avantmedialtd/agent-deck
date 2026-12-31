import { describe, expect, it } from "vitest";

import type { CommandResult } from "../sessions/processes";
import { createM1ddc, parseDisplays } from "./m1ddc";

const OK = (stdout: string): CommandResult => ({ ok: true, status: 0, stdout });

/** Builds the client around a stand-in for the program, which is installed at `/b/m1ddc` only. */
function build(answer: (args: string[]) => CommandResult | Promise<CommandResult>, installed = ["/b/m1ddc"]) {
	const calls: [string, string[]][] = [];
	const m1ddc = createM1ddc({
		paths: ["/a/m1ddc", "/b/m1ddc"],
		timeoutMs: 1_000,
		exists: async (path) => installed.includes(path),
		run: async (file, args) => {
			calls.push([file, args]);
			return answer(args);
		},
	});
	return { m1ddc, calls };
}

describe("parseDisplays", () => {
	it("reads names and serial numbers", () => {
		expect(parseDisplays("[1] Acme 27 (SER1) \n[2] Acme (Pro) 4K (SER 2) \n")).toEqual([
			{ serial: "SER1", name: "Acme 27" },
			{ serial: "SER 2", name: "Acme (Pro) 4K" },
		]);
	});

	it("keeps a monitor macOS shows nothing on", () => {
		expect(parseDisplays("[1] Acme 27 (SER1) - no matching macOS display\n")).toEqual([{ serial: "SER1", name: "Acme 27" }]);
	});

	it("leaves out what cannot be addressed, and a serial number that comes twice", () => {
		const output = "[1] Acme (-) \n[2] (EDID not readable: (iokit/common) general error)\n[3] Acme (S) \n[4] Other (S) \nnoise\n";
		expect(parseDisplays(output)).toEqual([{ serial: "S", name: "Acme" }]);
	});
});

describe("createM1ddc", () => {
	it("runs the first copy there is, with the serial number and the input as arguments of their own", async () => {
		const { m1ddc, calls } = build((args) => OK(args.includes("get") ? "19\n" : "Writing 17\n"));
		expect(await m1ddc.getInput("SER1")).toEqual({ kind: "ok", value: 19 });
		expect(await m1ddc.setInput("SER1", 17)).toEqual({ kind: "ok", value: undefined });
		expect(calls).toEqual([
			["/b/m1ddc", ["display", "serial=SER1", "get", "input"]],
			["/b/m1ddc", ["display", "serial=SER1", "set", "input", "17"]],
		]);
	});

	it("says that it is not installed, and finds it once it is", async () => {
		const installed: string[] = [];
		const { m1ddc } = build(() => OK("[1] Acme (S) \n"), installed);
		expect(await m1ddc.list()).toEqual({ kind: "missing" });
		installed.push("/a/m1ddc");
		expect(await m1ddc.list()).toEqual({ kind: "ok", value: [{ serial: "S", name: "Acme" }] });
	});

	it("passes on why it failed", async () => {
		const reasons: CommandResult[] = [
			{ ok: false, status: 1, stdout: "DDC communication failure: no valid reply\n" },
			{ ok: false, status: 1, stdout: "" },
			{ ok: false, stdout: "" },
			OK("nonsense"),
		];
		const { m1ddc } = build(() => reasons.shift() ?? OK("1"));
		const answers = [await m1ddc.getInput("S"), await m1ddc.getInput("S"), await m1ddc.getInput("S"), await m1ddc.getInput("S")];
		expect(answers.map((answer) => (answer.kind === "failed" ? answer.reason : answer.kind))).toEqual([
			"DDC communication failure: no valid reply",
			"exit status 1",
			"it did not run or timed out",
			"it did not print an input",
		]);
	});

	it("runs one command at a time, and goes on after one that throws", async () => {
		let running = 0;
		let most = 0;
		const { m1ddc, calls } = build(async (args) => {
			most = Math.max(most, ++running);
			await new Promise((resolve) => setTimeout(resolve, 1));
			running -= 1;
			if (args.includes("serial=BAD")) {
				throw new Error("cannot be run");
			}
			return OK("15");
		});
		const answers = await Promise.all([m1ddc.getInput("BAD"), m1ddc.getInput("A"), m1ddc.setInput("B", 17), m1ddc.list()]);
		expect(answers.map(({ kind }) => kind)).toEqual(["failed", "ok", "ok", "ok"]);
		expect(calls).toHaveLength(4);
		expect(most).toBe(1);
	});
});
