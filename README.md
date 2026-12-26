# Claude Agents for Stream Deck

A Stream Deck plugin with one key, **Agents**, that shows live how many Claude Code sessions on this Mac are
running and how many are waiting on you.

- **RUN** (green): sessions with a turn in progress.
- **WAIT** (amber): sessions blocked on you: a permission prompt, a question, a plan to approve, or an MCP
  server asking for input. The whole key turns amber while any session is waiting.
- The key is dim when there are no sessions at all.
- **Press** the key to bring the terminal of the session that has waited the longest to the front.

Interactive sessions, headless runs (`claude -p`) and background sessions (`claude --bg`) are all counted the
same way.

## How it works

```
Claude Code ──hook──▶ curl ──POST──▶ Unix socket (inside the plugin) ──▶ session store ──▶ key image
```

1. Claude Code [hooks](https://code.claude.com/docs/en/hooks) run a one-line `curl` command that posts each
   event's JSON payload to a small HTTP server inside the plugin process. The server listens on a Unix domain
   socket, `~/Library/Application Support/uk.avantmedia.claude-agents/hook.sock`, in a directory only you can
   enter; it has no network port.
2. The plugin keeps the sessions in memory, keyed by session id: state, working directory, time of the last
   event, and the pid and tty of the Claude Code process.
3. On every change the key is redrawn as an SVG.

Nothing is stored on disk: after a plugin restart the store starts empty and fills up again from incoming events.

### Session states

| State | Set by |
| --- | --- |
| idle | `SessionStart`, `Stop`, `StopFailure`, `Interrupt`, and the `idle_prompt` notification |
| running | `UserPromptSubmit`, or a tool call of the main conversation |
| waiting | `PermissionRequest`; `PreToolUse` of `AskUserQuestion` or `ExitPlanMode`; `Elicitation`; and the `permission_prompt`, `elicitation_dialog` and `elicitation_url_dialog` notifications |
| removed | `SessionEnd`, or the session's process is gone |

A session stops waiting when the tool call it was prompted for completes (`PostToolUse`, `PostToolUseFailure`),
when the batch of tool calls it belongs to resolves (`PostToolBatch`), when the elicitation is answered, when
you interrupt, or when the turn ends. Prompts are tracked per tool call and per subagent, so a subagent finishing some other tool call
does not clear a prompt that is still open.

### Sessions that end without saying so

A killed process sends no `SessionEnd`. Every hook reports the pid of the Claude Code process that ran it; every
five seconds the plugin checks those processes and removes the sessions whose process is gone (or whose pid now
belongs to a different process). A session whose process could not be identified is removed after two hours
without events instead.

## Requirements

- macOS, Stream Deck 7.1 or later
- Node.js 24 or later, for building and for the hook scripts
- Claude Code 2.1.335 or later; older versions do not know the `Interrupt` hook event and warn about it

## Build and link

```sh
npm install
npm run build        # type-checks, then bundles src/ into uk.avantmedia.claude-agents.sdPlugin/bin/plugin.js
npm run validate     # streamdeck validate
npm run link         # streamdeck link: installs the plugin into Stream Deck as a symlink to this folder
```

Then drag **Agents** from the *Claude Agents* category onto a key.

`npm run watch` rebuilds on change and restarts the plugin, without type-checking and with source maps;
`npm run restart` restarts it; `npm run unlink` removes it from Stream Deck.

## Install the hooks

The key stays at zero until Claude Code is told to report its events.

```sh
npm run hooks:diff       # shows the change hooks:install would make, and changes nothing
npm run hooks:install    # merges the hooks into ~/.claude/settings.json
```

`hooks:install` writes a timestamped backup next to the file (`settings.json.backup-YYYYMMDD-HHMMSS`), keeps
every existing hook and setting, and changes nothing when run a second time. It adds one entry to each of these
events: `SessionStart`, `UserPromptSubmit`, `PreToolUse` (only for `AskUserQuestion` and `ExitPlanMode`),
`PermissionRequest`, `PostToolUse`, `PostToolUseFailure`, `PostToolBatch`, `Notification`, `Elicitation`,
`ElicitationResult`, `SubagentStop`, `Stop`, `StopFailure`, `Interrupt` and `SessionEnd`.

Sessions that are already running may need a restart to pick the hooks up.

To remove them again:

```sh
npm run hooks:uninstall  # removes only the entries this plugin added, after a backup
```

Both scripts accept `--dry-run` and `--settings <file>` after `--`:

```sh
npm run hooks:install -- --dry-run --settings ~/some/other/settings.json
```

### What a hook costs

Each hook is this command, with the event's payload on standard input:

```sh
/usr/bin/curl -q --noproxy '*' -s -o /dev/null -m 1 --connect-timeout 0.5 \
  --unix-socket "$HOME/Library/Application Support/uk.avantmedia.claude-agents/hook.sock" \
  -H 'Content-Type: application/json' -H 'Expect:' -H "x-claude-pid: $PPID" \
  --data-binary @- http://localhost/uk.avantmedia.claude-agents/event >/dev/null 2>&1 || true
```

It takes about 20 ms, whether or not the plugin is listening. When Stream Deck is not running the connection
fails at once, and the command still exits with 0 and prints nothing, so Claude Code shows no error. It can
never hold Claude Code up for more than a second.

Payloads hold prompts and tool output, so the command can only deliver them to the plugin: the socket's
directory admits you alone, which keeps other users of the Mac from reading events, posting fake ones, or
listening in the plugin's place while it is not running; and `~/.curlrc` and proxy settings are ignored.

## Pressing the key

The plugin looks for the session that has been waiting the longest:

1. by the tty of the session's Claude Code process, in **iTerm** and in **WezTerm** (using `wezterm cli`), and
   selects that window, tab and pane;
2. failing that, by the session's working directory, in the same terminals;
3. if the session cannot be found, or no session is waiting, it just brings the terminal application to the
   front.

The first press makes macOS ask whether *Stream Deck* may control *iTerm*; until that is allowed, only step 3
works. A background session has no terminal tab of its own, so it is matched by working directory, or not at all.

## Troubleshooting

- **Logs** are in `uk.avantmedia.claude-agents.sdPlugin/logs/`. Each state change is one line; payloads are never
  logged, since they hold prompts and tool input.
- **Current state**:
  `curl --unix-socket "$HOME/Library/Application Support/uk.avantmedia.claude-agents/hook.sock" http://localhost/uk.avantmedia.claude-agents/state`
- **The key stays at zero**: check that the hooks are installed (`npm run hooks:diff` reports nothing to do) and
  that the plugin is listening (first line of the log). Hooks do nothing while `disableAllHooks` is set.

## Known limitations

- Claude Code has no event for "permission granted". After you approve a prompt, the session shows as waiting
  until the tool call completes, which for a long-running command is when that command ends.
- The `permission_prompt` notification only fires after a prompt has waited about six seconds, so the plugin
  relies on `PermissionRequest` instead and uses the notification as a fallback. A prompt known from the
  notification alone is cleared by the next tool call that completes anywhere in the session.
- WezTerm focusing is implemented but has not been exercised against a running WezTerm.

## Development

```sh
npm test             # unit tests: session state machine, reaper, process lookup, settings merge, key image
npm run typecheck
npm run images       # regenerates the static images; needs rsvg-convert (brew install librsvg)
npm run pack         # packages the built plugin as dist/uk.avantmedia.claude-agents.streamDeckPlugin
```

Every pull request and every push to `main` is tested, built, validated and packaged by GitHub Actions
(`.github/workflows/build.yml`). The packaged plugin is attached to the run as an artifact.

| Path | What it is |
| --- | --- |
| `src/sessions/session-store.ts` | The state machine and the subscribable store; knows nothing about Stream Deck |
| `src/sessions/session-monitor.ts`, `reaper.ts`, `processes.ts` | Feeding events in, and removing dead sessions |
| `src/server/hook-server.ts` | The HTTP server hooks post to |
| `src/actions/agents.ts`, `src/render/key-image.ts` | The key action and its image |
| `src/focus/focus.ts` | Bringing a session's terminal to the front |
| `src/hooks/settings.ts`, `scripts/hooks.ts` | Merging the hooks into settings.json, and the script around it |
| `vite.config.ts` | The build: one bundle for Node.js with every dependency in it; the tests share it |

Another action (a dial that lists sessions by project, for example) can share the store: construct it with the
same `SessionStore` instance and call `store.subscribe(listener)`, as `AgentsAction` does.

See [docs/design-notes.md](docs/design-notes.md) for where the documentation and Claude Code's actual behaviour
differed from the original brief.
