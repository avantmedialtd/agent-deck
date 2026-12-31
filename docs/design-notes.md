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

**`Stop` does not mean the session is done.** The brief set idle on `Stop`. A turn also ends when Claude starts
a command, a subagent or a monitor in the background and has nothing more to do until it finishes; Claude Code
then starts the next turn by itself, and its own agent view keeps calling the session working. `Stop` and
`SubagentStop` list those tasks in `background_tasks`, one entry per task in flight, so that a hook can tell
"done" from "paused"; a session with a non-empty list stays running. Observed with a background shell command:
`Stop` listed it with `"status": "running"`, its completion fired `UserPromptSubmit` with a
`<task-notification>` prompt, and the `Stop` of that turn carried an empty list. `StopFailure` and `Interrupt`
carry no list, so what was known is dropped there rather than kept past the turn that may have changed it: a
task still in flight brings the session back to running when it finishes, whereas a stale count would never
clear.

**A scheduled wakeup counts as running too.** The same two events list the wakeups a session has scheduled for
itself in `session_crons`: `ScheduleWakeup`, `CronCreate` and `/loop`. Nothing is at work until one fires, but
the session is not waiting for anyone either, and the key's "idle" would say it is done; so a session with a
non-empty list stays running, under the same rules as background tasks. Observed with a one-off wakeup: `Stop`
listed it with `"recurring": false` and the time it is due. A recurring wakeup never leaves the list, which
keeps its session running until the schedule is cancelled.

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

## Unseen replies

The request was for the idle sessions that have had messages since they were last looked at. Claude Code 2.1.358
has no such list to hand over, so the plugin keeps its own.

**Nothing says which sessions hold something new.** `claude agents --json`, the documented way to read session
state from a script, gave `pid`, `id`, `cwd`, `kind`, `startedAt`, `sessionId`, `name`, `status` and `state` per
session. `~/.claude/jobs/<id>/state.json` adds when the session last finished (`lastTerminalAt`) but not when it
was last opened. The documentation of agent view was not found to describe a mark for unread either: its icons
stand for working, needs input, idle, completed, failed and stopped.

**Nothing is sent when a session is opened or left.** A background session with a hook on `SessionStart`,
`UserPromptSubmit`, `MessageDisplay`, `Notification`, `Stop`, `SessionEnd`, `CwdChanged` and `ConfigChange` was
attached to with `claude attach` and left again: none of them fired. The `agent_completed` and `agent_needs_input`
notifications are documented to fire only while agent view is open, and say that a session finished, not that it
was looked at.

**The record of a running session says whether it is being watched.** Claude Code keeps
`~/.claude/sessions/<pid>.json` per running session, with the hooks' `sessionId`, and `kind`: `bg` for a
background session, `interactive` for one in a terminal or in the desktop app. A background session's record
holds `"unwatched": true`. Within a second of `claude attach` the field was gone, and it was back a moment after
the attaching terminal went away; nothing else in the record changed. Neither the file nor the field is
documented, hence every other answer is taken for "nothing known", which marks no session.

**Unseen is decided as the turn ends, and withdrawn when the session is opened.** The records hold no history:
`unwatched` says who is there now, not whether anybody has been since the reply. So the plugin asks once, at the
`Stop` or `StopFailure` that leaves the session idle, and from then on follows the record: the directory is
watched, and read every five seconds besides, and a record that goes from unwatched to watched clears the mark.
In the trial the mark was cleared 140 ms after attaching. A record that is caught half-written keeps what it last
said, and of two records that name the same session, the one of the process that started last counts: a process
that dies leaves its record behind.

**A restart out of sight keeps the mark.** `SessionStart` otherwise means somebody resumed or cleared the
session, which they do in front of it. A background session is also restarted by Claude Code itself, after an
update for example, and is then as unwatched as before.

**Terminal tabs and the desktop app are left out.** A session in a tab of its own is always attached, whether or
not the tab is the selected one. iTerm draws a mark on a tab with new output, but its scripting dictionary has no
property for it; telling by the selected tab would mean asking iTerm every few seconds. The desktop app keeps
`lastFocusedAt` and `lastActivityAt` per session, which were looked at and not tried.

**Not exercised: agent view.** Opening a session from agent view was not tried, only `claude attach`; nor was
peeking at one there, which shows its latest output without attaching and may well leave `unwatched` in place.

## OpenCode

Observed with OpenCode 2.6.6; its [documentation](https://opencode.ai/docs/) describes the HTTP API as
experimental, and does not describe the registration file or the authentication at all.

**The service is watched; nothing is installed.** Claude Code has to be given hooks. OpenCode 2 already publishes
what is needed: every session runs in one background service (`opencode serve --service`), which serves
`GET /api/event`, a server-sent event stream "across all server locations". A plugin inside OpenCode was the
alternative. A plugin for the terminal UI only sees the session open in that terminal and never runs for
`opencode run`; a server plugin would have to be registered in the user's configuration, and would report the same
events the stream already carries.

**Where the service is, and how it authenticates, is read from its registration file.**
`~/.local/state/opencode/service.json` (mode 0600) holds `url`, `pid` and `password`. The service answers `401`
with `WWW-Authenticate: Basic`; the user name is `opencode`. The plugin sends the password only to `127.0.0.1`,
`localhost` or `::1`: the file is trusted for the password, not for where to send it.

**The registration outlives the service.** A service that is killed leaves the file behind, naming a port that
any program of any user can then listen on, to be handed a password that stays valid for the service's next run.
This is the risk the hook server avoids by not using a port at all. Before connecting, the plugin therefore checks
that the registered `pid` is alive and its own to signal, and asks `lsof -a -p <pid> -iTCP:<port> -sTCP:LISTEN`
which addresses that process listens on.

- The address has to be the one the request goes to, or the wildcard of the same family. A port alone is not
  enough: `localhost` stands for `127.0.0.1` and `::1`, and the service may hold one while another program holds
  the other. The address the service was found on is passed to the request as its name lookup, so the name is
  never resolved a second time.
- What cannot be checked is refused: a registration without a pid, and an `lsof` that fails or takes more than
  ten seconds. The next attempt follows five seconds later.
- A gap remains between the check and the connection, a few milliseconds in which the service would have to die
  and another program take its port. The check narrows the window from "until OpenCode is next started" to that.

**The stream is asked for twelve event types.** Without a `types` filter it carries everything, including text as
it is generated and the input and output of tools. `server.connected` is always sent first and is not a valid
filter value: asking for it is answered with `400`.

**The stream has no memory.** Its description reads: "Volatile by contract: a slow consumer overflows and
fails the stream, and events during disconnection are missed." So on every connection the plugin asks
`GET /api/session/active` for the sessions with a turn in progress, and `GET /api/session/{id}/permission` and
`.../form` for what each of them waits on; and on every disconnection it removes the OpenCode sessions from the
store. A heartbeat comment arrives every 15 seconds or so; 45 seconds of silence are taken for a dead connection.
Since the sessions are entered anew, how long one has been waiting is counted from the reconnection.

**Pending prompts can only be listed per session.** `GET /api/permission/request` and `GET /api/form` answer for
one location, the service's own directory by default, so they cannot be used to find every open prompt.

**A turn that ends takes its prompts with it.** After `POST /api/session/{id}/interrupt`, a permission request
that was still open stays listed by `GET /api/session/{id}/permission`, and no `permission.replied` follows. The
tracker therefore drops a session's prompts when its turn ends, as it does for Claude Code on `Interrupt`. What
remains: if the plugin connects while such a session is running a later turn, the leftover request is taken for
an open prompt until that turn ends.

**Events do not say where a session is.** Only `session.created` and `session.moved` carry a directory;
`session.execution.started` and `permission.asked` carry a session id alone. A session that was created before the
plugin connected is looked up once with `GET /api/session/{id}`, which also tells whether it is a subagent
(`parentID`). Events are handled in order, one at a time, so that the end of a turn cannot overtake the lookup its
start is waiting for.

**Subagents are sessions.** A subagent runs as a child session and can outlive the turn that started it: when it
finishes it "sends its last reply to the parent ... and wakes the parent". A session and the sessions below it are
shown as one, which is running while any of them is.

**`opencode run --archived` archives the session before it runs.** `session.archived` therefore says nothing
about whether a session is at work, and is not listened for.

**A failed turn is over.** `session.execution.failed` follows a series of `session.retry.scheduled` events,
during which the session is still listed as active. It ends the turn like `StopFailure` does for Claude Code.

**Not exercised: a permission prompt raised by a model's own tool call.** The prompts in the tests against the
running service were raised through its API (`POST /api/session/{id}/permission`, with a session rule that asks),
during a turn that was kept busy by a local model failing and retrying. That a session waiting on its own tool
call stays in `GET /api/session/active` is assumed, not observed.

## Usage keys

The brief was to show Claude and ChatGPT usage "like we do in SpecForge". SpecForge's two pollers were ported:
the same credentials, endpoints, headers, parsing and outcomes. Observed on 26 December 2026; neither endpoint is
documented. These are the points where the port differs, and what the endpoints were seen to do.

**The key is the switch.** SpecForge has a setting per provider, off by default, and polls only while it is on.
A key that is not on the deck shows nothing, so here the usage is read while a usage key is visible and not
otherwise: no setting, and still no request nobody asked for. Stream Deck reports a key as gone when its page is
left, so paging back and forth starts and stops the reading; a reading less than a minute old is not repeated.

**One shape for both providers.** SpecForge keeps a state type per provider, since Claude's windows have fixed
lengths and ChatGPT's state their own. Here a window always carries its label and its length, set when the answer
is parsed, and one renderer and one monitor serve both keys.

**Redirects are not followed.** SpecForge's client follows them without passing the `Authorization` header on.
Node's `https.request` does not follow them at all, which is kept: a redirect counts as a failure that will pass,
and the token only ever goes to the address in the code.

**`Retry-After` is capped at an hour.** A timer in Node.js cannot wait longer than about 24 days, and fires at
once when asked to; an absurd header would turn into a request loop. An hour is also the longest a key should go
without trying again.

**A body that is cut off keeps the last reading.** SpecForge takes a body it could not read for an answer without
usage, which wipes the gauge. Here it counts as no answer.

**A Keychain that does not answer is not a missing sign-in.** SpecForge waits for `security` without a limit, and
takes any failure for "no token". Here it gets half a minute, long enough to answer a prompt from macOS should one
appear, and running out of it counts as a failure that will pass: the key keeps its last reading instead of asking
to sign in. The item is looked up for `~/.claude` only, compared as a path; SpecForge accepts any directory of that
name, which would show the default account's usage for another one.

**The account id sits one level down.** SpecForge falls back from `tokens.account_id` to a `chatgpt_account_id`
claim at the top of the identity token. In a token of the Codex CLI's making, that claim is inside the
`https://api.openai.com/auth` claim; both places are read. The sign-in that was tried had `tokens.account_id`, so
the fallback itself was not needed.

**What the provider sends is not trusted to be drawable.** A model's name is cut between characters, and loses
control characters and unpaired surrogates: either makes the key's image impossible to encode, and an error there
would end the plugin, the Agents key with it. A window whose stated length would call for more than 31 ticks gets
none. A reset time is only taken in RFC 3339's form, since `Date.parse` accepts a good deal more.

**`five_hour` can be `null`.** The account the key was tried with has no 5-hour window at all: the answer held
`"five_hour": null`, a `seven_day` window, and `limits` with a `weekly_all` and a `weekly_scoped` entry. The key
then shows the model's row and the weekly row, which is why rows are laid out by their number rather than fixed
at two.

**The answer holds far more than is read.** About forty top-level fields, most of them with code names. Only
`five_hour`, `seven_day` and `limits` are looked at; `seven_day_opus` and `seven_day_sonnet` are not, as in
SpecForge, since `limits` names the models that have a limit of their own.

**ChatGPT's endpoint answered a client that names itself.** The request carries `User-Agent: agent-deck/<version>`
and was not challenged. SpecForge sends a `Content-Type` header with these GET requests; `Accept` is sent instead.

**Under Stream Deck, both keys got a reading at the first attempt** (Stream Deck's own Node.js 24.22.1). The
readers had been run against both endpoints from a terminal before. Whether macOS asked before it let `security`
read the Keychain item was not recorded; a prompt that goes unanswered shows as a dimmed key or **NO DATA**, not as
**SIGN IN**.

## SpecForge

The brief was to add SpecForge support. [SpecForge](https://github.com/avantmedialtd/specforge) follows OpenSpec
changes and pull requests across repositories; it was read at its `master` of 27 December 2026, a few commits past
0.30.1, and a development build of it was running. This is what was made of the brief, and what was found.

**Keys of their own, one number each.** SpecForge's usage gauges are on the usage keys already, and it knows
nothing about agent sessions, so there was nothing to add to the Agents key. The first key, called SpecForge,
showed the two numbers SpecForge itself wants noticed side by side: the changes in flight, which the badge on its
menu-bar icon counts, and the pull requests its Dashboard lists as *Waiting on you*. Keys for the active specs, the
updated pull requests and the open ones were asked for next. On 29 December 2026 the first key was removed as not
useful: Active Specs shows the changes in flight, and the count of waiting pull requests went with the key, since
no other shows it. The log lines quoted below are from before that, and still name that count.

**There is no file to read the numbers from.** SpecForge's configuration directory holds its settings, the list
of workspaces and the review progress. The counts are worked out in the running app, from a cache its file
watcher keeps, and the pull requests are fetched with credentials SpecForge keeps to itself. Counting changes here would mean
doing again what SpecForge does to tell one change in three worktrees from three changes, and would still not
give the pull requests. So the plugin asks SpecForge.

**What it asks is the web UI's back end, not an interface for others.** The desktop app can serve its web UI at
`127.0.0.1:4317`, a setting that is off by default and counts when the app starts; `specforge-serve` is the same
server on its own. It has two routes: `POST /api/invoke` with `{"command": ...}`, which mirrors the calls the
app's own window makes, and `GET /api/events`, a stream of server-sent events. Seen against the running build:
`get_active_count` answered `4`; a command it does not know was answered `422` with `{"error":"unknown command:
..."}`; a `Host` that is not a loopback name was answered `403`; the stream opened with its headers, sent no event
to greet, and a `:` comment every 15 seconds. Nothing promises that any of this stays.

**No password, so no check of who is listening.** OpenCode's service is sent a password, which is why the plugin
first makes sure with `lsof` that the registered process is the one listening. SpecForge's server asks for
nothing: it trusts whatever reaches it on the loopback interface under a loopback host name, as long as no
`Origin` says a web page sent it. The plugin sends no `Origin`, no credentials and nothing about the user, so a
program that took the port could do no more than make the key show wrong numbers. 4317 is also the port an
OpenTelemetry collector listens on by default. A collector speaks gRPC, and its answer fails as one that is not
HTTP/1.1; a web server answers, but not with a stream of events. Both are taken for another program's, and nothing
further is asked of either.

**Every event leads to a reading; none is told apart.** SpecForge recounts its badge on every event of its cache
but the two about pull requests, and the lists of pull requests change on events of their own, and on others when
a repository or its drafts are hidden. A list here of which events matter would be out of date with the next
SpecForge. So any event makes the plugin read all three numbers, and a burst of events, which is what an agent
editing files produces, makes it read once: no sooner than a second after the last reading, and once more when
something happened while a reading was under way. The server also drops events for a reader that has fallen
behind, without saying so, which is what the reading once a minute is for.

**The pull-request commands may be declined.** They are asked for separately from the count, and a `422` for one
of them counts as no list from that provider: with a SpecForge from before it followed pull requests, Active Specs
still shows the changes, and the other two keys show a dash. Any other failure ends the connection, and the key
says **OFFLINE** until a whole reading succeeds again: numbers of which one may be stale are not shown.

**None of the numbers is amber.** On the Agents key amber means that work stands still until you answer, and the
whole key takes the colour. A pull request can wait for days; a key lit for days says nothing, and would take from
the one next to it. So the keys stay dark, and each number has a colour of its own.

**The key is the switch**, as with the usage keys: SpecForge is watched while one of its keys is visible, and
neither its settings nor its server are touched otherwise.

**Nothing known yet is not OFFLINE.** Stream Deck reports a key as gone when its page is left, so paging back
starts the watching again, and the key is drawn before the server has answered. The numbers from before the page
was left are not shown, since nobody watched meanwhile. Drawing **OFFLINE** there would call a server out of reach
that answers a few milliseconds later, at every turn of the page. So there is a state for it, a dash where the
number will be, which is also the image Stream Deck shows before the plugin has drawn anything. **OFFLINE** is
only said once an attempt has failed, and is then kept between attempts.

**WEB UI off in Settings is a guess, said only when it is a safe one.** That the setting is off is read from the
settings file, and only said when nothing listens on the port either: `specforge-serve` serves whatever the
setting says. The file is read for the port and that flag, and for nothing else.

**SpecForge takes no link.** It registers no URL scheme, so the press cannot lead to a change or a pull request;
it brings SpecForge forward. Its app shows its main window again when macOS tells it that it was reopened with no
window visible, which is what `open` does, so a window closed to the menu bar comes back.

**Which program serves is looked up at the press.** The installed app, a second copy of it, a development build
and `specforge-serve` all serve on the same port, and SpecForge's own notes say that two of them on one
configuration directory write over each other in places. `open -b` would start the installed app next to whatever
serves. So `lsof` names the process that listens, `ps` its executable, and the application bundle that executable
is the program of is what gets opened; when no application serves, the web UI is opened in the browser. Two
programs can hold the port at once, one at `127.0.0.1` and one on every address, as a container that publishes
4317 does; what the plugin sends goes to the first, so the second is only considered when there is no first.

**A development build is activated by its process.** It is a bare executable, the program of no bundle, so a press
first opened the web UI in the browser, next to the app that was running. macOS counts it as an application all the
same, and `specforge-serve` as none, which is what tells them apart. `open` would run such an executable again, in
a terminal, so a script sends the process the two Apple events `open` amounts to: reopen, which brings back a closed
window, and activate. `NSRunningApplication` can activate too, but asked by a program in the background it returned
true and the app in front stayed there. A press still leads to no pull request in particular: that takes a command
SpecForge does not have, and its web server is meant to open no windows on the machine it runs on.

**Run against the running SpecForge, outside Stream Deck.** The monitor read `4 in flight, 1 waiting`: SpecForge's
own count, and its one pull request awaiting review on GitHub, with BitBucket switched off. The stream was held
across a heartbeat. The press brought the development build to the front, from behind another app. The press
has not been tried against an installed app that serves. The first key was on a deck after that, where the plugin's
log had it reading `6 in flight, 1 waiting`.

**An action for each number.** The three keys are actions of their own rather than one key with a setting, so each
can be dragged from the list and none needs a property inspector, which the plugin did not have then. They draw
from one monitor: a switch counts the visible keys of all of them, by the id Stream Deck gives each key, and the
monitor runs while there is one.

**"Open" is every pull request SpecForge lists.** Its two lists per provider are the user's own open pull
requests and the open ones that await their review; SpecForge has no wider list to count. A pull request can be
in both, so rows are told apart by provider, repository and number, the way SpecForge's own
`pullRequestAddressFor` and `referenceKey` name them. A row that does not say which pull request it is counts,
and is never compared.

**"Updated" first had a memory of the plugin's own.** SpecForge marks a pull request as updated when its build,
its feedback, its head or its number of comments differs from a baseline (`pullRequestUpdates.ts`), and the key
compares the same signals. The baselines were in the local storage of SpecForge's web view
(`specforge.prSeen.v1`): the server knew nothing of them, the app's windows shared one and each browser had its
own, and reading WebKit's storage files from outside was not something to build a key on. So the plugin kept its
own: a pull request was taken as seen when it was first listed, and after that only when the Updated PRs key was
pressed. On the deck that was wrong within the hour: a pull request opened in SpecForge lost its badge there and
stayed on the key.

**Now the baselines are SpecForge's, asked for like the lists.** SpecForge was changed to keep them in its
service (`pull-request-seen.json`, the commands `get_pull_request_seen` and `update_pull_request_seen`, the
notice `pull-request-seen-changed`), so that its windows and browsers share them and anything local can read
them. The plugin asks for them in every reading and counts the listed pull requests that differ from theirs:
`parseBaseline` and `hasNews` are SpecForge's `parse` and `updateReason`, and the key is its `updateKey`, with
only the ASCII letters of the repository lowered and the head compared letter for letter, as there. The plugin
remembers nothing, so a restart loses nothing, and the press of Updated PRs went back to opening SpecForge and
no more. The notice is one more event on the stream, and any event leads to a reading, so a pull request that is
read leaves the key within the second the readings are spaced by. A reading waits a quarter of a second after
the event that asks for it: a pull request that changes while it is open in SpecForge is announced as changed,
and a moment later as seen, and a reading between the two showed a 1 for a second. A review pointed that out. A pull request without a baseline is not
counted: SpecForge gives it one the first time its tree lists it. SpecForge's `updatedAtUnix` was not used, for
the reason its own code gives: it moves at a title edit and stands still when a build finishes.

**A SpecForge that does not tell is not a zero.** An older SpecForge declines `get_pull_request_seen` with 422,
as it declines any command it does not know. The count is then not known, and Updated PRs shows the dash it
shows without a list, while the other keys go on. An answer that is no list is treated the same; a failure of
another kind ends the connection like any failed reading.

**Run against both kinds of SpecForge.** Against `specforge-serve` built with the baselines, on a home directory
of its own so that nothing real was written: `0 in flight; pull requests: not listed`, the baselines read and
no provider followed. Against the running app, from before them: `7 in flight; pull requests: 5 open, 1 waiting,
updated not told`. A count above zero was only seen against the stand-in server of the tests. On a deck since, the
log has had it above zero as well.

**No list is not zero.** While SpecForge follows no provider, or neither answers, the two keys that count pull
requests show a dash. Only a list whose status is `ok` counts, kept from an earlier refresh or not. `disabled` is
what a provider reads both when it is off and before its first poll, and counts for nothing either way.

**The new counts, run against the running SpecForge.** `6 in flight; pull requests: 4 open, 1 waiting, 0
updated`, against three of the user's own and one awaiting review in its GitHub list, all four distinct. No pull
request changed during the run, so a count of updated ones above zero was only seen against the stand-in server
of the tests.

## iTerm tabs

Asked for with a screenshot of iTerm's tab bar, where each tab carries a word under its title, *done*, *working*,
*idle*: keys that show these statuses for individual tabs. Observed with iTerm 3.7.7 on 28 December 2026.

**The word is iTerm's own, and a script can read it.** iTerm keeps a status per session, which a program sets
through a control sequence: OSC 7501, its "program status protocol", or OSC 21337 with free text and colours; a
trigger can set it too. Its help names the states idle, working, waiting, done and error, and sorts by urgency
as waiting, done, error, working, idle. The scripting dictionary has no property for it, but it is the session's
`status` variable, which `variable named "status"` returns: `done`, `working` and `idle` for the four tabs of the
screenshot, a Claude Code or an OpenCode in each, and `missing value` for a shell. Nothing had to be installed for
that: iTerm's preferences say that its own Claude Code hooks are not installed, so the status is there without
them.

**The store was not used.** The plugin already knows the state of every session, and could have matched sessions
to tabs by tty. That would have covered Claude Code alone, since an OpenCode session has no process of its own,
and would have shown the plugin's reading of a session where the request was for iTerm's. What iTerm shows is
what the keys show, for any program that reports.

**iTerm is asked, by one script that stays.** Nothing tells a script that a status changed, so the keys poll. A
run of `osascript` per reading cost 0.15 s of processor time, nearly all of it for starting up, which at a
reading a second is a seventh of a core. A script that loops costs that once: twenty seconds of it took 0.15 s
together. What a reading costs after that is its Apple events, about 4 ms each on the asking side, so each
window's titles and session ids are asked for in one event each (`title of every tab`, `id of every session of
every tab`). `variable named` is a command, and iTerm does not take it for several sessions at once (*every
session ... doesn't understand the "variable" message*), so that is one event per session.

- The script writes to its standard output through `NSFileHandle`, since `osascript` prints a result only when
  a script ends. A report ends with a control character rather than a line feed, and its fields with two others.
- `delay` was not used for the pause: `NSThread`'s sleep is.
- The pause is passed in milliseconds and divided in the script: AppleScript reads `"1.5"` by the Mac's
  number format, in which the point may be a comma.
- Inside `tell application "iTerm"`, `contents` is iTerm's word for what is on a session's screen, so `contents
  of` an item of a list fails there (-1728). The lists are walked by number.
- iTerm's Python API can subscribe to a variable, and would spare the polling. It has to be switched on by the
  user, and speaks protocol buffers over a WebSocket, for which the plugin would need a library or a hand-written
  codec. Not for a second's delay.

**The script ends when asking fails, and another is started.** A tab that is closed between two events makes a
reading fail, so a failed reading is tried once more at once. When that fails too the script reports the error's
number and ends: a script that goes on after its application quit and came back may still address the one that
is gone, which could not be tried without quitting the iTerm this was written in. A new script is started after
five seconds, and after twice as long each time it comes to nothing, a minute at most: with access refused that
is a program started every minute, not every second. -1743 is that refusal, and gets words of its own on the key.
A script that hangs, as it does while macOS waits for an answer to its question about access, gives up after ten
seconds per reading, and is stopped from outside after thirty of silence.

**What a tab says is not trusted.** A title is whatever a program in the tab made it, and that program may be on
another machine. A review pointed out where that led: a title with the report's separators in it could make a row
of its own, with a session id of its choosing; and at a press that id went to `osascript` after the script, where
one beginning with `-e` was read as a second script. Tried: without `--`, `osascript -e ... '-ereturn "x"'` did
take the argument for a script. So the script takes the separators out of every value before it joins them; a row
whose session id is not letters, digits, `_` and `-`, beginning with a letter or a digit, is dropped; and the
press checks the same and puts `--` before the id, which `osascript` honours when the script is given with `-e`.
Titles and statuses are also cut to 200 characters as they are read, and the image looks at no more: cutting a
text to the key's width took time by the square of its length.

**iTerm is not started by being asked.** `tell application` starts an application that is not running. The
script looks first (`is running`), and reports `off`.

**Left to themselves, the keys are dealt out.** The plugin had no property inspector, so a key could not be told
which tab is its own; and a tab has nothing lasting to be told by. Its title is whatever the agent last made of
it, its number changes when a tab before it is closed, and the id of its session is gone with the session. So:
the visible ones in reading order, by the coordinates Stream Deck gives each, to the tabs in the order of the tab
bar. Windows go by their id, which grows as they are opened, not by which is in front: AppleScript lists them
front first, and a click on another window would otherwise move every tab to another key.

**A key can be tied to a number.** Asked for the same day: to set the index on each key, so that the keys can be
put in another order than the tabs. A key now has one setting, `tab`: the number of the tab it shows, counted
from 1 in the order above, among the tabs that have a status. The keys that are left on automatic take, in
reading order, the numbers no key of their device is tied to. A page of three keys of which one is tied to tab 1
thus still shows tabs 1, 2 and 3, and not tab 1 twice. Two keys tied to the same number both show it. A tied key
that has no tab says `TAB 3`, since otherwise nothing tells it from the next empty key while they are arranged.
The number names a place, not a tab: a key cannot follow a tab that moves, for want of anything to know it by.

**The settings page is the plugin's own.** Elgato's guide recommends its sdpi-components, copied into the plugin
as one script. For one field that would be the only code in the plugin that is not its own, minified. The page
is a `<select>` and forty lines instead: Stream Deck calls `connectElgatoStreamDeckSocket` with a port, the page
registers over a WebSocket to `127.0.0.1` on it, and sends `setSettings` when the choice changes, which reaches
the action as `didReceiveSettings`. It loads nothing from anywhere. The tests run its script against a stand-in
for the page and the socket; a browser drew it; it has not been opened in Stream Deck, so how close its colours
come to Stream Deck's own is a guess.

**A settings page speaks in its own name.** The SDK's reference says that the `context` of `setSettings` and
`sendToPlugin` is the action instance's. Stream Deck 8.0.0 refuses that: nothing is saved, the page is told
nothing, and `~/Library/Logs/ElgatoStreamDeck/StreamDeck.log` says `Received messageType 'setSettings' from the
wrong context`. It wants the id the page registers with, which is what sdpi-components sends. Both settings pages
had this wrong at first, and their tests with them, since the stand-in for Stream Deck took any context.

**Only tabs with a status take a key.** The other reading of "individual tabs", every tab in order, would give a
shell a key that has nothing to show, and would let a window of shells push the agents off the deck. The price is
that a tab moves onto the keys when an agent is started in it and off them when it is quit.

**The colours are the deck's, not iTerm's.** iTerm writes *working* in orange and *done* in green. On this deck
green is work in progress and amber is a prompt, as the Agents key has it, and an agent is at work most of the
time: a row of keys in orange beside one that turns amber to say "answer me" would wear that signal out. So
*working* is green, *waiting* turns the whole key amber as on the Agents key, and *done* is the blue of the Agents
key's NEW, which says the same thing: finished, and not looked at. What wants the user is filled in, what does not
is only written.

**A title is measured before it is drawn.** Stream Deck's renderer wraps nothing and cannot be asked how wide a
text comes out, so the image carries the advance widths of Arial Bold for the printable ASCII characters, checked
against the font file, and breaks the title itself: in the largest of four sizes in which it fits with breaks
between words alone, else with a break after a hyphen, a slash, a dot, an underscore or a colon, else anywhere.
The program's name iTerm appends in brackets, `(claude)`, is dropped first.

**Run against the running iTerm, outside Stream Deck.** The monitor, with the real script, read the four tabs
with a status and left the shell out, 0.7 s after it was started, and logged `iTerm: 4 tabs with a status: 3
working, 1 idle`; after it was stopped no script was left. The script that a press runs was run without the lines
that select: it found a session by its id, and found none for an id that does not exist. The keys have not been on
a deck, and neither *waiting* nor *error* was seen in a tab.

## Tiling windows

Observed with macOS 27.3 and two displays.

**The accessibility API is called directly, not through System Events.** System Events took half a second to a
second to say where the active window is, and needs an Automation permission besides Accessibility. The API itself
answers in milliseconds. JavaScript for Automation reaches it once the functions are declared with
`ObjC.bindFunction`.

**The script runs an event loop as a faceless application.** `NSWorkspace` and `NSScreen` follow the active
application and the displays only in a program that does. Without it, `visibleFrame` also left out the menu bar of
the second display.

**Where a window was put is remembered.** A terminal rounds its windows to whole characters, and some windows have
a least width above half a display, so a window's frame alone does not always tell which half it is in.

## Switching applications

Observed with macOS 27.3.

**The order of use is noted, not read.** macOS does not tell in which order applications were last used. The script
listens for activations while the dial is in view, and starts from the order of the windows on the screen, which
gives the process each belongs to without the Screen Recording permission that their titles take. Two things kept the
listener silent at first, without an error: `null` as the sender to listen to is not nil in JavaScript for
Automation, `$()` is; and an observer that no variable holds is garbage collected after a few dozen requests.

**A bare executable has a bundle URL too**: its own path. `open` would run it a second time, in a terminal, so only a
path that ends in `.app` is opened, and anything else is activated the way a development build of SpecForge is.

**AppKit picks the applications out.** Asking for the properties of all 155 running processes one by one from
JavaScript took 200 to 700 ms on a busy machine; a predicate and one question per property took 60 to 160 ms.
JavaScript for Automation also hands over 64-bit numbers, such as `activationPolicy`, as text.

**The touch strip has a layout of its own.** Its items take PNG icons and shorten a long name; whether Stream Deck
draws an image that is embedded in an SVG is not documented.

## Monitor inputs

Observed with macOS 27.3, m1ddc 1.3.4 and a BenQ PD3205UA on USB-C.

**Monitors go by serial number.** `m1ddc display list` and `m1ddc display list all` number the same two monitors in
opposite orders. Only the serial number names one for good.

**One m1ddc at a time, for all monitors.** The plan was one at a time per monitor. But every run reads the
identification of all monitors to find its own, and m1ddc has no lock.

**A switch is checked by reading.** `set input` exits with 0 once the command has been sent, whether or not the
monitor obeys. The key is filled in at once, so that a press shows, and the reading after it has the last word.

**A failed reading is not "off".** Whether a monitor answers while it shows another computer differs by make, while
it may still take commands. So what was last known stays, outlined instead of filled in, and a press is always sent.
The BenQ does answer then. On a deck, its first reading after a switch to DisplayPort failed (`no valid reply`), and
the next, five seconds later, named the new input.

**No toggle.** A key per input was asked for. A toggle has to know the present input, which is what cannot be
counted on.

**The dial asks for a press.** The Switch App dial switches when it comes to rest; the Switch Input dial was asked
for with a press to confirm. A wrong application is one more turn away, whereas a wrong input takes the screen, and
perhaps the keyboard, to another computer. So a turn only ever draws, and a choice left alone is dropped.

**The dial has a list of its own.** It could have gone through the Monitor Input keys of the page, but then it would
need them there, and a dial is there to save the keys.

**A lit key is filled in with its own colour**, chosen by the user, where the other keys fill in with amber or blue
for what wants attention. The text on it is dark or light, whichever has more contrast.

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

## Desktop apps

Neither app documents the links it takes. They were read from the applications themselves, Claude 20.3155.1 and
OpenCode 2.6.7, and no session was waiting in either when this was written, so none of it has been seen working.

**The Claude desktop app has its own session ids.** A session there is `local_<uuid>`, and
`claude://code/continue?session=` only takes that form; the id Claude Code's hooks report is kept beside it
(`cliSessionId`) in a file per session under `~/Library/Application Support/Claude/claude-code-sessions/`.
`claude://resume?session=<Claude Code session id>` needs no lookup: the app goes to its session that holds that
id. It is for bringing a terminal session into the app, though: given an id the app does not hold, it copies the
transcript in as a new session, or refuses while the session is at work in a terminal. The link is therefore only
sent for a session whose process the app started.

**A desktop session is known by its process.** The app runs its own copy of Claude Code, kept under
`~/Library/Application Support/Claude/claude-code/`, and starts programs through a helper, `disclaimer`. The copy a
terminal runs sits in a bundle with the same name, `claude.app`, so the application is matched as
`Claude.app/Contents/MacOS/Claude` to the letter. Claude Code also sets `CLAUDE_CODE_ENTRYPOINT=claude-desktop`
there; reading it would take a change to the hook command, which every user would have to install again.

**The OpenCode desktop app is asked first.** It is a client of the same service as the terminal UI, so the ids
are the service's, and `opencode://session?id=` takes one. Nothing says where a session is open: no route lists
clients. A terminal tab can only be matched by directory, which a shell or another agent's tab in the same
project matches as well, whereas the app is sure to show the session. The app is not started for it:
`opencode://` would launch an application nobody was using.

**Links are sent to the application by bundle id** (`open -b`), not to whichever application claimed the scheme.
The session id is checked before it goes into a link, since it comes from a hook payload or from the service.

## Local server

**A Unix domain socket, not port 47800.** The brief asked for a server bound to `127.0.0.1:47800`. A loopback
port is open to every user and program on the machine, and to web pages; and while the plugin is not running,
anyone can listen on it in the plugin's place and receive what the hooks post, which includes prompts and tool
output. An automated security review of the first version flagged both. The server therefore listens on
`~/Library/Application Support/uk.avantmedia.agent-deck/hook.sock`, in a directory created with mode 0700,
and the hooks reach it with `curl --unix-socket`. There is no port to configure or to collide with.
