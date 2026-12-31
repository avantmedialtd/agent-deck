import streamDeck from "@elgato/streamdeck";
import { homedir } from "node:os";
import { join } from "node:path";

import { AgentsAction } from "./actions/agents";
import { ITermTabAction } from "./actions/iterm-tabs";
import { KeySwitch } from "./actions/key-switch";
import { MonitorInputAction } from "./actions/monitor-input";
import type { MonitorList } from "./actions/monitor-list";
import { ActiveSpecsAction, OpenPullRequestsAction, type SpecForgeKeys, UpdatedPullRequestsAction } from "./actions/specforge";
import { SwitchAppAction } from "./actions/switch-app";
import { SwitchInputAction } from "./actions/switch-input";
import { TileAction } from "./actions/tile";
import { ChatGptUsageAction, ClaudeUsageAction } from "./actions/usage";
import {
	HOOK_PATH,
	ITERM_MAX_RETRY_MS,
	ITERM_POLL_MS,
	ITERM_RETRY_MS,
	ITERM_SILENCE_TIMEOUT_MS,
	M1DDC_PATHS,
	M1DDC_TIMEOUT_MS,
	MONITOR_POLL_MS,
	MONITOR_SETTLE_MS,
	OPENCODE_REQUEST_TIMEOUT_MS,
	OPENCODE_RETRY_MS,
	OPENCODE_SILENCE_TIMEOUT_MS,
	PID_HEADER,
	REAP_INTERVAL_MS,
	SOCKET_HOME_PATH,
	SPECFORGE_BUNDLE_ID,
	SPECFORGE_MIN_READ_GAP_MS,
	SPECFORGE_REQUEST_TIMEOUT_MS,
	SPECFORGE_REREAD_MS,
	SPECFORGE_RETRY_MS,
	SPECFORGE_SETTLE_MS,
	SPECFORGE_SILENCE_TIMEOUT_MS,
	STATE_PATH,
	SWITCH_SETTLE_MS,
	SWITCH_SHOW_MS,
	SWITCH_TIMEOUT_MS,
	TILE_TIMEOUT_MS,
	UNTRACKED_SESSION_TTL_MS,
	USAGE_BACKOFF_MS,
	USAGE_MAX_BACKOFF_MS,
	USAGE_MIN_REFRESH_MS,
	USAGE_PROVIDERS,
	USAGE_REFRESH_MS,
	USAGE_REQUEST_TIMEOUT_MS,
	VIEWER_POLL_MS,
} from "./config";
import { ITermMonitor } from "./iterm/iterm-monitor";
import { selectITermTab } from "./iterm/select";
import { watchITerm } from "./iterm/watcher";
import { InputMonitor } from "./monitors/input-monitor";
import { createM1ddc } from "./monitors/m1ddc";
import { OpenCodeMonitor } from "./opencode/opencode-monitor";
import { registrationPath } from "./opencode/service";
import { HookServer } from "./server/hook-server";
import { SessionMonitor } from "./sessions/session-monitor";
import { SessionStore } from "./sessions/session-store";
import { shortId } from "./sessions/short-id";
import { SessionViewers } from "./sessions/viewers";
import { openSpecForge } from "./specforge/open";
import { settingsPath } from "./specforge/service";
import { SpecForgeMonitor } from "./specforge/specforge-monitor";
import { activateApp } from "./switcher/activate";
import { switchHelper } from "./switcher/helper";
import { Switcher } from "./switcher/switcher";
import { tileHelper } from "./tiling/helper";
import { Tiler } from "./tiling/tiler";
import { chatGptUsage } from "./usage/chatgpt";
import { claudeConfigDir, claudeUsage } from "./usage/claude";
import type { UsageSource } from "./usage/types";
import { UsageMonitor } from "./usage/usage-monitor";

// Everything is logged to the plugin's own log folder (<plugin>.sdPlugin/logs); nothing is written to stdout.
streamDeck.logger.setLevel("info");
const log = streamDeck.logger;

// The store lives in memory only: after a restart it starts empty. Claude Code sessions come back as their events
// arrive; OpenCode's service is asked what its sessions are doing.
const sessionsLog = log.createScope("Sessions");
const store = new SessionStore({
	onListenerError: (error) => log.error("A session subscriber failed", error),
	isWatched: (id) => viewers.isWatched(id),
});

// Which background sessions somebody has open is read from Claude Code's own records: a reply that arrives
// while its session is out of sight stays unseen until the session is opened.
const viewers = new SessionViewers({
	directory: join(claudeConfigDir(homedir()), "sessions"),
	pollMs: VIEWER_POLL_MS,
	onWatched: (id) => {
		if (store.markSeen(id)) {
			sessionsLog.info(`${shortId(id)} idle, seen (opened)`);
		}
	},
	log: log.createScope("Viewers"),
});

const monitor = new SessionMonitor(store, {
	reapIntervalMs: REAP_INTERVAL_MS,
	untrackedTtlMs: UNTRACKED_SESSION_TTL_MS,
	log: sessionsLog,
});

const server = new HookServer({
	socketPath: join(homedir(), SOCKET_HOME_PATH),
	eventPath: HOOK_PATH,
	statePath: STATE_PATH,
	pidHeader: PID_HEADER,
	onEvent: (request) => monitor.handle(request),
	getState: () => store.snapshot(),
	log: log.createScope("Server"),
});

const openCode = new OpenCodeMonitor(store, {
	registrationPath: registrationPath(homedir()),
	retryMs: OPENCODE_RETRY_MS,
	silenceTimeoutMs: OPENCODE_SILENCE_TIMEOUT_MS,
	requestTimeoutMs: OPENCODE_REQUEST_TIMEOUT_MS,
	log: log.createScope("OpenCode"),
});

streamDeck.actions.registerAction(new AgentsAction(store, log.createScope("Agents")));

// The usage keys each read their provider's usage on their own, and only while one of them is on the deck: the
// monitors are started and stopped by the actions, not here.
const usage = {
	home: homedir(),
	userAgent: `agent-deck/${streamDeck.info.plugin.version}`,
	timeoutMs: USAGE_REQUEST_TIMEOUT_MS,
};
const usageMonitor = (name: string, fetch: UsageSource): UsageMonitor =>
	new UsageMonitor({
		name,
		fetch,
		refreshMs: USAGE_REFRESH_MS,
		minRefreshMs: USAGE_MIN_REFRESH_MS,
		backoffMs: USAGE_BACKOFF_MS,
		maxBackoffMs: USAGE_MAX_BACKOFF_MS,
		log: log.createScope("Usage"),
	});

streamDeck.actions.registerAction(
	new ClaudeUsageAction(USAGE_PROVIDERS.claude, usageMonitor("Claude", claudeUsage(usage)), log.createScope("Usage")),
);
streamDeck.actions.registerAction(
	new ChatGptUsageAction(USAGE_PROVIDERS.chatGpt, usageMonitor("ChatGPT", chatGptUsage(usage)), log.createScope("Usage")),
);

// SpecForge too is only watched while one of its keys is on the deck: the actions start and stop the monitor.
const specForgeLog = log.createScope("SpecForge");
const specForge = new SpecForgeMonitor({
	settingsPath: settingsPath(homedir(), SPECFORGE_BUNDLE_ID),
	retryMs: SPECFORGE_RETRY_MS,
	silenceTimeoutMs: SPECFORGE_SILENCE_TIMEOUT_MS,
	requestTimeoutMs: SPECFORGE_REQUEST_TIMEOUT_MS,
	minReadGapMs: SPECFORGE_MIN_READ_GAP_MS,
	settleMs: SPECFORGE_SETTLE_MS,
	rereadMs: SPECFORGE_REREAD_MS,
	log: specForgeLog,
});

// Three actions show what the one monitor knows, each its own part of it.
const specForgeKeys: SpecForgeKeys = {
	monitor: specForge,
	keys: new KeySwitch(
		() => specForge.start(),
		() => specForge.stop(),
	),
	open: (port) => openSpecForge(port, specForgeLog),
	log: specForgeLog,
};

streamDeck.actions.registerAction(new ActiveSpecsAction(specForgeKeys));
streamDeck.actions.registerAction(new UpdatedPullRequestsAction(specForgeKeys));
streamDeck.actions.registerAction(new OpenPullRequestsAction(specForgeKeys));

// iTerm's tabs are asked for what they say about themselves, and they too only while a key that shows one is on
// the deck: the action starts and stops the monitor.
const iTermLog = log.createScope("iTerm");
streamDeck.actions.registerAction(
	new ITermTabAction({
		monitor: new ITermMonitor({
			watch: watchITerm(ITERM_POLL_MS),
			retryMs: ITERM_RETRY_MS,
			maxRetryMs: ITERM_MAX_RETRY_MS,
			silenceTimeoutMs: ITERM_SILENCE_TIMEOUT_MS,
			log: iTermLog,
		}),
		select: (sessionId) => selectITermTab(sessionId, iTermLog),
		log: iTermLog,
	}),
);

// The script that moves windows only runs while a Tile Window dial is on the deck.
const tilingLog = log.createScope("Tiling");
streamDeck.actions.registerAction(new TileAction(new Tiler(tileHelper(TILE_TIMEOUT_MS), tilingLog), tilingLog));

// The script that knows the running applications only runs while a Switch App dial is on the deck.
const switchingLog = log.createScope("Switching");
streamDeck.actions.registerAction(
	new SwitchAppAction(
		new Switcher({
			startHelper: switchHelper(SWITCH_TIMEOUT_MS),
			activate: activateApp,
			settleMs: SWITCH_SETTLE_MS,
			showMs: SWITCH_SHOW_MS,
			log: switchingLog,
		}),
		switchingLog,
	),
);

// A monitor is only asked which input it shows while a key or a dial that switches it is on the deck. The two share
// what is known, so that each shows what the other did.
const monitorsLog = log.createScope("Monitors");
const m1ddc = createM1ddc({ paths: M1DDC_PATHS, timeoutMs: M1DDC_TIMEOUT_MS });
const inputMonitor = new InputMonitor({ m1ddc, pollMs: MONITOR_POLL_MS, settleMs: MONITOR_SETTLE_MS, log: monitorsLog });
const monitorList: MonitorList = {
	list: m1ddc.list,
	reply: (payload) => streamDeck.ui.sendToPropertyInspector(payload),
	log: monitorsLog,
};
streamDeck.actions.registerAction(new MonitorInputAction({ monitor: inputMonitor, ...monitorList }));
streamDeck.actions.registerAction(new SwitchInputAction(inputMonitor, monitorList));

viewers.start();
server.start();
monitor.start();
openCode.start();

streamDeck.connect();
