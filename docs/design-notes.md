# Design notes: where the docs and the brief disagreed

The brief for this plugin asked for the current documentation to be treated as the source of truth, and for a
few details to be confirmed against it. These are the points where the
[Claude Code hooks reference](https://code.claude.com/docs/en/hooks), the
[Stream Deck SDK docs](https://docs.elgato.com/sdk), or Claude Code's observed behaviour (v2.1.358, with Stream
Deck 8.0.0) differed from the brief, and what was done instead.

## Claude Code hooks

**Hooks are commands, not HTTP hooks.** The brief asked for HTTP-type hooks that fail silently when Stream Deck
is closed. Two things prevent that:

- `SessionStart` only supports `command` and `mcp_tool` hooks.
- The docs call a failed connection a "non-blocking error" and do not say whether it is shown. In practice it
  is: with nothing listening, every event printed `<event> hook failed: the request failed (ECONNREFUSED)` in the
  interactive transcript, and headless runs printed it on stderr.

Every event therefore runs a `curl` command that posts the payload, prints nothing and always exits with 0. It
costs about 20 ms per event instead of about 1 ms, and leaves no trace when nothing is listening. The command
passes `-q --noproxy '*'`, so that neither `~/.curlrc` nor a proxy variable can redirect payloads.

**The default hook timeout is 600 seconds**, so "short timeout" has to be set explicitly: `curl` limits itself
to one second (half a second to connect), and the hook entry has a two-second timeout as a backstop.

**Payloads carry no pid or tty.** Reaping "sessions whose process is gone" needs one, so the hook command sends
`$PPID`, the Claude Code process that runs it, in a header. The plugin checks that the pid is a running Claude
Code process before trusting it, and compares its start time later to detect pid reuse.

**`Stop` does not fire when the user interrupts a turn.** Idle is also set on `Interrupt` (Claude Code 2.1.335
and later) and on `StopFailure` (the turn ended on an API error).

**Waiting is set on `PermissionRequest`, not on `Notification`.** The `permission_prompt` notification fires
only once a prompt has waited about six seconds; `PermissionRequest` fires when the prompt appears. The
notification is kept as a fallback. The notification types that count as waiting are `permission_prompt`,
`elicitation_dialog` and `elicitation_url_dialog`. `idle_prompt` is treated as idle. `agent_needs_input` is
ignored: it is raised while agent view is open, about a background session, and the docs do not say whose
session id it carries; the background session reports its own prompt anyway. The remaining types (`auth_success`, `agent_completed`, `quota_*`, ...) need no input.

**Questions are not documented to raise `PermissionRequest`.** `AskUserQuestion` and `ExitPlanMode` always
block on the user, so waiting is set on their `PreToolUse`, with a matcher that limits the hook to those two
tools.

**"A tool call completing moves the session back to running" needs care.** Subagents share the session id, and
`PermissionRequest` has no tool-use id. Clearing "waiting" on any completed tool call would drop a prompt
whenever a subagent, or another call of the same batch, finished first. Each prompt is therefore tracked by
conversation (`agent_id`), tool and input, and cleared by the matching `PostToolUse`/`PostToolUseFailure`, by
`PostToolBatch` for its conversation, or by `SubagentStop`.

**`SessionStart` also fires mid-turn**, with `source: "compact"`, after a compaction. That one does not reset
the session to idle.

**There is no event for an approved prompt.** A session shows as waiting from the prompt until the tool call
completes. The brief already described this; it is noted here because it is visible with long-running commands.

## Stream Deck

**Node.js 24.** The docs require Node.js 24 or later for development, and the manifest's `Nodejs.Version`
accepts only `"24"` or `"26"`. SDK v3 requires Stream Deck 7.1 or later (`Software.MinimumVersion`). The docs'
version tables stop at Stream Deck 7.6; the plugin was loaded in 8.0.0, which ran it on Node.js 24.22.1.

**`SDKVersion` is 3.** The manifest reference recommends 3 in its text but uses 2 in its examples; the CLI
template uses 3, and so does this plugin.

**`streamdeck create` is an interactive wizard only**, and it also enables developer mode and links the new
plugin. The project was scaffolded with it and then moved to the repository root.

**Vite, not Rollup.** The template builds with Rollup and four of its plugins. Vitest already brings Vite in,
so the build uses Vite too (`vite.config.ts`): one bundler and one configuration instead of two. Vite compiles
TypeScript without checking it, so `npm run build` runs the type check first; `npm run watch` skips it. Elgato's
documentation and later versions of the template describe the Rollup build, not this one.

**No debugger by default.** The template sets `Nodejs.Debug` to `"enabled"`, which opens a Node.js inspector
port for the plugin. It was removed from the manifest; add it back while debugging.

**Images.** The plugin icon must be PNG (256 and 512 px). Action and category icons may be SVG. The key's
manifest image is supplied as PNG at 72 and 144 px; the live image is a 144 px SVG sent with `setImage`, which
Stream Deck scales for the device.

**The manifest is macOS only**, since finding processes and focusing terminals rely on `ps`, `osascript` and
`open`.

## Local server

**A Unix domain socket, not port 47800.** The brief asked for a server bound to `127.0.0.1:47800`. A loopback
port is open to every user and program on the machine, and to web pages; and while the plugin is not running,
anyone can listen on it in the plugin's place and receive what the hooks post, which includes prompts and tool
output. An automated security review of the first version flagged both. The server therefore listens on
`~/Library/Application Support/uk.avantmedia.claude-agents/hook.sock`, in a directory created with mode 0700,
and the hooks reach it with `curl --unix-socket`. There is no port to configure or to collide with.
