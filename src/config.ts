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

/** Unique identifier of the "Claude Usage" key action; must match the action `UUID` in the manifest. */
export const CLAUDE_USAGE_ACTION_UUID = `${PLUGIN_UUID}.claude-usage`;

/** Unique identifier of the "ChatGPT Usage" key action; must match the action `UUID` in the manifest. */
export const CHATGPT_USAGE_ACTION_UUID = `${PLUGIN_UUID}.chatgpt-usage`;

/** Unique identifier of the "Active Specs" key action; must match the action `UUID` in the manifest. */
export const SPECFORGE_SPECS_ACTION_UUID = `${PLUGIN_UUID}.specforge-specs`;

/** Unique identifier of the "Updated PRs" key action; must match the action `UUID` in the manifest. */
export const SPECFORGE_UPDATED_PRS_ACTION_UUID = `${PLUGIN_UUID}.specforge-updated-prs`;

/** Unique identifier of the "Open PRs" key action; must match the action `UUID` in the manifest. */
export const SPECFORGE_OPEN_PRS_ACTION_UUID = `${PLUGIN_UUID}.specforge-open-prs`;

/** Unique identifier of the "iTerm Tab" key action; must match the action `UUID` in the manifest. */
export const ITERM_TAB_ACTION_UUID = `${PLUGIN_UUID}.iterm-tab`;

/** Unique identifier of the "Tile Window" dial action; must match the action `UUID` in the manifest. */
export const TILE_ACTION_UUID = `${PLUGIN_UUID}.tile-window`;

/** UUID of the Switch App action. Must match the manifest. */
export const SWITCH_ACTION_UUID = `${PLUGIN_UUID}.switch-app`;

/** Unique identifier of the "Monitor Input" key action; must match the action `UUID` in the manifest. */
export const MONITOR_INPUT_ACTION_UUID = `${PLUGIN_UUID}.monitor-input`;

/** How each usage key names its provider: its heading, and the program to sign in with. */
export const USAGE_PROVIDERS = {
	claude: { title: "CLAUDE", signInWith: "Claude Code" },
	chatGpt: { title: "CHATGPT", signInWith: "Codex CLI" },
};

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

/**
 * How often Claude Code's session records are read for who has a background session open, in milliseconds.
 * Changes to them are noticed as they happen; this is for the ones that are not.
 */
export const VIEWER_POLL_MS = 5_000;

/** Delay before looking for OpenCode's background service again after it could not be reached, in milliseconds. */
export const OPENCODE_RETRY_MS = 5_000;

/**
 * How long OpenCode's event stream may stay silent before the connection is taken for dead, in milliseconds. The
 * service sends a heartbeat every 15 seconds or so; this allows for two of them to go missing.
 */
export const OPENCODE_SILENCE_TIMEOUT_MS = 45_000;

/** Time limit of each question the plugin asks OpenCode's service, in milliseconds. */
export const OPENCODE_REQUEST_TIMEOUT_MS = 5_000;

/** How often a provider's usage is read while one of its keys is visible, in milliseconds. */
export const USAGE_REFRESH_MS = 60_000;

/** The least time between two readings of a provider's usage, in milliseconds, however often a key is pressed. */
export const USAGE_MIN_REFRESH_MS = 30_000;

/**
 * How long a provider is left alone after answering `429` without a `Retry-After` header, in milliseconds.
 */
export const USAGE_BACKOFF_MS = 5 * 60_000;

/** The longest a provider is left alone, in milliseconds, whatever its `Retry-After` header asks for. */
export const USAGE_MAX_BACKOFF_MS = 60 * 60_000;

/** Time limit of a usage request, in milliseconds. */
export const USAGE_REQUEST_TIMEOUT_MS = 15_000;

/**
 * How often a usage key is redrawn between readings, in milliseconds: the marker of the present moment and the
 * countdown of a used-up window move with the clock.
 */
export const USAGE_REDRAW_MS = 30_000;

/** Bundle id of the SpecForge desktop app, which also names its configuration directory. */
export const SPECFORGE_BUNDLE_ID = "com.avantmedia.specforge";

/** Delay before looking for SpecForge's server again after it could not be reached, in milliseconds. */
export const SPECFORGE_RETRY_MS = 5_000;

/**
 * How long SpecForge's event stream may stay silent before the connection is taken for dead, in milliseconds. The
 * server sends a heartbeat every 15 seconds; this allows for one of them to go missing and the next to be late.
 */
export const SPECFORGE_SILENCE_TIMEOUT_MS = 45_000;

/** Time limit of each question the plugin asks SpecForge's server, in milliseconds. */
export const SPECFORGE_REQUEST_TIMEOUT_MS = 5_000;

/**
 * The least time between two readings of SpecForge's numbers, in milliseconds, however many events arrive: a
 * burst of file changes is one event after another.
 */
export const SPECFORGE_MIN_READ_GAP_MS = 1_000;

/**
 * How long SpecForge's numbers are left to settle after an event before they are read, in milliseconds. A pull
 * request that changes while it is open in SpecForge is told of twice: that it changed, and a moment later that
 * it was seen as it is. A reading between the two would count it as updated until the next one.
 */
export const SPECFORGE_SETTLE_MS = 250;

/**
 * How often SpecForge's numbers are read when no event asks for it, in milliseconds. The server drops events for
 * a reader that falls behind, and says so to nobody.
 */
export const SPECFORGE_REREAD_MS = 60_000;

/** Bundle id of iTerm. */
export const ITERM_BUNDLE_ID = "com.googlecode.iterm2";

/**
 * How often iTerm is asked what its tabs say about themselves while an iTerm Tab key is visible, in milliseconds.
 * iTerm tells nobody when a status changes, so a key is this far behind its tab at most.
 */
export const ITERM_POLL_MS = 1_000;

/**
 * Delay before iTerm is asked again after it could not be, in milliseconds. Doubled at each attempt that fails,
 * up to {@link ITERM_MAX_RETRY_MS}: asking means starting a program.
 */
export const ITERM_RETRY_MS = 5_000;

/** The longest iTerm is left alone after it could not be asked, in milliseconds. */
export const ITERM_MAX_RETRY_MS = 60_000;

/**
 * How long the script that asks iTerm may stay silent before it is taken for stuck and started again, in
 * milliseconds. It reports at every reading, and gives iTerm ten seconds to answer, twice.
 */
export const ITERM_SILENCE_TIMEOUT_MS = 30_000;

/**
 * How long moving a window may take before the script that does it is taken for stuck, in milliseconds. It gives an
 * application one second to answer each question.
 */
export const TILE_TIMEOUT_MS = 5_000;

/** How long the touch strip shows where a window went, in milliseconds. */
export const TILE_SHOW_MS = 2_000;

/**
 * How long the Switch App dial rests before the application it stopped at comes to the front, in milliseconds:
 * long enough to read a name between two clicks.
 */
export const SWITCH_SETTLE_MS = 600;

/** How long the touch strip shows which application came to the front, in milliseconds. */
export const SWITCH_SHOW_MS = 2_000;

/** How long the script that knows the applications may take to answer before it is taken for stuck, in milliseconds. */
export const SWITCH_TIMEOUT_MS = 5_000;

/** Unique identifier of the "Switch Input" dial action; must match the action `UUID` in the manifest. */
export const SWITCH_INPUT_ACTION_UUID = `${PLUGIN_UUID}.switch-input`;

/** How long an input that a Switch Input dial was turned to waits for a press before it is dropped, in milliseconds. */
export const SWITCH_INPUT_CHOICE_MS = 5_000;

/** How long the touch strip shows that a monitor could not be switched, in milliseconds. */
export const SWITCH_INPUT_FAILED_MS = 2_000;

/** Where m1ddc may be: Homebrew's folder, and the one for programs installed by hand. */
export const M1DDC_PATHS = ["/opt/homebrew/bin/m1ddc", "/usr/local/bin/m1ddc"];

/** How long m1ddc may take before it is taken for stuck, in milliseconds. A reading takes about 300 ms. */
export const M1DDC_TIMEOUT_MS = 5_000;

/**
 * How long after a reading a monitor is asked again which input it shows, in milliseconds, while a Monitor Input
 * key is visible. A monitor tells nobody when its input is changed by other means.
 */
export const MONITOR_POLL_MS = 5_000;

/**
 * How long a monitor is left alone after it was told to switch, in milliseconds: until it has, it may still name
 * the input it was on.
 */
export const MONITOR_SETTLE_MS = 3_000;
