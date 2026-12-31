import { access, constants } from "node:fs/promises";

import { type CommandResult, run } from "../sessions/processes";

/** A monitor that can be controlled. */
export type Display = {
	/** Its serial number: what tells it from another of the same make, and stays the same. */
	serial: string;

	/** Its name, as the monitor gives it. */
	name: string;
};

/** What asking m1ddc for something came to. */
export type Answer<T> =
	| { kind: "ok"; value: T }
	/** m1ddc is not installed. */
	| { kind: "missing" }
	/** m1ddc ran and failed, or did not finish. */
	| { kind: "failed"; reason: string };

/** Controls monitors through m1ddc. */
export type M1ddc = {
	/** Lists the monitors that can be controlled. */
	list(): Promise<Answer<Display[]>>;

	/** Reads which input a monitor shows. */
	getInput(serial: string): Promise<Answer<number>>;

	/** Makes a monitor show an input. That it was told to is all this says: m1ddc does not check that it did. */
	setInput(serial: string, input: number): Promise<Answer<void>>;
};

/** Options of {@link createM1ddc}. */
export type M1ddcOptions = {
	/** Where m1ddc may be, the first choice first. Stream Deck does not pass on the `PATH` of a shell. */
	paths: string[];

	/** How long a command may take, in milliseconds. */
	timeoutMs: number;

	/** Runs a command; replaced in tests. */
	run?: (file: string, args: string[], timeoutMs: number) => Promise<CommandResult>;

	/** Tells whether a file can be run; replaced in tests. */
	exists?: (path: string) => Promise<boolean>;
};

/**
 * Reads what `m1ddc display list all` printed.
 *
 * A line is `[1] Name (SERIAL) `, with a remark after it for a monitor macOS shows nothing on, as may happen while
 * the monitor shows another computer. A monitor that gives no serial number has a dash there and is left out:
 * there is nothing lasting to address it by. So is one whose line says it could not be read.
 * @param output The output.
 * @returns The monitors, each serial number once.
 */
export function parseDisplays(output: string): Display[] {
	const displays = new Map<string, Display>();
	for (const line of output.split("\n")) {
		const [, name, serial] = /^\[\d+\] (.+?) \(([^()]+)\)(?: - .*)?\s*$/.exec(line) ?? [];
		if (serial !== undefined && serial !== "-" && !displays.has(serial)) {
			displays.set(serial, { serial, name });
		}
	}

	return [...displays.values()];
}

/**
 * Creates what controls monitors through m1ddc.
 *
 * One command runs at a time, whichever monitor it is for: every one of them looks at all the monitors first to
 * find its own, and nothing in m1ddc keeps two from talking to one monitor at once.
 * @param options Options.
 * @returns The functions; none of them rejects.
 */
export function createM1ddc(options: M1ddcOptions): M1ddc {
	const { paths, timeoutMs } = options;
	const execute = options.run ?? run;
	const exists =
		options.exists ??
		((path: string) =>
			access(path, constants.X_OK).then(
				() => true,
				() => false,
			));

	/** The last command that was asked for; settles once it is done. */
	let last: Promise<unknown> = Promise.resolve();

	const command = async (args: string[]): Promise<Answer<string>> => {
		for (const path of paths) {
			if (await exists(path)) {
				const { ok, status, stdout } = await execute(path, args, timeoutMs);
				// m1ddc says what went wrong on its standard output.
				const said = stdout.trim().split("\n")[0].slice(0, 200);
				return ok
					? { kind: "ok", value: stdout }
					: { kind: "failed", reason: status === undefined ? "it did not run or timed out" : said || `exit status ${status}` };
			}
		}

		return { kind: "missing" };
	};

	const ask = (args: string[]): Promise<Answer<string>> => {
		const answer = last
			.then(() => command(args))
			.catch((error: unknown): Answer<string> => ({ kind: "failed", reason: String(error) }));
		last = answer;
		return answer;
	};

	return {
		async list() {
			const answer = await ask(["display", "list", "all"]);
			return answer.kind === "ok" ? { kind: "ok", value: parseDisplays(answer.value) } : answer;
		},

		async getInput(serial) {
			const answer = await ask(["display", `serial=${serial}`, "get", "input"]);
			if (answer.kind !== "ok") {
				return answer;
			}

			const text = answer.value.trim();
			return /^\d{1,5}$/.test(text) ? { kind: "ok", value: Number(text) } : { kind: "failed", reason: "it did not print an input" };
		},

		async setInput(serial, input) {
			const answer = await ask(["display", `serial=${serial}`, "set", "input", String(input)]);
			return answer.kind === "ok" ? { kind: "ok", value: undefined } : answer;
		},
	};
}
