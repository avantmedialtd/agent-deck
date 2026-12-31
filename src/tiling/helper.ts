import { spawn } from "node:child_process";
import { createInterface } from "node:readline";

import type { Rect } from "./plan";
import { TILE_SCRIPT } from "./script";

/** What is asked of the script; see {@link TILE_SCRIPT}. */
export type TileRequest = { do: "look" } | { do: "place"; frame: Rect; right: boolean };

/** What the script answers. */
export type TileAnswer = { window?: Rect; same?: boolean; screens?: Rect[]; none?: string; message?: string };

/** A running script. */
export type TileHelper = {
	/** Asks one thing; the next only once this is answered. Rejects when the script ends or takes too long. */
	ask: (request: TileRequest) => Promise<TileAnswer>;

	/** Ends the script. */
	stop: () => void;
};

/**
 * Starts a helper.
 * @param onEnd Invoked once when it has ended, whether or not it was stopped.
 */
export type StartTileHelper = (onEnd: () => void) => TileHelper;

/**
 * Builds what starts {@link TILE_SCRIPT}.
 * @param timeoutMs How long an answer may take, in milliseconds, before the script is taken for stuck and ended.
 * @returns What starts the script.
 */
export function tileHelper(timeoutMs: number): StartTileHelper {
	return helperCommand("/usr/bin/osascript", ["-l", "JavaScript", "-e", TILE_SCRIPT], timeoutMs);
}

/**
 * Builds what starts a program that says `{"ready":true}`, and then answers each line of JSON with one.
 * @param file Absolute path of the executable.
 * @param args Arguments; passed as they are, without a shell.
 * @param timeoutMs See {@link tileHelper}.
 * @returns What starts the program.
 */
export function helperCommand(file: string, args: string[], timeoutMs: number): StartTileHelper {
	return (onEnd) => {
		// The script ends when its input closes, so it does not outlive the plugin, however that ends.
		const child = spawn(file, args, { stdio: ["pipe", "pipe", "ignore"] });
		let ended = false;
		let waiting: { resolve: (answer: TileAnswer) => void; reject: (error: Error) => void } | undefined;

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
				const answer = JSON.parse(line) as TileAnswer & { ready?: boolean };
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
					return await new Promise<TileAnswer>((resolve, reject) => {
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
			stop: () => void child.kill(),
		};
	};
}
