import { describe, expect, it } from "vitest";

import { helperCommand } from "./helper";

type Request = { do: string };

describe("helperCommand", () => {
	const node = (program: string, timeoutMs = 5_000, onEnd = (): void => {}) =>
		helperCommand<Request, unknown>(process.execPath, ["-e", program], timeoutMs)(onEnd);

	it("answers what is asked, also before the program is ready", async () => {
		const helper = node(`console.log('{"ready":true}');
			require("readline").createInterface({ input: process.stdin }).on("line", (l) => console.log(JSON.stringify({ none: JSON.parse(l).do })));`);
		expect(await helper.ask({ do: "look" })).toEqual({ none: "look" });
		expect(await helper.ask({ do: "look" })).toEqual({ none: "look" });
		helper.stop();
	});

	it("rejects what is still to be answered as soon as it is stopped", async () => {
		let ends = 0;
		const helper = node("setInterval(() => {}, 1000)", 5_000, () => void ends++);
		const answer = expect(helper.ask({ do: "look" })).rejects.toThrow("ended");
		helper.stop();
		expect(ends).toBe(1);
		await answer;
	});

	it("rejects when the program ends, cannot be started, or does not answer, and says that it ended", async () => {
		await expect(node("process.exit(0)").ask({ do: "look" })).rejects.toThrow("ended");
		await expect(helperCommand<Request, unknown>("/nowhere/no-such-program", [], 5_000)(() => {}).ask({ do: "look" })).rejects.toThrow("ended");
		let ended = (): void => {};
		const end = new Promise<void>((resolve) => (ended = resolve));
		await expect(node("setInterval(() => {}, 1000)", 100, ended).ask({ do: "look" })).rejects.toThrow("did not answer");
		await end;
	});
});
