import { createHash } from "node:crypto";

import type {
	Agent,
	HookEvent,
	ReportedSession,
	Session,
	SessionCounts,
	SessionProcess,
	SessionSnapshot,
	SessionState,
} from "./types";

/** Function invoked with a fresh snapshot each time the store changes. */
export type SessionListener = (snapshot: SessionSnapshot) => void;

/** Options of {@link SessionStore}. */
export type SessionStoreOptions = {
	/** Clock, in epoch milliseconds; replaceable for tests. */
	now?: () => number;

	/** Invoked when a subscriber throws, so that one faulty subscriber cannot break the others. */
	onListenerError?: (error: unknown) => void;

	/**
	 * Tells whether somebody has a session open in front of them right now. Asked as a turn ends: a reply that
	 * arrives with nobody there is one that has not been seen. `undefined` means that it cannot be known, which
	 * is taken for "seen", and is the answer for every session when this is left out.
	 */
	isWatched?: (id: string) => boolean | undefined;
};

/** Agent key of a session's main conversation; subagents use their `agent_id`. */
const MAIN = "";

/** Tools that always block on the user, and for which no reliable `PermissionRequest` is documented. */
const INTERACTIVE_TOOLS = new Set(["AskUserQuestion", "ExitPlanMode"]);

/** Notification types that mean Claude is blocked on the user. */
const BLOCKING_NOTIFICATIONS = new Set(["permission_prompt", "elicitation_dialog", "elicitation_url_dialog"]);

/** Notification types that mean an MCP elicitation has been answered. */
const ELICITATION_DONE_NOTIFICATIONS = new Set(["elicitation_complete", "elicitation_response"]);

/** Something a session is blocked on. A session is `waiting` for as long as it has at least one. */
type Blocker = {
	/** Conversation that is blocked: {@link MAIN} or a subagent id. */
	agent: string;

	/**
	 * What kind of prompt this is.
	 * - `tool`: a tool call awaiting a decision; resolved by that tool call completing.
	 * - `elicitation`: an MCP server asking for input; resolved by `ElicitationResult`.
	 * - `notification`: reported by a notification only, so nothing identifies what resolves it; any sign of
	 *   progress clears it.
	 */
	kind: "tool" | "elicitation" | "notification";

	/** Tool name, for `tool` blockers. */
	tool?: string;
};

/**
 * How long events for a session that has just ended are ignored, in milliseconds. The last events of a session
 * can arrive after its `SessionEnd`, and must not bring it back.
 */
const ENDED_GRACE_MS = 10_000;

/** Mutable state of one session. */
type Entry = {
	id: string;
	agent: Agent;
	cwd: string;
	firstSeenAt: number;
	lastEventAt: number;
	stateSince: number;
	state: SessionState;
	/** Whether a turn of the main conversation is in progress. */
	turnActive: boolean;
	/**
	 * How many background tasks were in flight when the session last said so, which it does as a turn ends. Only
	 * meaningful between turns: while one is in progress the session is running anyway.
	 */
	backgroundTasks: number;
	/**
	 * How many wakeups the session had scheduled for itself when it last said so, which it also does as a turn
	 * ends. Like {@link Entry.backgroundTasks}, only meaningful between turns.
	 */
	scheduledWakeups: number;
	/** Open blockers by key, in the order they were raised. */
	blockers: Map<string, Blocker>;
	/** When the last turn ended with nobody watching; only set while the session is idle. */
	unseenSince?: number;
	process?: SessionProcess;
};

/**
 * In-memory record of the agent sessions on this machine.
 *
 * The store is the single source of truth for every action: feed it Claude Code's hook events with
 * {@link SessionStore.apply} and the sessions of other agents with {@link SessionStore.report}, and read it with
 * {@link SessionStore.snapshot} or {@link SessionStore.subscribe}. It knows nothing about Stream Deck, so further
 * actions (a dial that lists sessions, for example) can subscribe to the same instance.
 *
 * A Claude Code session's state is derived from three facts: whether a turn is in progress, whether the last turn
 * left tasks running in the background or a wakeup scheduled, and which prompts are currently open. Prompts are tracked individually
 * because a session can run several conversations at once (subagents), and one of them finishing a tool call says
 * nothing about a prompt another one is blocked on.
 *
 * An idle session is also marked as unseen when its turn ended while nobody had it open, until somebody opens it
 * or it carries on; see {@link SessionStoreOptions.isWatched} and {@link SessionStore.markSeen}.
 */
export class SessionStore {
	readonly #entries = new Map<string, Entry>();

	/** When each recently ended session ended, by id. */
	readonly #ended = new Map<string, number>();
	readonly #listeners = new Set<SessionListener>();
	readonly #now: () => number;
	readonly #onListenerError: (error: unknown) => void;
	readonly #isWatched: (id: string) => boolean | undefined;

	constructor(options: SessionStoreOptions = {}) {
		this.#now = options.now ?? Date.now;
		this.#onListenerError = options.onListenerError ?? (() => {});
		this.#isWatched = options.isWatched ?? (() => undefined);
	}

	/**
	 * Applies a Claude Code hook event.
	 * @param event Payload received from Claude Code.
	 * @returns The session's state after the event, or `undefined` when the event was ignored or ended the session.
	 */
	apply(event: HookEvent): SessionState | undefined {
		const id = event?.session_id;
		const name = event?.hook_event_name;
		if (typeof id !== "string" || id === "" || typeof name !== "string") {
			return undefined;
		}

		let entry = this.#entries.get(id);
		if (entry !== undefined && entry.agent !== "claude") {
			// The id belongs to a session another agent reported; a hook event says nothing about that one.
			return undefined;
		}

		const now = this.#now();
		if (name === "SessionEnd") {
			this.#forgetOldEndings(now);
			this.#ended.set(id, now);
			this.remove(id);
			return undefined;
		}

		// Only a new start brings an ended session back (resuming it, for example); stragglers do not.
		if (name === "SessionStart") {
			this.#ended.delete(id);
		} else if (now - (this.#ended.get(id) ?? Number.NEGATIVE_INFINITY) < ENDED_GRACE_MS) {
			return undefined;
		}

		const agent = typeof event.agent_id === "string" ? event.agent_id : MAIN;
		const isMain = agent === MAIN;

		const created = entry === undefined;
		if (entry === undefined) {
			entry = {
				id,
				agent: "claude",
				cwd: "",
				firstSeenAt: now,
				lastEventAt: now,
				stateSince: now,
				state: "idle",
				turnActive: false,
				backgroundTasks: 0,
				scheduledWakeups: 0,
				blockers: new Map(),
			};
			this.#entries.set(id, entry);
		}

		entry.lastEventAt = now;
		let changed = created;

		// A subagent can work in another directory (a worktree, for example); the session's own is the main one.
		if (isMain && typeof event.cwd === "string" && event.cwd !== "" && event.cwd !== entry.cwd) {
			entry.cwd = event.cwd;
			changed = true;
		}

		switch (name) {
			case "SessionStart":
				// Compaction restarts the session mid-turn; it says nothing about whether the turn is over.
				if (event.source !== "compact") {
					entry.turnActive = false;
					entry.backgroundTasks = 0;
					entry.scheduledWakeups = 0;
					entry.blockers.clear();
				}
				break;

			case "UserPromptSubmit":
				entry.turnActive = true;
				this.#clearBlockers(entry, MAIN);
				break;

			case "Stop":
			case "StopFailure":
				// Documented for the main conversation only; inside a subagent it would say nothing about the turn.
				if (isMain) {
					entry.turnActive = false;
					// The turn that just ended may have started tasks or been started by one finishing, and the
					// same goes for wakeups, so what was known before it is out of date. `Stop` says what is in
					// flight and what is scheduled now; `StopFailure` does not, and neither did `Stop` before
					// Claude Code reported them.
					entry.backgroundTasks = countEntries(event.background_tasks) ?? 0;
					entry.scheduledWakeups = countEntries(event.session_crons) ?? 0;
				}
				this.#clearBlockers(entry, agent);
				break;

			case "Interrupt":
				// The user stepped in, so no prompt is left open, in whichever conversation it was. Forgetting a
				// prompt by mistake corrects itself at the next event; keeping one by mistake never would.
				// The same goes for background tasks and scheduled wakeups: the interrupt does not say which are
				// left. A task that is still in flight starts a turn when it finishes, and so does a wakeup
				// when it fires; that turn ends with a `Stop` that does say.
				entry.turnActive = false;
				entry.backgroundTasks = 0;
				entry.scheduledWakeups = 0;
				entry.blockers.clear();
				break;

			case "Notification":
				this.#applyNotification(entry, event.notification_type);
				break;

			case "PreToolUse":
				if (isMain) {
					entry.turnActive = true;
				}
				if (typeof event.tool_name === "string" && INTERACTIVE_TOOLS.has(event.tool_name)) {
					this.#block(entry, toolKey(agent, event), { agent, kind: "tool", tool: event.tool_name });
				}
				break;

			case "PermissionRequest":
				if (isMain) {
					entry.turnActive = true;
				}
				this.#block(entry, toolKey(agent, event), { agent, kind: "tool", tool: event.tool_name });
				break;

			case "PostToolUse":
			case "PostToolUseFailure":
			case "PermissionDenied":
				// A tool call that was cut short by an interrupt does not mean the turn goes on.
				if (isMain && event.is_interrupt !== true) {
					entry.turnActive = true;
				}
				this.#resolveTool(entry, agent, event);
				this.#clearKind(entry, "notification");
				break;

			case "PostToolBatch":
				// Every tool call of the batch has been decided, so this conversation has no prompt open.
				this.#clearBlockers(entry, agent);
				this.#clearKind(entry, "notification");
				break;

			case "SubagentStop":
				if (!isMain) {
					this.#clearBlockers(entry, agent);
				}
				// Carries the session's background tasks and wakeups, like `Stop`: the latest word on them,
				// whenever it comes.
				entry.backgroundTasks = countEntries(event.background_tasks) ?? entry.backgroundTasks;
				entry.scheduledWakeups = countEntries(event.session_crons) ?? entry.scheduledWakeups;
				break;

			case "Elicitation":
				this.#block(entry, elicitationKey(agent, event), { agent, kind: "elicitation" });
				break;

			case "ElicitationResult":
				if (!entry.blockers.delete(elicitationKey(agent, event))) {
					this.#clearKind(entry, "elicitation", agent);
				}
				this.#clearKind(entry, "notification");
				break;

			default:
				// Any other event only proves that the session is alive.
				break;
		}

		if (this.#deriveState(entry, now)) {
			changed = true;
		}

		if (this.#deriveUnseen(entry, event, isMain, now)) {
			changed = true;
		}

		if (changed) {
			this.#emit();
		}

		return entry.state;
	}

	/**
	 * Records a session whose state was worked out elsewhere, or updates it. Claude Code sessions are not reported
	 * this way: their state follows from hook events, see {@link SessionStore.apply}.
	 * @param reported The session as it is now.
	 * @returns The session's state, or `undefined` when the id belongs to a Claude Code session and nothing was changed.
	 */
	report(reported: ReportedSession): SessionState | undefined {
		const now = this.#now();
		let entry = this.#entries.get(reported.id);
		if (entry !== undefined && entry.agent === "claude") {
			return undefined;
		}

		let changed = entry === undefined;
		if (entry === undefined) {
			entry = {
				id: reported.id,
				agent: reported.agent,
				cwd: reported.cwd,
				firstSeenAt: now,
				lastEventAt: now,
				stateSince: now,
				state: reported.state,
				turnActive: false,
				backgroundTasks: 0,
				scheduledWakeups: 0,
				blockers: new Map(),
			};
			this.#entries.set(reported.id, entry);
		}

		entry.lastEventAt = now;
		if (entry.cwd !== reported.cwd) {
			entry.cwd = reported.cwd;
			changed = true;
		}

		if (entry.state !== reported.state) {
			entry.state = reported.state;
			entry.stateSince = now;
			changed = true;
		}

		if (changed) {
			this.#emit();
		}

		return entry.state;
	}

	/**
	 * Records the process that owns a session. Does not notify subscribers: it is not a visible change.
	 * @param id Session id.
	 * @param process The owning process.
	 */
	setProcess(id: string, process: SessionProcess): void {
		const entry = this.#entries.get(id);
		if (entry) {
			entry.process = process;
		}
	}

	/**
	 * Records that somebody has looked at a session, for example by opening it.
	 * @param id Session id.
	 * @returns `true` when the session was marked as unseen until now.
	 */
	markSeen(id: string): boolean {
		const entry = this.#entries.get(id);
		if (entry?.unseenSince === undefined) {
			return false;
		}

		entry.unseenSince = undefined;
		this.#emit();
		return true;
	}

	/**
	 * Removes a session, for example because it ended or its process is gone.
	 * @param id Session id.
	 * @returns `true` when the session existed.
	 */
	remove(id: string): boolean {
		const removed = this.#entries.delete(id);
		if (removed) {
			this.#emit();
		}

		return removed;
	}

	/**
	 * Gets a session.
	 * @param id Session id.
	 * @returns The session, or `undefined` when unknown.
	 */
	get(id: string): Session | undefined {
		const entry = this.#entries.get(id);
		return entry ? toSession(entry) : undefined;
	}

	/**
	 * Gets every session and the counts by state.
	 * @returns An immutable snapshot; later changes to the store do not affect it.
	 */
	snapshot(): SessionSnapshot {
		const sessions = [...this.#entries.values()].map(toSession);
		const counts: SessionCounts = { running: 0, waiting: 0, idle: 0, unseen: 0, total: sessions.length };
		for (const session of sessions) {
			counts[session.state]++;
			if (session.unseenSince !== undefined) {
				counts.unseen++;
			}
		}

		return { sessions, counts };
	}

	/**
	 * Gets the session that has been waiting on the user for the longest.
	 * @returns The session, or `undefined` when none is waiting.
	 */
	longestWaiting(): Session | undefined {
		let oldest: Entry | undefined;
		for (const entry of this.#entries.values()) {
			if (entry.state === "waiting" && (oldest === undefined || entry.stateSince < oldest.stateSince)) {
				oldest = entry;
			}
		}

		return oldest ? toSession(oldest) : undefined;
	}

	/**
	 * Lists the idle sessions that hold a reply nobody has looked at.
	 * @returns The sessions, the one whose reply has gone unseen the longest first.
	 */
	unseen(): Session[] {
		return [...this.#entries.values()]
			.filter((entry) => entry.unseenSince !== undefined)
			.sort((a, b) => (a.unseenSince ?? 0) - (b.unseenSince ?? 0))
			.map(toSession);
	}

	/**
	 * Subscribes to changes: a session appearing or disappearing, its state or working directory changing, or its
	 * reply being left unseen or looked at.
	 * @param listener Function invoked with a fresh snapshot after each change.
	 * @returns Function that removes the subscription.
	 */
	subscribe(listener: SessionListener): () => void {
		this.#listeners.add(listener);
		return () => {
			this.#listeners.delete(listener);
		};
	}

	/**
	 * Applies a `Notification` event.
	 * @param entry Session.
	 * @param type Value of `notification_type`.
	 */
	#applyNotification(entry: Entry, type: string | undefined): void {
		if (type === undefined) {
			return;
		}

		if (BLOCKING_NOTIFICATIONS.has(type)) {
			// The notification trails the prompt by several seconds. When the prompt is already tracked it adds
			// nothing; otherwise it is the only evidence there is, and nothing identifies what will answer it.
			if (entry.blockers.size === 0) {
				this.#block(entry, "notification", { agent: MAIN, kind: "notification" });
			}
		} else if (type === "idle_prompt") {
			// Claude finished responding a while ago and nothing was typed since: the turn is over.
			entry.turnActive = false;
			this.#clearBlockers(entry, MAIN);
		} else if (ELICITATION_DONE_NOTIFICATIONS.has(type)) {
			this.#clearKind(entry, "elicitation");
			this.#clearKind(entry, "notification");
		}
	}

	/**
	 * Records a blocker; an identical one that is already open keeps its place.
	 * @param entry Session.
	 * @param key Key identifying the blocker.
	 * @param blocker The blocker.
	 */
	#block(entry: Entry, key: string, blocker: Blocker): void {
		if (!entry.blockers.has(key)) {
			entry.blockers.set(key, blocker);
		}
	}

	/**
	 * Removes the blocker of a tool call that has completed, failed or been denied.
	 *
	 * Only the very same call is matched. When the input was edited before the call ran (by the user or by a hook)
	 * nothing matches, and the blocker stays until `PostToolBatch` clears it moments later; guessing by tool name
	 * instead would clear the prompt of another call of the same tool that is still open.
	 * @param entry Session.
	 * @param agent Conversation the tool call belongs to.
	 * @param event The tool event.
	 */
	#resolveTool(entry: Entry, agent: string, event: HookEvent): void {
		entry.blockers.delete(toolKey(agent, event));
	}

	/**
	 * Removes every blocker of a conversation. Blockers reported by notification only belong to no conversation in
	 * particular and are treated as the main one's.
	 * @param entry Session.
	 * @param agent Conversation whose blockers to remove.
	 */
	#clearBlockers(entry: Entry, agent: string): void {
		for (const [key, blocker] of entry.blockers) {
			if (blocker.agent === agent) {
				entry.blockers.delete(key);
			}
		}
	}

	/**
	 * Removes every blocker of a kind.
	 * @param entry Session.
	 * @param kind Kind of blocker to remove.
	 * @param agent When given, only blockers of this conversation are removed.
	 */
	#clearKind(entry: Entry, kind: Blocker["kind"], agent?: string): void {
		for (const [key, blocker] of entry.blockers) {
			if (blocker.kind === kind && (agent === undefined || blocker.agent === agent)) {
				entry.blockers.delete(key);
			}
		}
	}

	/**
	 * Recomputes a session's state from its turn, its background tasks, its scheduled wakeups and its blockers.
	 * @param entry Session.
	 * @param now Current time.
	 * @returns `true` when the state changed.
	 */
	#deriveState(entry: Entry, now: number): boolean {
		// A session whose turn is over is still at work while a task it left in the background is in flight, or
		// while it has a wakeup scheduled: it carries on by itself when the task finishes or the wakeup fires,
		// without anyone at the keyboard.
		const working = entry.turnActive || entry.backgroundTasks > 0 || entry.scheduledWakeups > 0;
		const state: SessionState = entry.blockers.size > 0 ? "waiting" : working ? "running" : "idle";
		if (state === entry.state) {
			return false;
		}

		entry.state = state;
		entry.stateSince = now;
		return true;
	}

	/**
	 * Works out whether a session holds a reply nobody has looked at, after an event.
	 *
	 * Only the end of a turn can leave one: the session is then asked about once, and the answer stands until
	 * somebody opens the session ({@link SessionStore.markSeen}) or it stops being idle. Opening it sends no event
	 * of its own, so nothing here can tell that it happened.
	 * @param entry Session, with its state already brought up to date.
	 * @param event The event.
	 * @param isMain Whether the event belongs to the main conversation.
	 * @param now Current time.
	 * @returns `true` when the session became unseen or stopped being so.
	 */
	#deriveUnseen(entry: Entry, event: HookEvent, isMain: boolean, now: number): boolean {
		const before = entry.unseenSince;
		const name = event.hook_event_name;
		if (entry.state !== "idle" || name === "Interrupt") {
			// At work again, blocked on a prompt, or stopped by somebody who was evidently there.
			entry.unseenSince = undefined;
		} else if (isMain && (name === "Stop" || name === "StopFailure")) {
			entry.unseenSince = this.#isWatched(entry.id) === false ? now : undefined;
		} else if (name === "SessionStart" && event.source !== "compact" && this.#isWatched(entry.id) !== false) {
			// Resumed or cleared where somebody can see it. A background session that was merely restarted, by an
			// update of Claude Code for example, is still out of sight and keeps its mark.
			entry.unseenSince = undefined;
		}

		return entry.unseenSince !== before;
	}

	/**
	 * Forgets the sessions that ended long enough ago for their stragglers to have arrived.
	 * @param now Current time.
	 */
	#forgetOldEndings(now: number): void {
		for (const [id, endedAt] of this.#ended) {
			if (now - endedAt >= ENDED_GRACE_MS) {
				this.#ended.delete(id);
			}
		}
	}

	/** Notifies every subscriber with a fresh snapshot. */
	#emit(): void {
		if (this.#listeners.size === 0) {
			return;
		}

		const snapshot = this.snapshot();
		for (const listener of [...this.#listeners]) {
			try {
				listener(snapshot);
			} catch (error) {
				this.#onListenerError(error);
			}
		}
	}
}

/**
 * Counts the entries of one of the lists in which `Stop` and `SubagentStop` say what will bring the session back
 * to work: `background_tasks`, with an entry per command, subagent, monitor and the like that it started and did
 * not wait for; and `session_crons`, with an entry per wakeup it scheduled for itself.
 * @param list The list, as the payload has it.
 * @returns The number of entries, or `undefined` when the event does not say.
 */
function countEntries(list: unknown): number | undefined {
	return Array.isArray(list) ? list.length : undefined;
}

/**
 * Builds the key of a tool call's blocker. `PermissionRequest` carries no tool-use id, so a call is identified by
 * its conversation, tool and input.
 * @param agent Conversation the tool call belongs to.
 * @param event The tool event.
 * @returns The key.
 */
function toolKey(agent: string, event: HookEvent): string {
	const digest = createHash("sha1").update(stableStringify(event.tool_input)).digest("hex");
	return `tool|${agent}|${event.tool_name ?? ""}|${digest}`;
}

/**
 * Builds the key of an MCP elicitation's blocker.
 * @param agent Conversation the elicitation belongs to.
 * @param event The elicitation event.
 * @returns The key.
 */
function elicitationKey(agent: string, event: HookEvent): string {
	return `elicitation|${agent}|${event.mcp_server_name ?? ""}|${event.elicitation_id ?? ""}`;
}

/**
 * Serialises a JSON value with object keys in sorted order, so that equal values give equal strings.
 * @param value Value to serialise.
 * @returns The serialised value.
 */
function stableStringify(value: unknown): string {
	if (Array.isArray(value)) {
		return `[${value.map(stableStringify).join(",")}]`;
	}

	if (value !== null && typeof value === "object") {
		const record = value as Record<string, unknown>;
		const members = Object.keys(record)
			.sort()
			.map((key) => `${JSON.stringify(key)}:${stableStringify(record[key])}`);
		return `{${members.join(",")}}`;
	}

	return JSON.stringify(value) ?? "null";
}

/**
 * Copies the public part of an entry.
 * @param entry Session.
 * @returns Read-only view of the session.
 */
function toSession(entry: Entry): Session {
	return {
		id: entry.id,
		agent: entry.agent,
		state: entry.state,
		cwd: entry.cwd,
		firstSeenAt: entry.firstSeenAt,
		lastEventAt: entry.lastEventAt,
		stateSince: entry.stateSince,
		backgroundTasks: entry.backgroundTasks,
		scheduledWakeups: entry.scheduledWakeups,
		unseenSince: entry.unseenSince,
		process: entry.process ? { ...entry.process } : undefined,
	};
}
