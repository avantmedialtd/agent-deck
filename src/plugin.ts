import streamDeck from "@elgato/streamdeck";

import { AgentsAction } from "./actions/agents";
import {
	HOOK_HOST,
	HOOK_PATH,
	HOOK_PORT,
	PID_HEADER,
	REAP_INTERVAL_MS,
	STATE_PATH,
	UNTRACKED_SESSION_TTL_MS,
} from "./config";
import { HookServer } from "./server/hook-server";
import { SessionMonitor } from "./sessions/session-monitor";
import { SessionStore } from "./sessions/session-store";

// Everything is logged to the plugin's own log folder (<plugin>.sdPlugin/logs); nothing is written to stdout.
streamDeck.logger.setLevel("info");
const log = streamDeck.logger;

// The store lives in memory only: after a restart it starts empty and fills up again from incoming events.
const store = new SessionStore({
	onListenerError: (error) => log.error("A session subscriber failed", error),
});

const monitor = new SessionMonitor(store, {
	reapIntervalMs: REAP_INTERVAL_MS,
	untrackedTtlMs: UNTRACKED_SESSION_TTL_MS,
	log: log.createScope("Sessions"),
});

const server = new HookServer({
	host: HOOK_HOST,
	port: HOOK_PORT,
	eventPath: HOOK_PATH,
	statePath: STATE_PATH,
	pidHeader: PID_HEADER,
	onEvent: (request) => monitor.handle(request),
	getState: () => store.snapshot(),
	log: log.createScope("Server"),
});

streamDeck.actions.registerAction(new AgentsAction(store, log.createScope("Agents")));

server.start();
monitor.start();

streamDeck.connect();
