/**
 * Adds this plugin's hooks to, and removes them from, a Claude Code settings object.
 *
 * Pure functions over parsed JSON: reading and writing `~/.claude/settings.json` is the job of `scripts/hooks.ts`,
 * which loads this file directly with Node.js (type stripping). It must therefore stay free of imports and of
 * TypeScript syntax that needs transpiling.
 */

/** A hook handler as it appears in settings.json. */
type HookHandler = { type?: unknown; url?: unknown; command?: unknown; [key: string]: unknown };

/** A matcher group as it appears in settings.json. */
type MatcherGroup = { matcher?: unknown; hooks?: unknown; [key: string]: unknown };

/** Parsed content of a Claude Code settings file. */
export type Settings = { hooks?: unknown; [key: string]: unknown };

/** Where the plugin's hook server listens, and how hooks recognise it. */
export type HookTarget = {
	/** Path of the hook server's Unix domain socket, relative to the user's home directory. */
	socketHomePath: string;

	/** Path that accepts hook events. It identifies our entries, so it must be unique to this plugin. */
	path: string;

	/** Paths earlier versions posted to; entries that use them are ours too, and get replaced or removed. */
	formerPaths?: string[];

	/** Name of the header in which the hook command reports the pid of Claude Code. */
	pidHeader: string;
};

/**
 * Seconds Claude Code waits for a hook command before cancelling it. curl limits itself to one second, so this
 * only matters if curl itself hangs.
 */
const HOOK_TIMEOUT_SECONDS = 2;

/**
 * Events to report, with the matcher to use; `undefined` matches every occurrence.
 * See `SessionStore.apply` for what each one does to a session.
 */
const EVENTS: [event: string, matcher: string | undefined][] = [
	["SessionStart", undefined],
	["UserPromptSubmit", undefined],
	["PreToolUse", "AskUserQuestion|ExitPlanMode"],
	["PermissionRequest", undefined],
	["PostToolUse", undefined],
	["PostToolUseFailure", undefined],
	["PostToolBatch", undefined],
	["Notification", undefined],
	["Elicitation", undefined],
	["ElicitationResult", undefined],
	["SubagentStop", undefined],
	["Stop", undefined],
	["StopFailure", undefined],
	["Interrupt", undefined],
	["SessionEnd", undefined],
];

/**
 * Builds the URL hooks post to. The request travels over the Unix socket, so the host name is only a label.
 * @param target The hook server.
 * @returns The URL.
 */
export function hookUrl(target: HookTarget): string {
	return `http://localhost${target.path}`;
}

/**
 * Builds the command that reports an event: it posts the hook's payload, which Claude Code supplies on standard
 * input, to the hook server.
 *
 * A command rather than an HTTP hook, for two reasons. Claude Code reports a refused connection of an HTTP hook
 * in the transcript, on every event, whenever Stream Deck is not running; and SessionStart does not support HTTP
 * hooks at all. The command instead:
 * - prints nothing (several events add a hook's output to Claude's context) and always exits with 0, so a
 *   missing server goes unnoticed;
 * - gives up after half a second if it cannot connect, and after a second in any case;
 * - talks to a Unix socket in a directory only the user can enter, and ignores `~/.curlrc` and proxy settings,
 *   so that payloads, which hold prompts and tool output, can only ever reach the plugin;
 * - passes `$PPID`, the Claude Code process that runs the hook, since the payload carries no pid.
 * @param target The hook server.
 * @returns The shell command.
 */
export function hookCommand(target: HookTarget): string {
	return (
		// -q must come first to take effect.
		`/usr/bin/curl -q --noproxy '*' -s -o /dev/null -m 1 --connect-timeout 0.5 ` +
		`--unix-socket "$HOME/${target.socketHomePath}" -H 'Content-Type: application/json' -H 'Expect:' ` +
		`-H "${target.pidHeader}: $PPID" --data-binary @- ${hookUrl(target)} >/dev/null 2>&1 || true`
	);
}

/**
 * Builds the hook entries this plugin needs, by event name.
 * @param target The hook server.
 * @returns A matcher group per event.
 */
export function desiredHooks(target: HookTarget): Record<string, MatcherGroup> {
	const command = hookCommand(target);
	const groups: Record<string, MatcherGroup> = {};
	for (const [event, matcher] of EVENTS) {
		groups[event] = {
			...(matcher === undefined ? {} : { matcher }),
			hooks: [{ type: "command", command, timeout: HOOK_TIMEOUT_SECONDS }],
		};
	}

	return groups;
}

/**
 * Determines whether a hook handler was added by this plugin: a command that mentions a local URL with our path,
 * or an HTTP hook that posts to one. Any local host name and port count, and so do the paths of earlier versions,
 * so that entries written before the plugin was renamed, or when it still posted to a TCP port, are recognised
 * and replaced too.
 * @param handler A hook handler from settings.json.
 * @param target The hook server.
 * @returns `true` when the handler is ours.
 */
export function isOwnHandler(handler: unknown, target: HookTarget): boolean {
	if (!isRecord(handler)) {
		return false;
	}

	const { type, url, command } = handler as HookHandler;
	const paths = [target.path, ...(target.formerPaths ?? [])].map(escapeRegExp).join("|");
	const ours = new RegExp(`http://(?:localhost|127\\.0\\.0\\.1)(?::\\d+)?(?:${paths})(?![\\w/.-])`);
	if (type === "http") {
		return typeof url === "string" && ours.test(url);
	}

	return type === "command" && typeof command === "string" && ours.test(command);
}

/**
 * Removes every hook this plugin added, and nothing else. A matcher group, an event or the `hooks` object itself
 * is removed only when taking our entries out leaves it empty.
 * @param settings Parsed settings; not modified.
 * @param target The hook server.
 * @returns The settings without our hooks; the same object when there was nothing to remove.
 */
export function unmergeHooks(settings: Settings, target: HookTarget): Settings {
	const hooks = settings.hooks;
	if (hooks === undefined) {
		return settings;
	}

	assertHooksShape(hooks);

	let removedAny = false;
	const remainingEvents: Record<string, unknown> = {};
	for (const [event, groups] of Object.entries(hooks)) {
		if (!Array.isArray(groups)) {
			remainingEvents[event] = groups;
			continue;
		}

		let removedFromEvent = false;
		const remainingGroups: unknown[] = [];
		for (const group of groups) {
			if (!isRecord(group) || !Array.isArray(group.hooks)) {
				remainingGroups.push(group);
				continue;
			}

			const remainingHandlers = group.hooks.filter((handler) => !isOwnHandler(handler, target));
			if (remainingHandlers.length === group.hooks.length) {
				remainingGroups.push(group);
				continue;
			}

			removedFromEvent = true;
			if (remainingHandlers.length > 0) {
				remainingGroups.push({ ...group, hooks: remainingHandlers });
			}
		}

		removedAny ||= removedFromEvent;
		if (!removedFromEvent || remainingGroups.length > 0) {
			remainingEvents[event] = removedFromEvent ? remainingGroups : groups;
		}
	}

	if (!removedAny) {
		return settings;
	}

	if (Object.keys(remainingEvents).length > 0) {
		return { ...settings, hooks: remainingEvents };
	}

	const { hooks: _removed, ...rest } = settings;
	return rest;
}

/**
 * Adds the hooks this plugin needs, keeping every other hook and setting as it is. Entries from an earlier
 * install are replaced, so installing twice changes nothing the second time.
 * @param settings Parsed settings; not modified.
 * @param target The hook server.
 * @returns The settings with our hooks; the same object when they were already in place.
 */
export function mergeHooks(settings: Settings, target: HookTarget): Settings {
	const desired = desiredHooks(target);
	if (isInstalled(settings, desired, target)) {
		return settings;
	}

	const cleaned = unmergeHooks(settings, target);
	const hooks: Record<string, unknown> = isRecord(cleaned.hooks) ? { ...cleaned.hooks } : {};
	for (const [event, group] of Object.entries(desired)) {
		const existing = hooks[event];
		if (existing !== undefined && !Array.isArray(existing)) {
			throw new Error(`Cannot add hooks: "hooks.${event}" is not an array.`);
		}

		hooks[event] = [...(existing ?? []), group];
	}

	return { ...cleaned, hooks };
}

/**
 * Determines whether exactly the desired hooks are in place: each one present as given, and no other entry of
 * ours anywhere (left over from an earlier version, for example).
 * @param settings Parsed settings.
 * @param desired The hooks this plugin needs.
 * @param target The hook server.
 * @returns `true` when installing would change nothing.
 */
function isInstalled(settings: Settings, desired: Record<string, MatcherGroup>, target: HookTarget): boolean {
	const hooks = settings.hooks;
	if (hooks === undefined) {
		return false;
	}

	assertHooksShape(hooks);

	for (const [event, groups] of Object.entries(hooks)) {
		if (!Array.isArray(groups)) {
			continue;
		}

		const own = groups.filter(
			(group) => isRecord(group) && Array.isArray(group.hooks) && group.hooks.some((handler) => isOwnHandler(handler, target)),
		);
		const wanted = desired[event];
		if (wanted === undefined ? own.length > 0 : own.length !== 1 || !deepEqual(own[0], wanted)) {
			return false;
		}
	}

	return Object.keys(desired).every((event) => Array.isArray(hooks[event]));
}

/**
 * Refuses to touch a `hooks` value that is not the documented shape, rather than guess at it.
 * @param hooks Value of the `hooks` setting.
 */
function assertHooksShape(hooks: unknown): asserts hooks is Record<string, unknown> {
	if (!isRecord(hooks)) {
		throw new Error(`Cannot edit hooks: "hooks" is not an object.`);
	}
}

/**
 * Determines whether a value is a plain JSON object.
 * @param value Value to test.
 * @returns `true` when it is.
 */
function isRecord(value: unknown): value is Record<string, unknown> {
	return value !== null && typeof value === "object" && !Array.isArray(value);
}

/**
 * Compares two JSON values, ignoring the order of object keys.
 * @param a First value.
 * @param b Second value.
 * @returns `true` when they are equal.
 */
function deepEqual(a: unknown, b: unknown): boolean {
	if (a === b) {
		return true;
	}

	if (Array.isArray(a) && Array.isArray(b)) {
		return a.length === b.length && a.every((item, index) => deepEqual(item, b[index]));
	}

	if (isRecord(a) && isRecord(b)) {
		const keys = Object.keys(a);
		return keys.length === Object.keys(b).length && keys.every((key) => key in b && deepEqual(a[key], b[key]));
	}

	return false;
}

/**
 * Escapes a string for use in a regular expression.
 * @param value String to escape.
 * @returns The escaped string.
 */
function escapeRegExp(value: string): string {
	return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}
