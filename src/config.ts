/**
 * Constants shared by the plugin and the hook installer script.
 *
 * This file is also loaded directly by Node.js (type stripping) from `scripts/hooks.ts`, so it must
 * stay free of imports and of TypeScript syntax that needs transpiling (enums, decorators, ...).
 */

/** Unique identifier of the plugin; must match `UUID` in the manifest. */
export const PLUGIN_UUID = "uk.avantmedia.agent-deck";

/** Unique identifier of the "Agents" key action; must match the action `UUID` in the manifest. */
export const AGENTS_ACTION_UUID = `${PLUGIN_UUID}.agents`;

/**
 * Where the hook server's Unix domain socket lives, relative to the user's home directory.
 *
 * A socket in a directory only the user can enter, rather than a TCP port on the loopback interface: a port can
 * be reached, and while the plugin is not running even taken over, by any other user or program on the machine,
 * and hook payloads hold prompts and tool output.
 */
export const SOCKET_HOME_PATH = `Library/Application Support/${PLUGIN_UUID}/hook.sock`;

/** Path Claude Code posts hook events to. The plugin UUID makes our hook entries recognisable in settings.json. */
export const HOOK_PATH = `/${PLUGIN_UUID}/event`;

/**
 * Paths hook events were posted to under earlier names of the plugin. Hook entries that use them are still
 * recognised as ours, so that installing replaces them and uninstalling removes them.
 */
export const FORMER_HOOK_PATHS = ["/uk.avantmedia.claude-agents/event"];

/** Path that returns the current session snapshot as JSON, for debugging. */
export const STATE_PATH = `/${PLUGIN_UUID}/state`;

/** Header in which the hook command passes the pid of the Claude Code process that ran it. */
export const PID_HEADER = "x-claude-pid";

/** How often sessions are checked for a dead process, in milliseconds. */
export const REAP_INTERVAL_MS = 5_000;

/**
 * Time-based fallback: a session whose process could not be identified is dropped after this long
 * without any hook event, in milliseconds.
 */
export const UNTRACKED_SESSION_TTL_MS = 2 * 60 * 60 * 1000;

/** Delay before looking for OpenCode's background service again after it could not be reached, in milliseconds. */
export const OPENCODE_RETRY_MS = 5_000;

/**
 * How long OpenCode's event stream may stay silent before the connection is taken for dead, in milliseconds. The
 * service sends a heartbeat every 15 seconds or so; this allows for two of them to go missing.
 */
export const OPENCODE_SILENCE_TIMEOUT_MS = 45_000;

/** Time limit of each question the plugin asks OpenCode's service, in milliseconds. */
export const OPENCODE_REQUEST_TIMEOUT_MS = 5_000;
