# Agent Deck

A Stream Deck plugin with eight keys and three dials:

- **Agents** shows live how many Claude Code and OpenCode sessions on this Mac are running, how many are
  waiting on you, and how many have answered while you were not looking.
- **iTerm Tab** shows one tab of iTerm: its title, and whether the agent in it is working, waiting on you, done
  or idle. A row of them is a board of your tabs.
- **Claude Usage** and **ChatGPT Usage** show how much of your 5-hour and weekly usage limits is spent.
- **Active Specs**, **Updated PRs** and **Open PRs** each show one number from
  [SpecForge](https://github.com/avantmedialtd/specforge): the changes in flight, the pull requests that changed
  since you last read them, and the open ones.
- **Monitor Input** switches a monitor to one of its inputs, and with it the monitor's KVM switch. One key per
  input, each with a label and a colour of its own.
- **Switch Input** does the same with a dial: turn it to go through a monitor's inputs, and press it to switch.
- **Tile Window**, for the dials of a Stream Deck +, puts the active window in the half of the screen you turn it
  towards, and on to the next display.
- **Switch App**, for the dials too, goes through the running applications and brings the one you stop at to the
  front.

## The Agents key

- **RUN** (green): sessions with a turn in progress.
- **WAIT** (amber): sessions blocked on you: a permission prompt, a question, a plan to approve, or an MCP
  server asking for input. The whole key turns amber while any session is waiting. While none is, the column
  is left out and RUN takes the whole key.
- **NEW** (blue): background sessions of Claude Code that finished a turn while you did not have them open, and
  that you have not opened since. The column is left out while there are none.
- The key is dim when there are no sessions at all.
- **Press** the key to bring the session that has waited the longest to the front, in its terminal or in the
  desktop app that shows it; when none is waiting, the session whose reply has gone unseen the longest.

Interactive sessions, headless runs (`claude -p`, `opencode run`) and background sessions (`claude --bg`) are all
counted the same way.

## The iTerm Tab keys

Each key shows one tab of iTerm: the tab's title, and under it the status iTerm itself shows under that title in
its tab bar, which Claude Code and OpenCode report there about themselves.

- **WORKING** (green): the agent in the tab is at work.
- **WAITING** (the whole key amber): it is blocked on you.
- **DONE** (a blue band): it has finished, and iTerm still marks the tab so.
- **ERROR** (a red band): it has failed.
- **IDLE** (grey, with the title dimmed): nothing is going on.
- Any other status, which a program or a trigger of your own may set, is written as it is.

A status that wants you is filled in, and one that wants nothing is only written. The colours are those of the
Agents key, not iTerm's, which writes *working* in orange: on this deck amber means that something waits on you,
and a row of keys that are amber most of the day would take that away.

- **Which key shows which tab.** Left to themselves, the iTerm Tab keys on the visible page show, in reading
  order (row by row, and from left to right), the tabs that have a status, in the order of the tab bar; with
  several windows, the windows in the order they were opened in. Put four keys in a row and they are the first
  four such tabs. A tab that says nothing about itself, a shell for one, is passed over and takes up no key. A key
  that is left without a tab shows a dimmed dash.
- **Tying a key to a tab.** Select a key in Stream Deck and set **Tab** to a number: the key then shows that tab,
  counted in the same order, wherever the key is. That is how the keys are put in another order than the tabs.
  The keys left on **Automatic** share out the tabs no key of the page is tied to, so no tab shows twice unless
  two keys are tied to it. A tied key without a tab says which it waits for: **TAB 3**.
- **The title** is the tab's, without the name of the program iTerm puts after it in brackets. It is written as
  large as it fits, broken between words where it can be, and cut off with an ellipsis after four lines.
- **A tab with several panes** shows the most urgent status any of them has: waiting, then done, error, working,
  idle, which is the order iTerm's own Session Status tool sorts by.
- **Press** a key to bring its tab to the front: the window, the tab, and the pane the status is of. A key without
  a tab brings iTerm to the front.
- **NO ACCESS, allow in Settings** means that macOS does not let Stream Deck control iTerm: see
  [Troubleshooting](#troubleshooting). **NO DATA** means that iTerm could not be asked for another reason.

The statuses are iTerm's own, so these keys know them for a tab whatever runs in it, and know nothing of a
session that is not in an iTerm tab; the Agents key counts sessions wherever they run. See [iTerm](#iterm) for
where the statuses come from.

## The usage keys

Each key has a row per limit: **5h** at the top and **wk** at the bottom, and on the Claude key one between them
for every weekly limit that applies to a single model, named after the model. There is room for four rows; models
beyond that are left out.

- The bar fills up as the limit is spent: green below 70%, amber from 70%, red from 90%.
- Over the bar lies the window's time: a tick per hour or per day, and a white marker at the present moment. A
  fill that reaches past the marker means you are spending the limit faster than the window runs out.
- A limit that is used up shows the time until it starts over (`1:23`, or `3d`) instead of a percentage.
- A dimmed key shows the last reading: the latest attempt to refresh it failed.
- **SIGN IN** means there are no usable credentials; **NO DATA** that the usage could not be read.
- **Press** the key to read the usage again. A tick confirms a fresh reading, a warning sign that there is none.

The Claude key is for the account Claude Code is signed in with, and the ChatGPT key for the one the Codex CLI is
signed in with. See [Usage](#usage) for where the numbers come from.

## The SpecForge keys

Each key shows one of SpecForge's numbers, under its name. Put on the deck the ones you want; they share one
connection to SpecForge.

- **Active Specs** (indigo): the changes in flight across the workspaces SpecForge tracks, the number on its icon
  in the menu bar. A change that is open in several worktrees counts once, and a workspace you disabled in
  SpecForge counts for nothing.
- **Open PRs** (white): the open pull requests SpecForge lists, which are your own and those that await your
  review. One that is both counts once.
- **Updated PRs** (blue): how many of those SpecForge shows as *Updated*: changed since you last read them
  there. A pull request has changed when it got new commits, when its number of comments changed, when its build
  went from one state to another, or when the feedback on it did: approvals, requests for changes, pending
  reviews, unresolved conversations, open tasks. The key counts from SpecForge's own record of how each pull
  request looked when you last saw it, so it counts the pull requests that carry an *Updated* badge there, each
  once wherever its tree shows it: reading a pull request in SpecForge, in its app or in a browser, takes it off
  the key a moment later. One that has changed counts
  once, however much has happened to it, and one SpecForge has not listed in its tree yet is not counted.
  SpecForge reports no build and no conversations for BitBucket, so a pull request there counts by its commits,
  comments, reviews and tasks.
- A key is dim while there is nothing to count.
- **OFFLINE** means SpecForge's server cannot be reached; **WEB UI off in Settings** that SpecForge is set not to
  serve it, which is how it comes: see [SpecForge](#specforge). A dash in place of the number means that the
  server has not answered yet, which lasts a moment as the key comes into view.
- A key that counts pull requests also shows a dash, not a 0, while SpecForge has a list from no provider: none is
  switched on, or the ones that are, are signed out, out of reach or not read yet. There is nothing to count
  from. **Updated PRs** shows one as well with a SpecForge that is too old to say what you have read: see
  [Requirements](#requirements).
- **Press** a key to bring SpecForge to the front. Pressing Updated PRs marks nothing as read: that is done by
  reading the pull request there.

## The Monitor Input keys

Press a key, and the monitor shows the input the key is for. On a monitor with a KVM switch that follows the input,
the keyboard and mouse go along: one key per computer. Add a key per input, select it in Stream Deck, and set:

- **Monitor**: one of those that were found, or *Other* and its serial number.
- **Input**: one of the usual ones, or *Other* and its code. Codes differ between makes: USB-C is 27 on many
  monitors and 19 on BenQ's. With the wanted input on screen, `m1ddc display serial=… get input` prints its code;
  `m1ddc display list all` prints the serial numbers.
- **Label**: what the key says. Without one it says the input's name.
- **Colour**: one of eight, or *Other* and any colour.

What a key shows:

- **Filled in** with its colour: the monitor is on this input.
- **Outlined**: it was when it last answered, and does not answer now. Some monitors do not while they show
  another computer. Pressing a key works as long as the monitor still takes commands.
- **NO ANSWER**: the monitor has not answered since the key came into view. A press is tried all the same.
- **SET UP**: no monitor or no input has been chosen. **NO M1DDC**: see [Requirements](#requirements).
- A warning sign after a press means that the monitor could not be told to switch.

A press fills the key in at once. Three seconds later the monitor is asked, and if it went back, as one may that
finds no signal, the key says so.

## The Switch Input dial

One dial for all inputs of a monitor. Turn it, and the touch strip goes through them by label and colour; **press**
it, and the monitor switches to the one shown. Nothing is switched without the press.

- At rest the touch strip shows the input on screen, filled in with its colour, or outlined when the monitor does not
  answer now, as on a Monitor Input key.
- While you choose it says **PRESS TO SWITCH**, or **ON SCREEN** at the input the monitor is on already. A choice
  that is not pressed is dropped after five seconds. A press without a turn before it does nothing.
- The dots show how many inputs there are and which one is shown. After the last comes the first.
- **FAILED** means that the monitor could not be told to switch.

Select the dial in Stream Deck to set it up: the **Monitor**, and up to ten inputs, each with an **Input**, a
**Label** and a **Colour**, chosen or entered as for the Monitor Input keys. *Add an input* adds one at the end.
Keys and dials can be used side by side; each shows what the other did.

## The Tile Window dial

Turn the dial right, and the active window fills the right half of the display it is on; turn it left, and it
fills the left half. Keep turning and it goes on to the next half in that direction: from the right half of one
display to the left half of the display beside it, and so on to the outermost half, where it stops.

- Each click of the dial is one step.
- The displays are gone through from left to right as they are arranged in *System Settings › Displays*, and from
  top to bottom where one is right above another.
- The menu bar and the Dock are left free.
- An application that will not make its window as narrow as a half keeps its width. The window then lies against
  the outer edge of its half, and stays on its display.
- For two seconds after a turn the touch strip shows the displays and the half the window went to. **NO WINDOW**
  means that there is none to move, or only one in full screen; **NO ACCESS** that macOS does not let Stream Deck
  move windows: see [Troubleshooting](#troubleshooting).

## The Switch App dial

Turn the dial to go through the applications in the Dock that are running. The touch strip shows the one you are at,
its icon and its name, between the two beside it. Let the dial rest, and it comes to the front.

- The order is that of Cmd-Tab: the application you used last is the first click to the right, the one you used
  longest ago the first click to the left. It stays as it is while you turn, and goes round at the ends.
- The switch is made when the dial has rested for a little over half a second, or at once when you **press** it.
- To change your mind, turn back to the application you came from; nothing happens then.
- A hidden application is shown again, and one without a window may open one, as at a click in the Dock.
- For two seconds the touch strip shows which application came to the front. **FAILED** means that none did: see
  [Troubleshooting](#troubleshooting).

## How it works

The two agents are followed in different ways, and end up in the same store.

### Claude Code

```
Claude Code ──hook──▶ curl ──POST──▶ Unix socket (inside the plugin) ──▶ session store ──▶ key image
```

1. Claude Code [hooks](https://code.claude.com/docs/en/hooks) run a one-line `curl` command that posts each
   event's JSON payload to a small HTTP server inside the plugin process. The server listens on a Unix domain
   socket, `~/Library/Application Support/uk.avantmedia.agent-deck/hook.sock`, in a directory only you can
   enter; it has no network port.
2. The plugin keeps the sessions in memory, keyed by session id: state, working directory, time of the last
   event, and the pid and tty of the Claude Code process.
3. On every change the key is redrawn as an SVG.

Nothing is stored on disk: after a plugin restart the store starts empty and fills up again from incoming events.

#### Session states

| State | Set by |
| --- | --- |
| idle | `SessionStart`, `Stop` with nothing left in the background and nothing scheduled, `StopFailure`, `Interrupt`, and the `idle_prompt` notification |
| running | `UserPromptSubmit`, or a tool call of the main conversation; and `Stop` while a background task is in flight or a wakeup is scheduled |
| waiting | `PermissionRequest`; `PreToolUse` of `AskUserQuestion` or `ExitPlanMode`; `Elicitation`; and the `permission_prompt`, `elicitation_dialog` and `elicitation_url_dialog` notifications |
| removed | `SessionEnd`, or the session's process is gone |

A session stops waiting when the tool call it was prompted for completes (`PostToolUse`, `PostToolUseFailure`),
when the batch of tool calls it belongs to resolves (`PostToolBatch`), when the elicitation is answered, when
you interrupt, or when the turn ends. Prompts are tracked per tool call and per subagent, so a subagent finishing some other tool call
does not clear a prompt that is still open.

A session keeps counting as running after its turn ends for as long as something will bring it back to work
without anyone typing: a task it started in the background and that is in flight (a command, a subagent, a
monitor or a workflow), or a wakeup it scheduled for itself (a check-in later, the next iteration of `/loop`, a
scheduled task). `Stop` lists both (`background_tasks` and `session_crons`); the session is idle once a turn ends
with neither.

#### Replies you have not seen

Claude Code sends no event when you open a session or leave it, and neither `claude agents --json` nor a hook
says which sessions hold something new. What it does keep is a record per running session,
`~/.claude/sessions/<pid>.json`, and the record of a background session (`claude --bg`, or one started from agent
view) carries `"unwatched": true` for as long as the session is not open in any terminal.

- When a turn ends and leaves the session idle, the plugin looks at that record: with nobody watching, the session
  is marked as unseen.
- The records are watched for changes. When one loses its `unwatched`, the session has been opened (`claude
  attach`, or opened from agent view), and the mark is dropped. It is not set again when you leave.
- The mark is also dropped when the session starts another turn, and never set by an interrupt: stopping a
  session takes somebody who is there.

A session started in a terminal tab or in the desktop app has no such field, and an OpenCode session is not listed
while idle, so only background sessions of Claude Code are ever marked.

#### Sessions that end without saying so

A killed process sends no `SessionEnd`. Every hook reports the pid of the Claude Code process that ran it; every
five seconds the plugin checks those processes and removes the sessions whose process is gone (or whose pid now
belongs to a different process). A session whose process could not be identified is removed after two hours
without events instead.

### OpenCode

```
OpenCode's background service ──event stream──▶ plugin ──▶ session store ──▶ key image
```

Nothing is installed into OpenCode. OpenCode 2 runs every session in one background service, whichever terminal
or app the session was started from, and that service offers a stream of events. The plugin listens to it:

1. The service registers where it listens, its process id and the password it asks for in
   `~/.local/state/opencode/service.json`, a file only you can read. The plugin reads that file, and sends the
   password only to an address on this Mac, and only while the registered process is alive and is the one
   listening at that very address (checked with `lsof`): the file outlives a service that dies, and its port is
   then free for any other program to take. When that cannot be checked, the plugin does not connect.
2. It asks the stream for twelve event types and no others: sessions being created, moved and deleted, turns
   starting and ending, and prompts being raised and answered. What the model writes and what tools return is
   never sent. A prompt's event does name the command or the question, and looking a session up returns its
   title; the plugin reads the ids and the directory, and neither keeps nor logs the rest.
3. Each time it connects it first asks which sessions are busy and what they are waiting for, since the stream
   says nothing about what happened before. While the service is not running the plugin looks for it every five
   seconds.

| State | Set by |
| --- | --- |
| running | `session.execution.started`, until `session.execution.succeeded`, `.failed` or `.interrupted` |
| waiting | `permission.asked` until `permission.replied`; `form.created` until `form.replied` or `form.cancelled`; in either case until the turn ends at the latest |
| removed | the turn has ended and no subagent of the session is still at work; `session.deleted`; or the connection to the service was lost |

OpenCode runs a subagent as a session of its own. It is counted as part of the session that started it: that
session shows as running while a subagent works, and as waiting while a subagent has a prompt open.

An OpenCode session is only listed while it is running or waiting. OpenCode keeps every session forever and does
not say whether one is open in a terminal, so an idle one cannot be told from one that was finished weeks ago.

### iTerm

```
iTerm ◀──asked once a second── a script that stays ──reports──▶ plugin ──▶ key images
```

Nothing is installed into iTerm, and nothing is changed in either agent's settings. iTerm keeps a status per
session, the one its tab bar and its *Session Status* tool show: a program reports it through a control sequence
(OSC 7501, or iTerm's own OSC 21337), and Claude Code and OpenCode do. Scripts can read it as the session's
`status` variable.

1. iTerm tells nobody when a status changes, so it has to be asked. The plugin starts one `osascript` that stays
   and asks once a second: for each window the titles of its tabs and the ids of their sessions, and for each
   session its status. Starting a script per reading would cost several times as much; this way the keys take
   under one percent of a processor core.
2. From each reading the plugin keeps the tabs that have a status: title, status, and the id of the session to go
   to at a press. The titles are drawn on the keys; they are not logged, and what a reading held is gone with the
   next one. What is on screen in a tab is never read.
3. When the script ends or goes silent, the keys say **NO DATA** rather than show what may no longer be true, and
   the script is started again after five seconds, then ten, up to a minute.

- **Only while a key is on the deck.** Putting an iTerm Tab key on a visible page is what turns the asking on:
  without one, no script runs.
- **iTerm is never started to be asked.** While it is not running the keys show their dash.
- **Nothing is changed in iTerm** until a key is pressed, which selects a tab.

### Usage

```
credentials on this Mac ──▶ plugin ──GET, once a minute──▶ the provider's usage endpoint ──▶ key image
```

The usage keys ask the same endpoints the two command-line tools ask for their own `/usage` and `/status` screens,
with the credentials those tools keep on this Mac:

| Key | Credentials | Asked |
| --- | --- | --- |
| Claude Usage | Claude Code's access token: `.credentials.json` in `~/.claude` (or `CLAUDE_CONFIG_DIR`), else the *Claude Code-credentials* item of the macOS Keychain, read with `security` | `https://api.anthropic.com/api/oauth/usage` |
| ChatGPT Usage | The Codex CLI's access token and account id: `auth.json` in `~/.codex` (or `CODEX_HOME`) | `https://chatgpt.com/backend-api/wham/usage` |

- **Only while a key is on the deck.** Putting a usage key on a visible page is what turns the reading on: without
  one, no credentials are read and nothing is sent. Each provider is read on its own, once a minute, one request at
  a time.
- **The credentials are only read.** A token is never refreshed, written back or logged, so the plugin cannot sign
  you out of either tool. An expired token is not sent; the key says **SIGN IN** until the tool has renewed it.
- **A token goes to its provider's endpoint and nowhere else.** The addresses are fixed in the code, redirects are
  not followed, proxy settings are not looked at, and the server's certificate is checked whatever the environment
  says about that.
- **A provider that limits the rate is left alone** for as long as its `Retry-After` header asks, five minutes
  when it does not say, and an hour at most. Meanwhile the key shows the last reading, dimmed. Pressing the key
  reads no more often than every half minute.

### SpecForge

```
SpecForge's local server ──event stream──▶ plugin ──asks for the numbers──▶ key image
```

Nothing is installed into SpecForge, and none of its files are read but one. SpecForge serves its own web UI from
a local server, and that server answers the plugin the way it answers the web UI:

1. The port is read from SpecForge's settings,
   `~/Library/Application Support/com.avantmedia.specforge/settings.json`, and is 4317 unless you changed it.
   Requests go to `127.0.0.1` and nowhere else. The server asks for no password and the plugin sends none, nor
   anything about you or your sessions.
2. The plugin opens the server's stream of events, and each time something happens there, whatever it is, asks
   four questions: how many changes are in flight (`get_active_count`), what the GitHub and the BitBucket pull
   requests are (`get_github_pull_requests`, `get_bitbucket_pull_requests`), and how each pull request looked
   when you last read it in SpecForge (`get_pull_request_seen`). Those are the lists SpecForge already holds;
   asking for them sends nothing to either provider. A burst of events leads to one reading, a quarter of a
   second after the event and at most one a second, and the numbers are read once a minute anyway. A pull request that is read in SpecForge is such an
   event, which is how it leaves the Updated PRs key.
3. The lists come with titles, authors and branch names. The plugin counts rows, and neither keeps nor logs
   those. To tell which pull requests have changed it compares each row with what SpecForge keeps for it: the
   state of its build, the counts of its reviews, conversations, tasks and comments, and the id of its latest
   commit. None of that is kept from one reading to the next, written to a file or logged.

- **Only while a key is on the deck.** Putting one of the three SpecForge keys on a visible page is what turns the
  watching on: without one, SpecForge's settings are not read and nothing is asked.
- **Nothing is changed.** Of the server's commands, only these four are ever asked for, and all four only read.
- **When the connection is lost the key says OFFLINE** rather than show numbers that may no longer be true, and
  the plugin looks for the server again every five seconds.

Pull requests are only counted for a provider that SpecForge follows: GitHub and BitBucket tracking are both off
in SpecForge until you switch them on there.

### Monitors

```
key press ──▶ plugin ──runs m1ddc──▶ monitor (DDC/CI over the video cable)
```

[m1ddc](https://github.com/waydabber/m1ddc) sends the monitor the command its own menu would carry out. Nothing is
needed on the other computers. While a Monitor Input key or a Switch Input dial is on a visible page, the monitors
they are set to are asked every five seconds which input they show; without one, nothing is asked. One m1ddc runs at
a time, and one that takes longer than five seconds is stopped.

### Tiling

A script (`osascript`) finds and moves the active window through macOS's accessibility API. It stays while a Tile
Window dial is on a visible page, since starting it takes a third of a second, and does nothing until the dial is
turned. It reads the frame of the active window and whether it is in full screen, not its title or its contents.

### Switching applications

Another such script runs while a Switch App dial is on a visible page. It notes which application becomes active, and
at a turn lists the running ones with their names and icons. This needs no permission, and window titles are not
read. The chosen application is brought to the front with `open`; a program that is no application bundle, such as a
development build, is sent Apple events instead, for which macOS may ask once.

## Requirements

- macOS, Stream Deck 7.1 or later
- Node.js 24 or later, for building and for the hook scripts
- Claude Code 2.1.335 or later; older versions do not know the `Interrupt` hook event and warn about it
- OpenCode 2 with its background service, which is how it runs unless started with `--standalone` or `--server`;
  tested with 2.6.6. OpenCode 1 is not supported
- For the iTerm Tab keys: an iTerm that keeps a status per session; tested with 3.7.7. Stream Deck has to be
  allowed to control iTerm, which macOS asks about the first time, as it does at a press of the Agents key
- For the Tile Window dial: a Stream Deck with dials, and Stream Deck allowed under *Accessibility*, which macOS
  asks about at the first turn unless it already is
- For the Monitor Input keys and the Switch Input dial: a Mac with Apple silicon,
  [m1ddc](https://github.com/waydabber/m1ddc) (`brew install m1ddc`; tested with 1.3.4), and a monitor that takes
  DDC/CI commands, also while it shows another computer if the keys are to bring it back
- For the usage keys: Claude Code signed in with a Claude subscription, and the Codex CLI signed in with ChatGPT.
  Neither key works with an API key
- For the SpecForge keys: SpecForge with its local server running, which is either the desktop app with
  *Settings › Web access › Serve the web UI in a browser* switched on (and restarted since), or `specforge-serve`.
  Tested with a build of SpecForge from after 0.30.1. **Updated PRs** needs a SpecForge that keeps what you
  have read where it can be asked for (`get_pull_request_seen`, which
  [avantmedialtd/specforge#78](https://github.com/avantmedialtd/specforge/pull/78) adds); with an older one that
  key shows a dash, and the other two work as before

## Build and link

```sh
npm install
npm run build        # type-checks, then bundles src/ into uk.avantmedia.agent-deck.sdPlugin/bin/plugin.js
npm run validate     # streamdeck validate
npm run link         # streamdeck link: installs the plugin into Stream Deck as a symlink to this folder
```

Then drag **Agents**, **iTerm Tab**, **Claude Usage**, **ChatGPT Usage**, **Active Specs**, **Updated PRs**, **Open
PRs** or **Monitor Input** from the *Agent Deck* category onto a key, or **Switch Input**, **Tile Window** or
**Switch App** onto a dial.

`npm run watch` rebuilds on change and restarts the plugin, without type-checking and with source maps;
`npm run restart` restarts it; `npm run unlink` removes it from Stream Deck.

## Install the hooks

OpenCode, the iTerm Tab keys and the usage keys need no setup, and SpecForge only that it serves its web UI (see
[Requirements](#requirements)). For Claude Code, the Agents key stays at zero until it is told to report its
events.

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
  --unix-socket "$HOME/Library/Application Support/uk.avantmedia.agent-deck/hook.sock" \
  -H 'Content-Type: application/json' -H 'Expect:' -H "x-claude-pid: $PPID" \
  --data-binary @- http://localhost/uk.avantmedia.agent-deck/event >/dev/null 2>&1 || true
```

It takes about 20 ms, whether or not the plugin is listening. When Stream Deck is not running the connection
fails at once, and the command still exits with 0 and prints nothing, so Claude Code shows no error. It can
never hold Claude Code up for more than a second.

Payloads hold prompts and tool output, so the command can only deliver them to the plugin: the socket's
directory admits you alone, which keeps other users of the Mac from reading events, posting fake ones, or
listening in the plugin's place while it is not running; and `~/.curlrc` and proxy settings are ignored.

## Pressing the key

The plugin takes the session that has been waiting the longest, or with none waiting the one whose reply has gone
unseen the longest. A session that a desktop app shows is opened there, by sending the app a link, which also
brings the app to the front:

- a Claude Code session that runs in the **Claude desktop app** (its process is one the app started):
  `claude://resume?session=<session id>`;
- an OpenCode session, while the **OpenCode desktop app** is running: `opencode://session?id=<session id>`.

If the app does not take the link it is just brought to the front. Any other session is looked for in a terminal:

1. by the tty of the session's Claude Code process, in **iTerm** and in **WezTerm** (using `wezterm cli`), and
   selects that window, tab and pane;
2. failing that, by the session's working directory, in the same terminals;
3. if the session cannot be found, or no session is waiting or unseen, it just brings the terminal application
   to the front.

The first press makes macOS ask whether *Stream Deck* may control *iTerm*; until that is allowed, only step 3
works. A background session has no terminal tab of its own, so it is matched by working directory, or not at all.

An OpenCode session has no process of its own, and OpenCode does not say whether one is open in the desktop app
or in a terminal. The desktop app shows every session, so while it is running the session is opened there, even
if you were working on it in a terminal. While it is not running, step 1 does not apply: the session is found by
its working directory, which matches a terminal tab that sits in the directory the session was started in.

### Pressing a SpecForge key

SpecForge takes no link that leads to a change or a pull request, so a press of any of the three keys goes to
whatever it was showing:

- while a **desktop app** is what serves, that app is brought to the front, and a window that was closed to the
  menu bar comes back. Which app that is, is looked up as you press: the one listening on the port at `127.0.0.1`,
  not another that listens on the same port on every address. A development build counts as well; macOS may ask
  once whether Stream Deck may control it, and while it may not, the web UI is opened in your browser instead;
- while the server is **`specforge-serve`**, the web UI is opened in your browser;
- while no server can be reached, the installed app is brought to the front, or started.

When nothing could be opened the key shows a warning. A press marks nothing as read, on any of the three.

## Troubleshooting

- **Logs** are in `uk.avantmedia.agent-deck.sdPlugin/logs/`. Each state change is one line; payloads are never
  logged, since they hold prompts and tool input.
- **Current state**:
  `curl --unix-socket "$HOME/Library/Application Support/uk.avantmedia.agent-deck/hook.sock" http://localhost/uk.avantmedia.agent-deck/state`
- **The sessions with an unseen reply**: the same, followed by `| jq '.sessions[] | select(.unseenSince)'`;
  `unseenSince` is when the turn ended, in milliseconds since 1970.
- **The key stays at zero**: check that the hooks are installed (`npm run hooks:diff` reports nothing to do) and
  that the plugin is listening (first line of the log). Hooks do nothing while `disableAllHooks` is set.
- **OpenCode sessions are missing**: the log says `Watching OpenCode's service at ...` once connected, and
  otherwise why not, once per reason. `opencode service status` prints the address when the service is running.

- **An iTerm Tab key says NO ACCESS**: allow it under *System Settings › Privacy & Security › Automation › Stream
  Deck › iTerm*. The key follows within a minute. The log says `Not watching iTerm: Stream Deck is not allowed to
  control it`.
- **The iTerm Tab keys show a dash**: the log says what was read, once per change and without titles: `iTerm: 4
  tabs with a status: 1 done, 2 working, 1 idle`, or `no tab has a status`, or `iTerm is not running`. A tab has
  a status when iTerm shows one under its title; an agent in a terminal other than iTerm has no key.
- **An iTerm Tab key says NO DATA**: the log says `Not watching iTerm: it could not be asked (error ...)`, with
  AppleScript's number for what went wrong, or that the script ended or went silent.

- **The Tile Window dial says NO ACCESS**: allow Stream Deck under *System Settings › Privacy & Security ›
  Accessibility*, and turn the dial again.
- **The Tile Window dial says FAILED**: the log says why, after `Could not move the active window`.
- **The Switch App dial says FAILED**: the log says why, after `Could not switch applications`. The next turn tries
  again.

- **A Monitor Input key says NO ANSWER or shows a warning, or a Switch Input dial says FAILED**: the log says why,
  after `Could not read monitor` or `Could not switch monitor`. Check that DDC/CI is switched on in the monitor's own
  menu, and that `m1ddc display list all` lists the serial number the key is set to.
- **The picture switches but the keyboard does not**: the monitor's KVM switch is not set to follow the input. That
  is a setting in the monitor's own menu.

- **A usage key says SIGN IN**: the tool is not signed in, or its token has expired. The plugin never renews a
  token; the tools renew their own when they are used, so run `claude` or `codex`. The log says
  `Claude's usage: no usable credentials` when no token was found, and `unauthenticated` when the provider refused
  it.
- **A usage key says NO DATA or is dimmed**: the log has one line per change of outcome: `rateLimited`,
  `transient` (no answer, an answer that was not about usage, or a Keychain that did not answer within half a
  minute), or `unavailable` (an answer without the windows the key looks for).

- **A SpecForge key says WEB UI off in Settings**: switch on *Settings › Web access › Serve the web UI in a
  browser* in SpecForge and restart it; the setting only counts when the app starts.
- **A SpecForge key says OFFLINE**: the log says why, once per reason: `Not watching SpecForge: it is not
  running`, or `another program answers at its address` (4317 is also where an OpenTelemetry collector listens;
  give SpecForge another port in its settings), or which of its answers could not be read. `curl -X POST -H 'Content-Type: application/json' -d
  '{"command":"get_active_count"}' http://127.0.0.1:4317/api/invoke` prints the number of changes when the server
  is there.
- **Updated PRs and Open PRs show a dash**: SpecForge follows pull requests only for the providers switched on
  under *Settings › Integrations*, and has a list only from one that is signed in and has answered. The log says
  `pull requests: not listed` while it has a list from neither.
- **Updated PRs shows a dash while Open PRs shows a number**: this SpecForge does not say what you have read, and
  the log says `updated not told`. Update SpecForge.
- **Updated PRs stays at 0**: it counts the pull requests that carry an *Updated* badge in SpecForge's tree. One
  that SpecForge has not listed there since it appeared has no badge yet, and SpecForge only notes how a pull
  request looks while its app or its web UI is open. The log line `SpecForge: … pull requests: 4 open, 0 updated`
  is written each time one of the numbers changes, and each time a SpecForge key comes back into view.

## Known limitations

- Claude Code has no event for "permission granted". After you approve a prompt, the session shows as waiting
  until the tool call completes, which for a long-running command is when that command ends.
- The `permission_prompt` notification only fires after a prompt has waited about six seconds, so the plugin
  relies on `PermissionRequest` instead and uses the notification as a fallback. A prompt known from the
  notification alone is cleared by the next tool call that completes anywhere in the session.
- A background task counts as work whatever it is. A session that left a development server or a `tail -f`
  running in the background shows as running until that command ends or the session does, since nothing in the
  payload tells it from a test run that will finish.
- A scheduled wakeup counts as work however far off it is. A session with a recurring one, a `/loop` or a task
  that runs every morning, shows as running until the schedule is cancelled or the session ends.
- What is in flight or scheduled is only known as a turn ends. After an interrupt or an API error the session
  shows as idle even if a background task is still going or a wakeup is still due; it shows as running again when
  that task finishes, or that wakeup fires, and wakes it.
- Only background sessions of Claude Code show as **NEW**. A session in a terminal tab of its own is not
  marked, although the tab may be out of sight: iTerm marks such a tab itself, but does not tell scripts which
  tabs it marked. Sessions in the desktop apps are not marked either.
- The records the mark is read from, and their `unwatched` field, are not documented. They were seen to behave
  as described with Claude Code 2.1.358, attaching with `claude attach`; if a later version does without them,
  no session shows as **NEW**. Whether peeking at a session in agent view counts as opening it was not tried.
- A session that leaves a background task or a scheduled wakeup behind counts as running, not as **NEW**,
  however long ago it answered.
- The marks are lost when the plugin restarts, like everything else it knows.
- Pressing the key for a background session cannot open it: it has no terminal tab of its own, so the press
  brings forward a tab in the same directory, or just the terminal.
- WezTerm focusing is implemented but has not been exercised against a running WezTerm.
- Opening a session in the Claude and OpenCode desktop apps is implemented but has not been exercised against a
  session waiting in either; nor has it been seen that a session in the Claude desktop app reports through the
  hooks at all. The links are not documented: they were read from Claude 20.3155.1 and OpenCode 2.6.7 and may
  change. The plugin cannot tell whether an app found the session it was sent to.
- Sessions in VS Code, Terminal.app and tmux are not found; the press brings a terminal application to the front.
- OpenCode sessions started with `--standalone` or `--server` are not seen: they do not run in the background
  service. Idle OpenCode sessions are not listed, so the key is dim when nothing but idle OpenCode sessions exist.
- OpenCode's event stream gives no guarantees: if the connection drops, the OpenCode counts fall to zero until
  the plugin has connected again and asked what is going on, which takes up to five seconds. A connection that
  hangs without dropping is noticed after 45 seconds of silence; until then the counts are the last ones known.
  After connecting again, a session counts as waiting from that moment, so the key's press may pick another
  session than the one that has really waited the longest.

- An iTerm Tab key is up to a second behind its tab, and a little more while iTerm is busy.
- An iTerm Tab key follows a place in the order of the tabs, not a tab, whether it is tied to a number or not.
  Closing a tab moves the ones after it up a key, and so does a tab that loses its status, as one does when the
  agent in it is quit; a tab that gains one moves them down.
- The colours of a status are this deck's. One that a program sets with colours of its own (OSC 21337) is drawn
  without them, and iTerm's own differ: it writes *working* in orange.
- Whether iTerm keeps a status for a session is up to the program in it and to the version of iTerm. With an
  iTerm that has none, or agents that report none, every key shows its dash.
- The iTerm Tab keys have not been on a deck. The watching was run outside Stream Deck against iTerm 3.7.7, where
  it read four tabs as iTerm showed them, *done*, *working* and *idle* among them; *waiting* and *error* were not
  seen, and are taken from the names iTerm's own help gives. Of the press, only finding the session was run, not
  selecting it. What iTerm does to turn *done* into *idle* was not looked into. The page with the key's setting
  has been drawn by a browser and run against a stand-in for Stream Deck in the tests, not opened in Stream Deck.
- Tabs of a tmux integration window, and sessions iTerm has buried, were not tried.

- The Tile Window dial has not been on a deck. Its script and what drives it were run outside Stream Deck, on two
  displays side by side, against windows made for the purpose. Displays above one another, and displays that are
  connected or rearranged while the script runs, were not tried.

- The Switch App dial has not been on a deck. Its script and what drives it were run outside Stream Deck.
- Applications that were used before the dial came into view are ordered by how their windows lie on the visible
  desktops; those without a window there come last, until you use them.
- Two copies of one application that run at once are both listed, but macOS chooses which of them comes forward.

- The Monitor Input keys have been on a deck with one monitor, a BenQ PD3205UA, switching between USB-C and
  DisplayPort and back. It answers while it shows the other computer, but may miss a reading right after a switch,
  so that a key is outlined for a few seconds. Other monitors, and what happens around the Mac's sleep, were not tried.
- The Switch Input dial has not been on a deck.
- The keys and the dial only see that the monitor changed its input, not where the KVM switch went.
- A monitor that gives no serial number cannot be used.

- The usage endpoints are not documented and may change. An answer the plugin cannot read shows as **NO DATA**.
- The usage keys do not use a proxy, and trust the certificate authorities that come with Node.js, not those added
  to the Mac's keychain: on a network that inspects TLS they stay at **NO DATA**.
- Stream Deck does not start the plugin from a shell, so `CLAUDE_CONFIG_DIR` and `CODEX_HOME` only count when they
  are set for apps as well. With a `CLAUDE_CONFIG_DIR` other than `~/.claude`, the Keychain is not consulted:
  Claude Code names the item after the path.
- A key has room for four rows; further model limits are left out.

- The SpecForge keys need SpecForge's local server, which the desktop app does not run unless told to. Without it
  SpecForge offers nothing to ask: its numbers are worked out in the running app, not kept in a file.
- The server is looked for on the port in SpecForge's settings. A `specforge-serve` started on another one, with
  `--port` or `SPECFORGE_WEB_PORT`, is not found; nor is one bound to another address than `127.0.0.1`.
- The server's commands and events are SpecForge's own interface to its web UI, not one it promises to others, and
  may change. A server that no longer says how many changes are in flight shows as **OFFLINE**.
- The count of pull requests is as fresh as SpecForge's last look at the provider, and leaves out what SpecForge
  leaves out: repositories you hid there, and drafts where you hid those.
- A press finds a development build of the SpecForge app by the port it serves on. While its web UI is switched
  off it is not found, and the installed app is opened.
- **Open PRs counts what SpecForge lists**, and no more. SpecForge reads at most 50 pull requests per list from
  GitHub, so more than that show as 50; and while one provider is signed out or out of reach and the other is
  not, the key shows the other's alone, with nothing to say that some are missing.
- **Updated PRs counts what SpecForge has a record for.** SpecForge notes how a pull request looks the first time
  its tree lists it, in the app or in a browser, and a change is one from then on. With `specforge-serve` and no
  browser open on it, nothing is noted, and the key stays at 0.
- The comparison is the plugin's copy of SpecForge's. Should SpecForge come to compare something else, the key
  and the badges can differ until the plugin follows.
- A pull request counts as updated by its commits, comments, build and feedback only. A new title or description,
  a change of reviewers that leaves the counts as they were, or a pull request that was merged or closed (it is
  no longer listed) does not show.
- Updated PRs has been on a deck, where the log had it counting from SpecForge's record, above zero too, and where
  a press brought a development build to the front. That count has met an older SpecForge, without the record, only
  outside Stream Deck, where the log said `updated not told`. A press while the installed app serves has not been
  tried.

## Development

```sh
npm test             # unit tests: session state machines, reaper, viewers, process lookup, settings merge, iTerm, usage, SpecForge, monitors, tiling, key images
npm run typecheck
npm run images       # regenerates the static images; needs rsvg-convert (brew install librsvg)
npm run pack         # packages the built plugin as dist/uk.avantmedia.agent-deck.streamDeckPlugin
```

Every pull request and every push to `main` is tested, built, validated and packaged by GitHub Actions
(`.github/workflows/build.yml`). The packaged plugin is attached to the run as an artifact.

| Path | What it is |
| --- | --- |
| `src/sessions/session-store.ts` | The state machine and the subscribable store; knows nothing about Stream Deck |
| `src/sessions/session-monitor.ts`, `reaper.ts`, `processes.ts` | Feeding hook events in, and removing dead sessions |
| `src/sessions/viewers.ts` | Reading from Claude Code's session records which background sessions somebody has open |
| `src/opencode/opencode-monitor.ts`, `service.ts`, `sse.ts` | Listening to OpenCode's service and keeping the store in line with it |
| `src/opencode/tracker.ts` | What OpenCode's events mean for its sessions; no I/O |
| `src/server/hook-server.ts` | The HTTP server hooks post to |
| `src/actions/agents.ts`, `src/render/key-image.ts` | The Agents key action and its image |
| `src/iterm/iterm-monitor.ts`, `watcher.ts`, `script.ts` | Asking iTerm what its tabs say about themselves while a key is visible, with a script that stays; the monitor knows nothing about Stream Deck |
| `src/iterm/tabs.ts` | What a report of that script says: the tabs that have a status; no I/O |
| `src/iterm/select.ts` | Bringing a tab of iTerm to the front |
| `src/actions/iterm-tabs.ts`, `src/render/tab-image.ts` | The iTerm Tab key action, which deals the tabs out to its keys, and its image |
| `uk.avantmedia.agent-deck.sdPlugin/ui/iterm-tab.html` | The settings of an iTerm Tab key, as Stream Deck shows them: which tab it is tied to |
| `src/usage/claude.ts`, `chatgpt.ts`, `http.ts` | Finding each provider's credentials, asking its usage endpoint, and reading the answer |
| `src/usage/usage-monitor.ts` | Reading a provider's usage at intervals while a key is visible; knows nothing about Stream Deck |
| `src/actions/usage.ts`, `src/render/usage-image.ts` | The usage key actions and their image |
| `src/specforge/specforge-monitor.ts`, `service.ts` | Listening to SpecForge's server and reading its numbers while a key is visible; knows nothing about Stream Deck |
| `src/specforge/pull-requests.ts` | How many pull requests are open, and which have changed since you last looked; no I/O |
| `src/specforge/open.ts` | Bringing SpecForge to the front, in its app or in the browser |
| `src/actions/specforge.ts`, `src/render/specforge-image.ts` | The three SpecForge key actions and their images |
| `src/monitors/m1ddc.ts` | Running m1ddc, one command at a time, and reading what it prints |
| `src/monitors/input-monitor.ts` | Knowing which input each monitor shows while a key is visible, and switching it; knows nothing about Stream Deck |
| `src/actions/monitor-input.ts`, `src/render/input-image.ts` | The Monitor Input key action and its image |
| `uk.avantmedia.agent-deck.sdPlugin/ui/monitor-input.html` | The settings of a Monitor Input key: monitor, input, label and colour |
| `src/monitors/settings.ts`, `src/actions/monitor-list.ts` | What the key and the dial share: reading an input's settings, and telling a settings page which monitors there are |
| `src/actions/switch-input.ts`, `src/render/input-dial-image.ts` | The Switch Input dial action and its image on the touch strip |
| `uk.avantmedia.agent-deck.sdPlugin/ui/switch-input.html` | The settings of a Switch Input dial: the monitor, and its inputs with their labels and colours |
| `src/tiling/plan.ts` | Which half of which display a turn of the dial takes a window to; no I/O |
| `src/tiling/tiler.ts`, `helper.ts`, `script.ts` | Moving the active window, with a script that stays; knows nothing about Stream Deck |
| `src/actions/tile.ts`, `src/render/tile-image.ts` | The Tile Window dial action and its image on the touch strip |
| `src/switcher/switcher.ts`, `helper.ts`, `script.ts` | Choosing among the running applications, with a script that stays; knows nothing about Stream Deck |
| `src/switcher/activate.ts`, `src/focus/activate.ts` | Bringing an application to the front, whether or not it has a bundle |
| `src/actions/switch-app.ts`, `uk.avantmedia.agent-deck.sdPlugin/layouts/switch-app.json` | The Switch App dial action and what it shows on the touch strip |
| `src/osascript/helper.ts`, `serve.ts` | Running a script that stays and answers questions, and the part such scripts share |
| `src/actions/key-switch.ts` | Watching while a key of any of several actions is visible |
| `src/actions/key-painter.ts` | Sending an image to the keys that do not show it yet, one image for all or one for each |
| `src/focus/focus.ts` | Bringing a session to the front, in a desktop app or in its terminal |
| `src/hooks/settings.ts`, `scripts/hooks.ts` | Merging the hooks into settings.json, and the script around it |
| `vite.config.ts` | The build: one bundle for Node.js with every dependency in it; the tests share it |

Another action (a dial that lists sessions by project, for example) can share the store: construct it with the
same `SessionStore` instance and call `store.subscribe(listener)`, as `AgentsAction` does.

See [docs/design-notes.md](docs/design-notes.md) for where the documentation and Claude Code's actual behaviour
differed from the original brief, and for how OpenCode's service, SpecForge's server and iTerm's scripting were
found to behave.
