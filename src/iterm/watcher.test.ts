import { describe, expect, it } from "vitest";

import { REPORT_END } from "./script";
import { watchCommand } from "./watcher";

/** Runs a program of Node's as a watcher, and records what it tells. */
function watching(program: string): { reports: string[]; ended: Promise<void>; stop: () => void; hasEnded: () => boolean } {
	const reports: string[] = [];
	let done = false;
	let stop = (): void => {};
	const ended = new Promise<void>((resolve) => {
		stop = watchCommand(process.execPath, ["-e", program, REPORT_END])({
			onReport: (text) => void reports.push(text),
			onEnd: () => {
				done = true;
				resolve();
			},
		});
	});
	return { reports, ended, stop, hasEnded: () => done };
}

/** Waits until something is the case. */
async function until(condition: () => boolean): Promise<void> {
	while (!condition()) {
		await new Promise((resolve) => setTimeout(resolve, 5));
	}
}

describe("watchCommand", () => {
	it("hands on each report without what ends it, and says when the program has ended", async () => {
		const { reports, ended } = watching(`const end = process.argv[1]; process.stdout.write("one" + end + "two\\nlines" + end);`);
		await ended;
		expect(reports).toEqual(["one", "two\nlines"]);
	});

	it("puts a report together that arrives in pieces, and keeps what is not ended yet to itself", async () => {
		const { reports, ended } = watching(
			`const end = process.argv[1];
			process.stdout.write("fi");
			setTimeout(() => process.stdout.write("rst" + end + "sec"), 30);
			setTimeout(() => process.stdout.write("ond" + end + "never ended"), 60);`,
		);
		await ended;
		expect(reports).toEqual(["first", "second"]);
	});

	it("keeps characters whole that arrive in two pieces", async () => {
		const { reports, ended } = watching(
			`const bytes = Buffer.from("déjà vu 🍄" + process.argv[1]);
			process.stdout.write(bytes.subarray(0, 2));
			setTimeout(() => process.stdout.write(bytes.subarray(2, 12)), 30);
			setTimeout(() => process.stdout.write(bytes.subarray(12)), 60);`,
		);
		await ended;
		expect(reports).toEqual(["déjà vu 🍄"]);
	});

	it("stops the program when told to, and then says nothing more", async () => {
		const { reports, stop, hasEnded } = watching(
			`const end = process.argv[1]; setInterval(() => process.stdout.write("again" + end), 10);`,
		);
		await until(() => reports.length > 0);
		stop();

		const heard = reports.length;
		await new Promise((resolve) => setTimeout(resolve, 100));
		expect(reports).toHaveLength(heard);
		expect(hasEnded()).toBe(false);
	});

	it("says that a program has ended that could not be started", async () => {
		let stop = (): void => {};
		await new Promise<void>((resolve) => {
			stop = watchCommand("/nowhere/no-such-program", [])({ onReport: () => {}, onEnd: resolve });
		});
		expect(() => stop()).not.toThrow();
	});
});
