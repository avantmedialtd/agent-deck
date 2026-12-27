/**
 * Which coding agent a session belongs to.
 * - `claude`: Claude Code, which reports through hooks.
 * - `opencode`: OpenCode, whose background service is watched for events.
 */
export type Agent = "claude" | "opencode";

/**
 * What a session is doing, from the point of view of the person at the keyboard.
 * - `running`: a turn is in progress, or the last one left something that will bring the agent back to work by
 *   itself: tasks in the background, or a wakeup it scheduled.
 * - `waiting`: the agent is blocked on the user (permission prompt, question, plan approval, MCP elicitation).
 * - `idle`: the turn has finished, or the session has only just started.
 */
export type SessionState = "running" | "waiting" | "idle";

/** The Claude Code process that owns a session, when it could be identified. */
export type SessionProcess = {
	/** Process id of the Claude Code process. */
	pid: number;

	/** Start time of the process as reported by `ps -o lstart=`; guards against pid reuse. */
	startedAt: string;

	/** Controlling terminal, for example `/dev/ttys003`; `undefined` when the process has none. */
	tty?: string;
};

/** Read-only view of a session, as handed to subscribers. */
export type Session = {
	/** Session id, as the agent knows it. */
	readonly id: string;

	/** The agent the session belongs to. */
	readonly agent: Agent;

	/** Current state. */
	readonly state: SessionState;

	/** Working directory last reported by the session's main conversation. */
	readonly cwd: string;

	/** When the session was first seen, in epoch milliseconds. */
	readonly firstSeenAt: number;

	/** When the session was last heard from, in epoch milliseconds. */
	readonly lastEventAt: number;

	/** When the session entered its current state, in epoch milliseconds. */
	readonly stateSince: number;

	/**
	 * How many background tasks (commands, subagents, monitors, ...) the session had in flight when its last turn
	 * ended. Always 0 for agents other than Claude Code.
	 */
	readonly backgroundTasks: number;

	/**
	 * How many wakeups the session had scheduled for itself when its last turn ended: one-off ones, the next
	 * iteration of a loop, and recurring ones. Always 0 for agents other than Claude Code.
	 */
	readonly scheduledWakeups: number;

	/**
	 * When the session's last turn ended with nobody there to see it, in epoch milliseconds: it is idle, and holds
	 * a reply that has not been looked at. `undefined` once the session is opened or carries on, and for every
	 * session that cannot be told to be out of sight; see `SessionStoreOptions.isWatched`.
	 */
	readonly unseenSince?: number;

	/** The owning process, once identified. OpenCode sessions have none: they live in a service shared by all of them. */
	readonly process?: SessionProcess;
};

/** A session whose state was worked out outside the store; see `SessionStore.report`. */
export type ReportedSession = {
	/** Session id. */
	id: string;

	/** The agent the session belongs to. Claude Code sessions are driven by hook events instead. */
	agent: Exclude<Agent, "claude">;

	/** Current state. */
	state: SessionState;

	/** Working directory; an empty string when unknown. */
	cwd: string;
};

/** Number of sessions by state. */
export type SessionCounts = {
	running: number;
	waiting: number;
	idle: number;

	/** How many of the idle sessions hold a reply nobody has looked at; see `Session.unseenSince`. */
	unseen: number;
	total: number;
};

/** Immutable snapshot of the store, as handed to subscribers. */
export type SessionSnapshot = {
	readonly sessions: readonly Session[];
	readonly counts: SessionCounts;
};

/**
 * JSON payload Claude Code sends for a hook event. Only the fields the store reads are listed; see
 * https://code.claude.com/docs/en/hooks for the full set.
 */
export type HookEvent = {
	hook_event_name: string;
	session_id: string;
	cwd?: string;
	/** Present when the event fired inside a subagent; identifies the subagent. */
	agent_id?: string;
	/** `SessionStart`: `startup`, `resume`, `clear`, `compact` or `fork`. */
	source?: string;
	/** `Notification`: for example `permission_prompt` or `idle_prompt`. */
	notification_type?: string;
	/** Tool events. */
	tool_name?: string;
	tool_input?: unknown;
	/**
	 * `Stop` and `SubagentStop`: the session's background tasks that are in flight, one entry each. Absent when
	 * Claude Code could not tell, and in versions that do not report them.
	 */
	background_tasks?: unknown;
	/** `Stop` and `SubagentStop`: the wakeups the session has scheduled for itself, one entry each. Absent likewise. */
	session_crons?: unknown;
	/** `PostToolUseFailure`: whether the failure was caused by a user interrupt. */
	is_interrupt?: boolean;
	/** `Elicitation` and `ElicitationResult`. */
	mcp_server_name?: string;
	elicitation_id?: string;
};
