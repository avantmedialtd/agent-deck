import { execFile } from "node:child_process";

import type { SessionProcess } from "./types";

/** Result of running a command. */
export type CommandResult = {
	/** Whether the command ran and exited with 0. */
	ok: boolean;

	/** Exit status, or `undefined` when the command could not be started or was killed (timed out). */
	status?: number;

	stdout: string;
};

/**
 * Runs a command with a time limit and never rejects.
 * @param file Absolute path of the executable.
 * @param args Arguments; passed as they are, without a shell.
 * @param timeoutMs Time limit in milliseconds.
 * @returns Whether the command succeeded, and its standard output.
 */
export function run(file: string, args: string[], timeoutMs = 2_000): Promise<CommandResult> {
	return new Promise((resolve) => {
		execFile(
			file,
			args,
			// A fixed locale and time zone keep the output, dates in particular, the same from one run to the next.
			{ timeout: timeoutMs, env: { ...process.env, LC_ALL: "C", TZ: "UTC" }, maxBuffer: 4 * 1024 * 1024 },
			(error, stdout) =>
				resolve({
					ok: !error,
					status: !error ? 0 : typeof error.code === "number" ? error.code : undefined,
					stdout: stdout ?? "",
				}),
		);
	});
}

/** A row of `ps` output. */
type ProcessInfo = { pid: number; tty?: string; startedAt: string; command: string };

/**
 * Describes running processes.
 * @param pids Process ids to look up.
 * @returns A row per process that exists, by pid.
 * @throws When `ps` could not be run: an empty answer must never be mistaken for "none of them exist".
 */
export async function describeProcesses(pids: number[]): Promise<Map<number, ProcessInfo>> {
	const found = new Map<number, ProcessInfo>();
	if (pids.length === 0) {
		return found;
	}

	// `ps` exits with 1 when none of the pids exist; anything else (a timeout, a failure to start) is no answer.
	const { status, stdout } = await run("/bin/ps", ["-o", "pid=,tty=,lstart=,comm=", "-p", pids.join(",")]);
	if (status !== 0 && status !== 1) {
		throw new Error(`ps failed (${status === undefined ? "not run or timed out" : `exit status ${status}`})`);
	}

	for (const line of stdout.split("\n")) {
		// "  8919 ttys005  Sat Dec 26 12:23:45 2026 claude"
		const match = /^\s*(\d+)\s+(\S+)\s+(\S+\s+\S+\s+\d+\s+[\d:]+\s+\d+)\s+(.*)$/.exec(line);
		if (match) {
			const [, pid, tty, startedAt, command] = match;
			found.set(Number.parseInt(pid, 10), {
				pid: Number.parseInt(pid, 10),
				tty: tty === "??" || tty === "-" ? undefined : `/dev/${tty}`,
				startedAt: startedAt.replace(/\s+/g, " "),
				command: command.trim(),
			});
		}
	}

	return found;
}

/**
 * Describes the process of a session from the pid its hook reported.
 * @param pid Process id.
 * @returns The process, or `undefined` when it does not exist or is not Claude Code: the pid is only as
 * trustworthy as whoever posted it.
 */
export async function describeSessionProcess(pid: number): Promise<SessionProcess | undefined> {
	const info = (await describeProcesses([pid])).get(pid);
	if (!info || !/claude/i.test(info.command)) {
		return undefined;
	}

	return { pid: info.pid, startedAt: info.startedAt, tty: info.tty };
}

/**
 * The application a session's process runs under: a terminal, or the Claude desktop app, which runs Claude Code
 * sessions of its own.
 */
export type Host = "iterm" | "wezterm" | "claude-desktop";

/**
 * The Claude desktop app's own copy of Claude Code, and the app itself with the helper it starts that copy through.
 * The second is matched to the letter and to the end: the copy a terminal runs sits in a `claude.app` as well.
 */
const CLAUDE_DESKTOP = [
	/\/Library\/Application Support\/Claude\/claude-code\//,
	/\/Claude\.app\/Contents\/(?:MacOS\/Claude|Helpers\/disclaimer)$/,
];

/**
 * Tells which application a command belongs to.
 * @param command The executable of a process, as `ps -o comm=` prints it.
 * @returns The application, or `undefined` when the command is none of the known ones.
 */
export function hostOf(command: string): Host | undefined {
	if (CLAUDE_DESKTOP.some((pattern) => pattern.test(command))) {
		return "claude-desktop";
	}
	if (/iTerm/i.test(command)) {
		return "iterm";
	}
	if (/wezterm/i.test(command)) {
		return "wezterm";
	}

	return undefined;
}

/**
 * Finds the application a process runs under by walking up from it through its ancestors.
 * @param pid Process id to start from.
 * @returns The application, or `undefined` when neither the process nor any ancestor belongs to a known one.
 */
export async function findHostOf(pid: number): Promise<Host | undefined> {
	let current = pid;
	for (let depth = 0; depth < 20 && current > 1; depth++) {
		const { ok, stdout } = await run("/bin/ps", ["-o", "ppid=,comm=", "-p", String(current)]);
		const match = /^\s*(\d+)\s+(.*)$/.exec(stdout.trim());
		if (!ok || !match) {
			return undefined;
		}

		const host = hostOf(match[2]);
		if (host) {
			return host;
		}

		current = Number.parseInt(match[1], 10);
	}

	return undefined;
}
