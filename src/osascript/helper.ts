import { spawn } from "node:child_process";
import { createInterface } from "node:readline";

/** A running script that answers what it is asked. */
export type Helper<Request, Answer> = {
	/** Asks one thing; the next only once this is answered. Rejects when the script ends or takes too long. */
	ask: (request: Request) => Promise<Answer>;

	/** Ends the script, and rejects what has not been answered. */
	stop: () => void;
};

/**
 * Starts a helper.
 * @param onEnd Invoked once when it has ended, whether or not it was stopped.
 */
export type StartHelper<Request, Answer> = (onEnd: () => void) => Helper<Request, Answer>;

/**
 * Builds what starts a program that says `{"ready":true}`, and then answers each line of JSON with one.
 * @param file Absolute path of the executable.
 * @param args Arguments; passed as they are, without a shell.
 * @param timeoutMs How long an answer may take, in milliseconds, before the program is taken for stuck and ended.
 * @returns What starts the program.
 */
export function helperCommand<Request, Answer>(file: string, args: string[], timeoutMs: number): StartHelper<Request, Answer> {
	return (onEnd) => {
		// The script ends when its input closes, so it does not outlive the plugin, however that ends.
		const child = spawn(file, args, { stdio: ["pipe", "pipe", "ignore"] });
		let ended = false;
		let waiting: { resolve: (answer: Answer) => void; reject: (error: Error) => void } | undefined;

		const end = (): void => {
			if (!ended) {
				ended = true;
				waiting?.reject(new Error("the script ended"));
				onEnd();
			}
		};
		// Both are needed: a program that cannot be started has an error and no exit.
		child.on("error", end);
		child.on("close", end);
		child.stdin.on("error", () => {});
		child.stdout.on("error", () => {});

		createInterface({ input: child.stdout }).on("line", (line) => {
			try {
				const answer = JSON.parse(line) as Answer & { ready?: boolean };
				if (!answer.ready) {
					waiting?.resolve(answer);
				}
			} catch {
				// Not an answer: whatever writes this is not the script.
				child.kill();
			}
		});

		return {
			ask: async (request) => {
				if (ended) {
					throw new Error("the script ended");
				}

				let timer: NodeJS.Timeout | undefined;
				try {
					return await new Promise<Answer>((resolve, reject) => {
						waiting = { resolve, reject };
						timer = setTimeout(() => {
							reject(new Error("the script did not answer"));
							child.kill();
						}, timeoutMs);
						// What is asked before the script is ready waits in the pipe.
						child.stdin.write(`${JSON.stringify(request)}\n`);
					});
				} finally {
					clearTimeout(timer);
					waiting = undefined;
				}
			},
			stop: () => {
				// At once, not when the program is gone: an answer still on its way is no longer wanted.
				end();
				child.kill();
			},
		};
	};
}
