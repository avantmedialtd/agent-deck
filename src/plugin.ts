import streamDeck from "@elgato/streamdeck";
import { homedir } from "node:os";
import { join } from "node:path";

import { AgentsAction } from "./actions/agents";
import {
	HOOK_PATH,
	OPENCODE_REQUEST_TIMEOUT_MS,
	OPENCODE_RETRY_MS,
	OPENCODE_SILENCE_TIMEOUT_MS,
	PID_HEADER,
	REAP_INTERVAL_MS,
	SOCKET_HOME_PATH,
	STATE_PATH,
	UNTRACKED_SESSION_TTL_MS,
} from "./config";
import { OpenCodeMonitor } from "./opencode/opencode-monitor";
import { registrationPath } from "./opencode/service";
import { HookServer } from "./server/hook-server";
import { SessionMonitor } from "./sessions/session-monitor";
import { SessionStore } from "./sessions/session-store";

// Everything is logged to the plugin's own log folder (<plugin>.sdPlugin/logs); nothing is written to stdout.
streamDeck.logger.setLevel("info");
const log = streamDeck.logger;

// The store lives in memory only: after a restart it starts empty. Claude Code sessions come back as their events
// arrive; OpenCode's service is asked what its sessions are doing.
const store = new SessionStore({
	onListenerError: (error) => log.error("A session subscriber failed", error),
});

const monitor = new SessionMonitor(store, {
	reapIntervalMs: REAP_INTERVAL_MS,
	untrackedTtlMs: UNTRACKED_SESSION_TTL_MS,
	log: log.createScope("Sessions"),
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

server.start();
monitor.start();
openCode.start();

streamDeck.connect();
