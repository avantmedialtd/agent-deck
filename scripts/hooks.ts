/**
 * Installs the plugin's hooks into, or removes them from, a Claude Code settings file.
 *
 *   node scripts/hooks.ts install   [--dry-run] [--settings <file>]
 *   node scripts/hooks.ts uninstall [--dry-run] [--settings <file>]
 *
 * Run by Node.js directly (type stripping), so only erasable TypeScript syntax is used here.
 */
import { spawnSync } from "node:child_process";
import {
	constants,
	copyFileSync,
	existsSync,
	lstatSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	realpathSync,
	renameSync,
	rmSync,
	statSync,
	writeFileSync,
} from "node:fs";
import { homedir, tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { parseArgs } from "node:util";

import { FORMER_HOOK_PATHS, HOOK_PATH, PID_HEADER, SOCKET_HOME_PATH } from "../src/config.ts";
import { mergeHooks, unmergeHooks, type HookTarget, type Settings } from "../src/hooks/settings.ts";

const USAGE = "Usage: node scripts/hooks.ts <install|uninstall> [--dry-run] [--settings <file>]";

let parsed;
try {
	parsed = parseArgs({
		allowPositionals: true,
		options: {
			"dry-run": { type: "boolean", default: false },
			settings: { type: "string", default: join(homedir(), ".claude", "settings.json") },
		},
	});
} catch (error) {
	fail(`${(error as Error).message}\n${USAGE}`);
}

const { positionals, values } = parsed;
const command = positionals[0];
if (positionals.length !== 1 || (command !== "install" && command !== "uninstall")) {
	fail(USAGE);
}

// The socket is the one the plugin is built to listen on; hooks for any other would post to nobody.
const target: HookTarget = {
	socketHomePath: SOCKET_HOME_PATH,
	path: HOOK_PATH,
	formerPaths: FORMER_HOOK_PATHS,
	pidHeader: PID_HEADER,
};
const dryRun = values["dry-run"];

// Settings are often a symlink into a dotfiles repository: edit the file it points to, not the link. A link
// whose target is missing (an unmounted volume, say) must not be replaced by a new, nearly empty file.
if (!existsSync(values.settings) && lstatSync(values.settings, { throwIfNoEntry: false })?.isSymbolicLink()) {
	fail(`${values.settings} is a symbolic link to a file that does not exist, so it was left untouched.`);
}

const exists = existsSync(values.settings);
const file = exists ? realpathSync(values.settings) : values.settings;
const before = exists ? readFileSync(file, "utf8") : "";

let settings: Settings;
try {
	const parsed: unknown = before.trim() === "" ? {} : JSON.parse(before);
	if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
		throw new Error("the top level is not an object");
	}
	settings = parsed as Settings;
} catch (error) {
	fail(`Cannot read ${file} as JSON, so it was left untouched: ${(error as Error).message}`);
}

let updated: Settings;
try {
	updated = command === "install" ? mergeHooks(settings, target) : unmergeHooks(settings, target);
} catch (error) {
	fail(`${(error as Error).message} ${file} was left untouched.`);
}

if (updated === settings) {
	console.log(
		command === "install"
			? `Hooks are already installed in ${file}; nothing to do.`
			: `No hooks of this plugin in ${file}; nothing to do.`,
	);
	process.exit(0);
}

const after = serialise(updated, before);
console.log(diff(before, after, file));

if (command === "install") {
	warnAboutRestrictions(updated);
}

if (dryRun) {
	console.log(`\nDry run: ${file} was not changed.`);
	process.exit(0);
}

let backup: string | undefined;
if (exists) {
	backup = writeBackup(file);
}

// Write next to the file and rename over it, so that a failure cannot leave half a settings file behind.
mkdirSync(dirname(file), { recursive: true });
const temporary = `${file}.tmp-${process.pid}`;
writeFileSync(temporary, after, { mode: exists ? statSync(file).mode : 0o600 });

// Claude Code writes this file too. If it did so since the file was read, the change above is based on stale
// content and would undo that write.
if ((existsSync(file) ? readFileSync(file, "utf8") : "") !== before) {
	rmSync(temporary, { force: true });
	fail(`${file} was changed by something else in the meantime, so it was left untouched. Run the command again.`);
}

renameSync(temporary, file);

console.log(`\n${command === "install" ? "Installed hooks into" : "Removed hooks from"} ${file}`);
if (backup) {
	console.log(`Backup of the previous content: ${backup}`);
}
if (command === "install") {
	console.log(
		`Hooks post to the plugin's socket, ~/${SOCKET_HOME_PATH}. ` +
			`Restart Claude Code sessions that are already running if they do not pick the change up.`,
	);
}

/**
 * Serialises settings the way the file was written: same indentation and same trailing newline.
 * @param value Settings to serialise.
 * @param original Previous content of the file.
 * @returns The new content.
 */
function serialise(value: Settings, original: string): string {
	const indent = /^([ \t]+)"/m.exec(original)?.[1] ?? "  ";
	const newline = original === "" || original.endsWith("\n") ? "\n" : "";
	return JSON.stringify(value, null, indent) + newline;
}

/**
 * Produces a unified diff of the change.
 * @param oldText Previous content.
 * @param newText New content.
 * @param label Name to show for the file.
 * @returns The diff.
 */
function diff(oldText: string, newText: string, label: string): string {
	const directory = mkdtempSync(join(tmpdir(), "agent-deck-hooks-"));
	try {
		const oldFile = join(directory, "before.json");
		const newFile = join(directory, "after.json");
		writeFileSync(oldFile, oldText);
		writeFileSync(newFile, newText);
		const result = spawnSync("diff", ["-u", "--label", `${label} (current)`, "--label", `${label} (new)`, oldFile, newFile], {
			encoding: "utf8",
		});
		// diff exits with 1 when the files differ.
		if (result.status === 1 && result.stdout) {
			return result.stdout.trimEnd();
		}
	} finally {
		rmSync(directory, { recursive: true, force: true });
	}

	return `--- ${label} (new content)\n${newText.trimEnd()}`;
}

/**
 * Points out settings that would keep the hooks from running.
 * @param value Settings about to be written.
 */
function warnAboutRestrictions(value: Settings): void {
	if (value.disableAllHooks === true) {
		console.warn(`\nNote: "disableAllHooks" is set, so no hook will run until it is removed.`);
	}
}

/**
 * Copies a file to a timestamped backup next to it, never overwriting an earlier backup.
 * @param path File to back up.
 * @returns Path of the backup.
 */
function writeBackup(path: string): string {
	const base = `${path}.backup-${timestamp()}`;
	for (let attempt = 1; ; attempt++) {
		const candidate = attempt === 1 ? base : `${base}-${attempt}`;
		try {
			copyFileSync(path, candidate, constants.COPYFILE_EXCL);
			return candidate;
		} catch (error) {
			if ((error as NodeJS.ErrnoException).code !== "EEXIST" || attempt >= 100) {
				throw error;
			}
		}
	}
}

/**
 * Formats the current local time for a file name.
 * @returns For example `20261226-143015`.
 */
function timestamp(): string {
	const now = new Date();
	const pad = (value: number): string => String(value).padStart(2, "0");
	return (
		`${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}-` +
		`${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`
	);
}

/**
 * Prints an error and exits.
 * @param message What went wrong.
 */
function fail(message: string): never {
	console.error(message);
	process.exit(1);
}
