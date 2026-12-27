import { describe, expect, it, vi } from "vitest";

import { SessionStore } from "./session-store";
import type { HookEvent, SessionSnapshot } from "./types";

/** Builds a store with a clock the test controls. */
function setup() {
	const clock = { now: 1_000 };
	const store = new SessionStore({ now: () => clock.now });
	return { clock, store };
}

/** Builds a hook payload. */
function event(name: string, fields: Partial<HookEvent> = {}): HookEvent {
	return { hook_event_name: name, session_id: "s1", cwd: "/work/project", ...fields };
}

/** Feeds a sequence of events to a store and returns the counts shown on the key. */
function counts(store: SessionStore, events: HookEvent[]) {
	for (const each of events) {
		store.apply(each);
	}

	const { running, waiting, idle } = store.snapshot().counts;
	return { running, waiting, idle };
}

const bash = { tool_name: "Bash", tool_input: { command: "npm test", description: "Run tests" } };

describe("session lifecycle", () => {
	it("starts with no sessions", () => {
		const { store } = setup();
		expect(store.snapshot()).toEqual({ sessions: [], counts: { running: 0, waiting: 0, idle: 0, unseen: 0, total: 0 } });
	});

	it("is idle after SessionStart", () => {
		const { store } = setup();
		expect(counts(store, [event("SessionStart", { source: "startup" })])).toEqual({ running: 0, waiting: 0, idle: 1 });
		expect(store.get("s1")).toMatchObject({ id: "s1", state: "idle", cwd: "/work/project", firstSeenAt: 1_000 });
	});

	it("runs from UserPromptSubmit until Stop", () => {
		const { store } = setup();
		expect(counts(store, [event("SessionStart"), event("UserPromptSubmit")])).toEqual({ running: 1, waiting: 0, idle: 0 });
		expect(counts(store, [event("PostToolUse", bash), event("PostToolBatch")])).toEqual({ running: 1, waiting: 0, idle: 0 });
		expect(counts(store, [event("Stop")])).toEqual({ running: 0, waiting: 0, idle: 1 });
	});

	it.each(["StopFailure", "Interrupt"])("is idle after %s", (name) => {
		const { store } = setup();
		expect(counts(store, [event("UserPromptSubmit"), event(name)])).toEqual({ running: 0, waiting: 0, idle: 1 });
	});

	it("is removed on SessionEnd", () => {
		const { store } = setup();
		expect(counts(store, [event("SessionStart"), event("UserPromptSubmit"), event("SessionEnd")])).toEqual({
			running: 0,
			waiting: 0,
			idle: 0,
		});
		expect(store.get("s1")).toBeUndefined();
		expect(store.snapshot().counts.total).toBe(0);
	});

	it("keeps running through a compaction, which restarts the session mid-turn", () => {
		const { store } = setup();
		expect(counts(store, [event("UserPromptSubmit"), event("SessionStart", { source: "compact" })])).toEqual({
			running: 1,
			waiting: 0,
			idle: 0,
		});
	});

	it("resets to idle when a session is resumed", () => {
		const { store } = setup();
		expect(counts(store, [event("UserPromptSubmit"), event("SessionStart", { source: "resume" })])).toEqual({
			running: 0,
			waiting: 0,
			idle: 1,
		});
	});

	it("counts each session separately", () => {
		const { store } = setup();
		expect(
			counts(store, [
				event("UserPromptSubmit", { session_id: "a" }),
				event("UserPromptSubmit", { session_id: "b" }),
				event("SessionStart", { session_id: "c" }),
				event("PermissionRequest", { session_id: "b", ...bash }),
			]),
		).toEqual({ running: 1, waiting: 1, idle: 1 });
		expect(store.snapshot().counts.total).toBe(3);
	});

	it("ignores payloads without a session id or event name", () => {
		const { store } = setup();
		store.apply({ hook_event_name: "Stop" } as HookEvent);
		store.apply({ session_id: "s1" } as HookEvent);
		store.apply(null as unknown as HookEvent);
		expect(store.snapshot().counts.total).toBe(0);
	});

	it("does not create a session from SessionEnd", () => {
		const { store } = setup();
		store.apply(event("SessionEnd"));
		expect(store.snapshot().counts.total).toBe(0);
	});
});

describe("events that arrive after a session ended", () => {
	it("ignores stragglers, which would otherwise bring the session back", () => {
		const { clock, store } = setup();
		store.apply(event("UserPromptSubmit"));
		store.apply(event("SessionEnd"));

		clock.now += 500;
		expect(store.apply(event("PostToolUse", bash))).toBeUndefined();
		expect(store.apply(event("Stop"))).toBeUndefined();
		expect(store.snapshot().counts.total).toBe(0);
	});

	it("lets a new SessionStart bring the session back at once, as when it is resumed", () => {
		const { clock, store } = setup();
		store.apply(event("UserPromptSubmit"));
		store.apply(event("SessionEnd"));

		clock.now += 500;
		expect(counts(store, [event("SessionStart", { source: "resume" }), event("UserPromptSubmit")])).toEqual({
			running: 1,
			waiting: 0,
			idle: 0,
		});
	});

	it("accepts events for the id again once the grace period is over", () => {
		const { clock, store } = setup();
		store.apply(event("SessionEnd"));

		clock.now += 10_000;
		expect(counts(store, [event("UserPromptSubmit")])).toEqual({ running: 1, waiting: 0, idle: 0 });
	});

	it("does not hold other sessions back", () => {
		const { store } = setup();
		store.apply(event("SessionEnd"));
		expect(counts(store, [event("UserPromptSubmit", { session_id: "other" })])).toEqual({ running: 1, waiting: 0, idle: 0 });
	});
});

describe("repopulating after a plugin restart", () => {
	it("treats a main-conversation tool call of an unknown session as a turn in progress", () => {
		const { store } = setup();
		expect(counts(store, [event("PostToolUse", bash)])).toEqual({ running: 1, waiting: 0, idle: 0 });
	});

	it("treats a subagent tool call of an unknown session as idle: the main turn may be over", () => {
		const { store } = setup();
		expect(counts(store, [event("PostToolUse", { ...bash, agent_id: "agent-1" })])).toEqual({
			running: 0,
			waiting: 0,
			idle: 1,
		});
	});

	it("picks up a permission prompt of an unknown session", () => {
		const { store } = setup();
		expect(counts(store, [event("PermissionRequest", bash)])).toEqual({ running: 0, waiting: 1, idle: 0 });
		expect(counts(store, [event("PostToolUse", bash)])).toEqual({ running: 1, waiting: 0, idle: 0 });
	});
});

describe("waiting on a permission prompt", () => {
	it("waits from PermissionRequest until the tool call completes", () => {
		const { store } = setup();
		expect(counts(store, [event("UserPromptSubmit"), event("PermissionRequest", bash)])).toEqual({
			running: 0,
			waiting: 1,
			idle: 0,
		});
		expect(counts(store, [event("PostToolUse", bash)])).toEqual({ running: 1, waiting: 0, idle: 0 });
	});

	it("goes back to running when the tool call fails", () => {
		const { store } = setup();
		expect(
			counts(store, [event("UserPromptSubmit"), event("PermissionRequest", bash), event("PostToolUseFailure", bash)]),
		).toEqual({ running: 1, waiting: 0, idle: 0 });
	});

	it("matches the tool call whatever the order of the input's keys", () => {
		const { store } = setup();
		const reordered = { tool_name: "Bash", tool_input: { description: "Run tests", command: "npm test" } };
		expect(
			counts(store, [event("UserPromptSubmit"), event("PermissionRequest", bash), event("PostToolUse", reordered)]),
		).toEqual({ running: 1, waiting: 0, idle: 0 });
	});

	it("stops waiting at the end of the batch when the input was edited before the call ran", () => {
		const { store } = setup();
		const edited = { tool_name: "Bash", tool_input: { command: "npm test -- --run" } };
		expect(
			counts(store, [event("UserPromptSubmit"), event("PermissionRequest", bash), event("PostToolUse", edited)]),
		).toEqual({ running: 0, waiting: 1, idle: 0 });
		expect(counts(store, [event("PostToolBatch")])).toEqual({ running: 1, waiting: 0, idle: 0 });
	});

	it("keeps waiting while another call of the same tool completes", () => {
		const { store } = setup();
		const prompted = { tool_name: "Read", tool_input: { file_path: "/etc/hosts" } };
		const allowed = { tool_name: "Read", tool_input: { file_path: "/work/project/a.ts" } };
		expect(
			counts(store, [event("UserPromptSubmit"), event("PermissionRequest", prompted), event("PostToolUse", allowed)]),
		).toEqual({ running: 0, waiting: 1, idle: 0 });
		expect(counts(store, [event("PostToolUse", prompted)])).toEqual({ running: 1, waiting: 0, idle: 0 });
	});

	it("keeps waiting while other tool calls of the same batch complete", () => {
		const { store } = setup();
		const read = { tool_name: "Read", tool_input: { file_path: "/work/project/a.ts" } };
		expect(
			counts(store, [event("UserPromptSubmit"), event("PermissionRequest", bash), event("PostToolUse", read)]),
		).toEqual({ running: 0, waiting: 1, idle: 0 });
	});

	it("keeps waiting until every prompt is answered", () => {
		const { store } = setup();
		const other = { tool_name: "Bash", tool_input: { command: "git push" } };
		expect(
			counts(store, [
				event("UserPromptSubmit"),
				event("PermissionRequest", bash),
				event("PermissionRequest", other),
				event("PostToolUse", bash),
			]),
		).toEqual({ running: 0, waiting: 1, idle: 0 });
		expect(counts(store, [event("PostToolUse", other)])).toEqual({ running: 1, waiting: 0, idle: 0 });
	});

	it("stops waiting when the batch resolves without the tool running (denied with feedback)", () => {
		const { store } = setup();
		expect(
			counts(store, [event("UserPromptSubmit"), event("PermissionRequest", bash), event("PostToolBatch")]),
		).toEqual({ running: 1, waiting: 0, idle: 0 });
	});

	it("is idle when the prompt is dismissed with an interrupt", () => {
		const { store } = setup();
		expect(
			counts(store, [
				event("UserPromptSubmit"),
				event("PermissionRequest", bash),
				event("Interrupt"),
				event("PostToolUseFailure", { ...bash, is_interrupt: true }),
			]),
		).toEqual({ running: 0, waiting: 0, idle: 1 });
	});

	it("stops waiting when the turn ends or a new prompt is submitted", () => {
		const first = setup();
		expect(
			counts(first.store, [event("UserPromptSubmit"), event("PermissionRequest", bash), event("Stop")]),
		).toEqual({ running: 0, waiting: 0, idle: 1 });

		const second = setup();
		expect(
			counts(second.store, [event("UserPromptSubmit"), event("PermissionRequest", bash), event("UserPromptSubmit")]),
		).toEqual({ running: 1, waiting: 0, idle: 0 });
	});
});

describe("waiting on a question or plan approval", () => {
	it.each(["AskUserQuestion", "ExitPlanMode"])("waits from PreToolUse of %s until it completes", (tool) => {
		const { store } = setup();
		const call = { tool_name: tool, tool_input: { questions: [{ question: "Which one?" }] } };
		expect(counts(store, [event("UserPromptSubmit"), event("PreToolUse", call)])).toEqual({
			running: 0,
			waiting: 1,
			idle: 0,
		});
		// A PermissionRequest for the same call is the same prompt, not a second one.
		expect(counts(store, [event("PermissionRequest", call)])).toEqual({ running: 0, waiting: 1, idle: 0 });
		expect(counts(store, [event("PostToolUse", call)])).toEqual({ running: 1, waiting: 0, idle: 0 });
	});

	it("does not wait on PreToolUse of other tools", () => {
		const { store } = setup();
		expect(counts(store, [event("UserPromptSubmit"), event("PreToolUse", bash)])).toEqual({
			running: 1,
			waiting: 0,
			idle: 0,
		});
	});
});

describe("notifications", () => {
	it.each(["permission_prompt", "elicitation_dialog", "elicitation_url_dialog"])("waits on %s", (type) => {
		const { store } = setup();
		expect(counts(store, [event("UserPromptSubmit"), event("Notification", { notification_type: type })])).toEqual({
			running: 0,
			waiting: 1,
			idle: 0,
		});
		expect(counts(store, [event("PostToolUse", bash)])).toEqual({ running: 1, waiting: 0, idle: 0 });
	});

	it.each(["auth_success", "agent_needs_input", "agent_completed", "quota_auto_resume_fired", "plugin_notification"])(
		"does not wait on %s",
		(type) => {
			const { store } = setup();
			expect(counts(store, [event("UserPromptSubmit"), event("Notification", { notification_type: type })])).toEqual({
				running: 1,
				waiting: 0,
				idle: 0,
			});
		},
	);

	it("treats idle_prompt as idle, not as waiting", () => {
		const { store } = setup();
		expect(counts(store, [event("UserPromptSubmit"), event("Notification", { notification_type: "idle_prompt" })])).toEqual({
			running: 0,
			waiting: 0,
			idle: 1,
		});
	});

	it("does not count a prompt twice when its notification follows the PermissionRequest", () => {
		const { store } = setup();
		expect(
			counts(store, [
				event("UserPromptSubmit"),
				event("PermissionRequest", bash),
				event("Notification", { notification_type: "permission_prompt" }),
				event("PostToolUse", bash),
			]),
		).toEqual({ running: 1, waiting: 0, idle: 0 });
	});
});

describe("MCP elicitation", () => {
	const elicitation = { mcp_server_name: "github", elicitation_id: "e1" };

	it("waits from Elicitation until ElicitationResult", () => {
		const { store } = setup();
		expect(counts(store, [event("UserPromptSubmit"), event("Elicitation", elicitation)])).toEqual({
			running: 0,
			waiting: 1,
			idle: 0,
		});
		expect(counts(store, [event("Notification", { notification_type: "elicitation_dialog" })])).toEqual({
			running: 0,
			waiting: 1,
			idle: 0,
		});
		expect(counts(store, [event("ElicitationResult", elicitation)])).toEqual({ running: 1, waiting: 0, idle: 0 });
	});

	it("stops waiting when the result carries no elicitation id", () => {
		const { store } = setup();
		expect(
			counts(store, [
				event("UserPromptSubmit"),
				event("Elicitation", elicitation),
				event("ElicitationResult", { mcp_server_name: "github" }),
			]),
		).toEqual({ running: 1, waiting: 0, idle: 0 });
	});
});

describe("subagents", () => {
	const inAgent = { agent_id: "agent-1" };

	it("does not stop waiting on the main conversation when a subagent completes a tool call", () => {
		const { store } = setup();
		const read = { tool_name: "Read", tool_input: { file_path: "/work/project/a.ts" } };
		expect(
			counts(store, [
				event("UserPromptSubmit"),
				event("PermissionRequest", bash),
				event("PostToolUse", { ...read, ...inAgent }),
				event("PostToolBatch", inAgent),
			]),
		).toEqual({ running: 0, waiting: 1, idle: 0 });
	});

	it("waits on a subagent's prompt and resumes when it is answered", () => {
		const { store } = setup();
		expect(counts(store, [event("UserPromptSubmit"), event("PermissionRequest", { ...bash, ...inAgent })])).toEqual({
			running: 0,
			waiting: 1,
			idle: 0,
		});
		// The same tool call in the main conversation is a different call.
		expect(counts(store, [event("PostToolUse", bash)])).toEqual({ running: 0, waiting: 1, idle: 0 });
		expect(counts(store, [event("PostToolUse", { ...bash, ...inAgent })])).toEqual({ running: 1, waiting: 0, idle: 0 });
	});

	it("keeps waiting on a background subagent's prompt after the main turn ends", () => {
		const { store } = setup();
		expect(
			counts(store, [event("UserPromptSubmit"), event("PermissionRequest", { ...bash, ...inAgent }), event("Stop")]),
		).toEqual({ running: 0, waiting: 1, idle: 0 });
		expect(counts(store, [event("PostToolUse", { ...bash, ...inAgent })])).toEqual({ running: 0, waiting: 0, idle: 1 });
	});

	it("stops waiting on a subagent's prompt when the subagent stops", () => {
		const { store } = setup();
		expect(
			counts(store, [
				event("UserPromptSubmit"),
				event("PermissionRequest", { ...bash, ...inAgent }),
				event("SubagentStop", inAgent),
			]),
		).toEqual({ running: 1, waiting: 0, idle: 0 });
	});

	it("stops waiting on a subagent's prompt when the user interrupts", () => {
		const { store } = setup();
		expect(
			counts(store, [event("UserPromptSubmit"), event("PermissionRequest", { ...bash, ...inAgent }), event("Interrupt")]),
		).toEqual({ running: 0, waiting: 0, idle: 1 });
	});

	it.each(["Stop", "StopFailure"])("does not end the main turn on a %s that comes from a subagent", (name) => {
		const { store } = setup();
		expect(
			counts(store, [
				event("UserPromptSubmit"),
				event("PermissionRequest", bash),
				event("PermissionRequest", { ...bash, ...inAgent }),
				event(name, inAgent),
			]),
		).toEqual({ running: 0, waiting: 1, idle: 0 });
		expect(counts(store, [event("PostToolUse", bash)])).toEqual({ running: 1, waiting: 0, idle: 0 });
	});

	it("does not start a turn because a background subagent is still working", () => {
		const { store } = setup();
		expect(
			counts(store, [event("UserPromptSubmit"), event("Stop"), event("PostToolUse", { ...bash, ...inAgent })]),
		).toEqual({ running: 0, waiting: 0, idle: 1 });
	});

	it("keeps the working directory of the main conversation", () => {
		const { store } = setup();
		store.apply(event("UserPromptSubmit"));
		store.apply(event("PostToolUse", { ...bash, ...inAgent, cwd: "/work/project/.worktrees/x" }));
		expect(store.get("s1")?.cwd).toBe("/work/project");
	});
});

describe("background tasks", () => {
	const shell = { id: "b1", type: "shell", status: "running", description: "Run the tests", command: "npm test" };
	const subagent = { id: "a1", type: "subagent", status: "running", description: "Review", agent_type: "Explore" };

	/** Builds a `Stop` that reports the given tasks as in flight. */
	const stop = (...tasks: unknown[]) => event("Stop", { background_tasks: tasks });

	it("keeps running after the turn ends while a task it started is in flight", () => {
		const { store } = setup();
		expect(counts(store, [event("UserPromptSubmit"), stop(shell)])).toEqual({ running: 1, waiting: 0, idle: 0 });
		expect(store.get("s1")).toMatchObject({ state: "running", backgroundTasks: 1 });
	});

	it("is idle once the turn the finished task started ends with nothing in flight", () => {
		const { store } = setup();
		expect(counts(store, [event("UserPromptSubmit"), stop(shell), event("UserPromptSubmit"), stop()])).toEqual({
			running: 0,
			waiting: 0,
			idle: 1,
		});
		expect(store.get("s1")?.backgroundTasks).toBe(0);
	});

	it("keeps running for as long as any task is left", () => {
		const { store } = setup();
		expect(counts(store, [event("UserPromptSubmit"), stop(shell, subagent)])).toEqual({ running: 1, waiting: 0, idle: 0 });
		expect(counts(store, [event("UserPromptSubmit"), stop(shell)])).toEqual({ running: 1, waiting: 0, idle: 0 });
		expect(counts(store, [event("UserPromptSubmit"), stop()])).toEqual({ running: 0, waiting: 0, idle: 1 });
	});

	it("does not change state between the turn and the wait for its task, so nothing flickers", () => {
		const { clock, store } = setup();
		store.apply(event("UserPromptSubmit"));
		const listener = vi.fn();
		store.subscribe(listener);
		clock.now = 5_000;
		store.apply(stop(shell));
		expect(listener).not.toHaveBeenCalled();
		expect(store.get("s1")?.stateSince).toBe(1_000);
	});

	it("is idle after a Stop that lists no tasks, as Claude Code sent it before it reported them", () => {
		const { store } = setup();
		expect(counts(store, [event("UserPromptSubmit"), stop(shell), event("UserPromptSubmit"), event("Stop")])).toEqual({
			running: 0,
			waiting: 0,
			idle: 1,
		});
	});

	it("ignores a list of tasks that is not a list", () => {
		const { store } = setup();
		expect(counts(store, [event("UserPromptSubmit"), event("Stop", { background_tasks: "shell" })])).toEqual({
			running: 0,
			waiting: 0,
			idle: 1,
		});
	});

	it.each(["StopFailure", "Interrupt"])("forgets the tasks on %s, which does not say which are left", (name) => {
		const { store } = setup();
		expect(counts(store, [event("UserPromptSubmit"), stop(shell), event("UserPromptSubmit"), event(name)])).toEqual({
			running: 0,
			waiting: 0,
			idle: 1,
		});
	});

	it("forgets the tasks when the session is resumed, but not when it is compacted", () => {
		const { store } = setup();
		expect(counts(store, [event("UserPromptSubmit"), stop(shell), event("SessionStart", { source: "compact" })])).toEqual({
			running: 1,
			waiting: 0,
			idle: 0,
		});
		expect(counts(store, [event("SessionStart", { source: "resume" })])).toEqual({ running: 0, waiting: 0, idle: 1 });
	});

	it("keeps running through idle_prompt: nothing was typed, but the task is still in flight", () => {
		const { store } = setup();
		expect(
			counts(store, [event("UserPromptSubmit"), stop(shell), event("Notification", { notification_type: "idle_prompt" })]),
		).toEqual({ running: 1, waiting: 0, idle: 0 });
	});

	it("takes the tasks a SubagentStop lists as the latest word", () => {
		const { store } = setup();
		const inAgent = { agent_id: "agent-1" };
		expect(counts(store, [event("UserPromptSubmit"), stop(subagent)])).toEqual({ running: 1, waiting: 0, idle: 0 });
		// One that does not list them changes nothing.
		expect(counts(store, [event("SubagentStop", inAgent)])).toEqual({ running: 1, waiting: 0, idle: 0 });
		expect(counts(store, [event("SubagentStop", { ...inAgent, background_tasks: [] })])).toEqual({
			running: 0,
			waiting: 0,
			idle: 1,
		});
	});

	it("is left alone by a Stop that comes from a subagent", () => {
		const { store } = setup();
		expect(
			counts(store, [event("UserPromptSubmit"), stop(shell), event("Stop", { agent_id: "agent-1", background_tasks: [] })]),
		).toEqual({ running: 1, waiting: 0, idle: 0 });
	});

	it("waits on a background subagent's prompt, and runs again once it is answered", () => {
		const { store } = setup();
		const inAgent = { agent_id: "agent-1" };
		expect(
			counts(store, [event("UserPromptSubmit"), stop(subagent), event("PermissionRequest", { ...bash, ...inAgent })]),
		).toEqual({ running: 0, waiting: 1, idle: 0 });
		expect(counts(store, [event("PostToolUse", { ...bash, ...inAgent })])).toEqual({ running: 1, waiting: 0, idle: 0 });
	});

	it("counts each session's tasks on their own", () => {
		const { store } = setup();
		expect(
			counts(store, [
				event("UserPromptSubmit"),
				stop(shell),
				event("UserPromptSubmit", { session_id: "s2" }),
				event("Stop", { session_id: "s2", background_tasks: [] }),
			]),
		).toEqual({ running: 1, waiting: 0, idle: 1 });
	});
});

describe("scheduled wakeups", () => {
	const once = { id: "c1", schedule: "50 23 * * *", recurring: false, prompt: "check in", next_fire_at: 1_798_329_000_000 };
	const loop = { id: "c2", schedule: "*/5 * * * *", recurring: true, prompt: "check the build" };
	const shell = { id: "b1", type: "shell", status: "running", description: "Run the tests", command: "npm test" };

	/** Builds a `Stop` that reports the given wakeups as scheduled, and no background tasks. */
	const stop = (...wakeups: unknown[]) => event("Stop", { background_tasks: [], session_crons: wakeups });

	it("keeps running after the turn ends while a wakeup is scheduled", () => {
		const { store } = setup();
		expect(counts(store, [event("UserPromptSubmit"), stop(once)])).toEqual({ running: 1, waiting: 0, idle: 0 });
		expect(store.get("s1")).toMatchObject({ state: "running", backgroundTasks: 0, scheduledWakeups: 1 });
	});

	it("is idle once the turn the wakeup started ends with nothing scheduled", () => {
		const { store } = setup();
		expect(counts(store, [event("UserPromptSubmit"), stop(once), event("UserPromptSubmit"), stop()])).toEqual({
			running: 0,
			waiting: 0,
			idle: 1,
		});
		expect(store.get("s1")?.scheduledWakeups).toBe(0);
	});

	it("keeps running from one iteration of a recurring wakeup to the next", () => {
		const { store } = setup();
		expect(
			counts(store, [event("UserPromptSubmit"), stop(loop), event("UserPromptSubmit"), stop(loop), event("UserPromptSubmit")]),
		).toEqual({ running: 1, waiting: 0, idle: 0 });
		expect(counts(store, [stop(loop)])).toEqual({ running: 1, waiting: 0, idle: 0 });
	});

	it("keeps running until neither a wakeup nor a background task is left", () => {
		const { store } = setup();
		const both = event("Stop", { background_tasks: [shell], session_crons: [once] });
		expect(counts(store, [event("UserPromptSubmit"), both])).toEqual({ running: 1, waiting: 0, idle: 0 });
		expect(store.get("s1")).toMatchObject({ backgroundTasks: 1, scheduledWakeups: 1 });
		// The command finished; the wakeup is still due.
		expect(counts(store, [event("UserPromptSubmit"), stop(once)])).toEqual({ running: 1, waiting: 0, idle: 0 });
		// The wakeup fired, and the command it started is in flight.
		expect(counts(store, [event("UserPromptSubmit"), event("Stop", { background_tasks: [shell], session_crons: [] })])).toEqual({
			running: 1,
			waiting: 0,
			idle: 0,
		});
		expect(counts(store, [event("UserPromptSubmit"), stop()])).toEqual({ running: 0, waiting: 0, idle: 1 });
	});

	it("is idle after a Stop that lists no wakeups, as Claude Code sent it before it reported them", () => {
		const { store } = setup();
		expect(counts(store, [event("UserPromptSubmit"), stop(once), event("UserPromptSubmit"), event("Stop")])).toEqual({
			running: 0,
			waiting: 0,
			idle: 1,
		});
	});

	it("ignores a list of wakeups that is not a list", () => {
		const { store } = setup();
		expect(counts(store, [event("UserPromptSubmit"), event("Stop", { session_crons: { id: "c1" } })])).toEqual({
			running: 0,
			waiting: 0,
			idle: 1,
		});
	});

	it.each(["StopFailure", "Interrupt"])("forgets the wakeups on %s, which does not say which are left", (name) => {
		const { store } = setup();
		expect(counts(store, [event("UserPromptSubmit"), stop(once), event("UserPromptSubmit"), event(name)])).toEqual({
			running: 0,
			waiting: 0,
			idle: 1,
		});
	});

	it("forgets the wakeups when the session is resumed, but not when it is compacted", () => {
		const { store } = setup();
		expect(counts(store, [event("UserPromptSubmit"), stop(once), event("SessionStart", { source: "compact" })])).toEqual({
			running: 1,
			waiting: 0,
			idle: 0,
		});
		expect(counts(store, [event("SessionStart", { source: "resume" })])).toEqual({ running: 0, waiting: 0, idle: 1 });
	});

	it("keeps running through idle_prompt: nothing was typed, but the wakeup is still due", () => {
		const { store } = setup();
		expect(
			counts(store, [event("UserPromptSubmit"), stop(once), event("Notification", { notification_type: "idle_prompt" })]),
		).toEqual({ running: 1, waiting: 0, idle: 0 });
	});

	it("takes the wakeups a SubagentStop lists as the latest word", () => {
		const { store } = setup();
		const inAgent = { agent_id: "agent-1" };
		expect(counts(store, [event("UserPromptSubmit"), stop(once)])).toEqual({ running: 1, waiting: 0, idle: 0 });
		// One that does not list them changes nothing.
		expect(counts(store, [event("SubagentStop", inAgent)])).toEqual({ running: 1, waiting: 0, idle: 0 });
		expect(counts(store, [event("SubagentStop", { ...inAgent, session_crons: [] })])).toEqual({
			running: 0,
			waiting: 0,
			idle: 1,
		});
	});

	it("waits on a prompt while a wakeup is scheduled, and runs again once it is answered", () => {
		const { store } = setup();
		const inAgent = { agent_id: "agent-1" };
		expect(
			counts(store, [event("UserPromptSubmit"), stop(once), event("PermissionRequest", { ...bash, ...inAgent })]),
		).toEqual({ running: 0, waiting: 1, idle: 0 });
		expect(counts(store, [event("PostToolUse", { ...bash, ...inAgent })])).toEqual({ running: 1, waiting: 0, idle: 0 });
	});
});

describe("timing", () => {
	it("records when the session was last heard from and when its state changed", () => {
		const { clock, store } = setup();
		store.apply(event("UserPromptSubmit"));
		clock.now = 5_000;
		store.apply(event("PostToolUse", bash));
		expect(store.get("s1")).toMatchObject({ firstSeenAt: 1_000, lastEventAt: 5_000, stateSince: 1_000, state: "running" });

		clock.now = 9_000;
		store.apply(event("PermissionRequest", bash));
		expect(store.get("s1")).toMatchObject({ lastEventAt: 9_000, stateSince: 9_000, state: "waiting" });
	});

	it("finds the session that has been waiting the longest", () => {
		const { clock, store } = setup();
		expect(store.longestWaiting()).toBeUndefined();

		store.apply(event("PermissionRequest", { session_id: "late", ...bash }));
		clock.now = 2_000;
		store.apply(event("PermissionRequest", { session_id: "later", ...bash }));
		store.apply(event("UserPromptSubmit", { session_id: "busy" }));
		expect(store.longestWaiting()?.id).toBe("late");

		// Answering and being asked again puts a session at the back of the queue.
		clock.now = 3_000;
		store.apply(event("PostToolUse", { session_id: "late", ...bash }));
		store.apply(event("PermissionRequest", { session_id: "late", ...bash }));
		expect(store.longestWaiting()?.id).toBe("later");
	});
});

describe("subscriptions", () => {
	it("notifies with a snapshot when a session appears, changes state or disappears", () => {
		const { store } = setup();
		const seen: SessionSnapshot[] = [];
		store.subscribe((snapshot) => seen.push(snapshot));

		store.apply(event("SessionStart"));
		store.apply(event("UserPromptSubmit"));
		store.apply(event("SessionEnd"));

		expect(seen.map((snapshot) => snapshot.counts)).toEqual([
			{ running: 0, waiting: 0, idle: 1, unseen: 0, total: 1 },
			{ running: 1, waiting: 0, idle: 0, unseen: 0, total: 1 },
			{ running: 0, waiting: 0, idle: 0, unseen: 0, total: 0 },
		]);
	});

	it("does not notify when nothing visible changed", () => {
		const { store } = setup();
		store.apply(event("UserPromptSubmit"));
		const listener = vi.fn();
		store.subscribe(listener);

		store.apply(event("PostToolUse", bash));
		store.apply(event("PostToolBatch"));
		store.setProcess("s1", { pid: 42, startedAt: "Sat Dec 26 12:00:00 2026" });
		expect(listener).not.toHaveBeenCalled();
	});

	it("notifies when the working directory changes", () => {
		const { store } = setup();
		store.apply(event("UserPromptSubmit"));
		const listener = vi.fn();
		store.subscribe(listener);

		store.apply(event("PostToolUse", { ...bash, cwd: "/work/other" }));
		expect(listener).toHaveBeenCalledTimes(1);
		expect(store.get("s1")?.cwd).toBe("/work/other");
	});

	it("stops notifying after unsubscribing", () => {
		const { store } = setup();
		const listener = vi.fn();
		const unsubscribe = store.subscribe(listener);
		unsubscribe();

		store.apply(event("SessionStart"));
		expect(listener).not.toHaveBeenCalled();
	});

	it("keeps notifying the others when a subscriber throws", () => {
		const errors: unknown[] = [];
		const store = new SessionStore({ onListenerError: (error) => errors.push(error) });
		const listener = vi.fn();
		store.subscribe(() => {
			throw new Error("broken subscriber");
		});
		store.subscribe(listener);

		store.apply(event("SessionStart"));
		expect(listener).toHaveBeenCalledTimes(1);
		expect(errors).toHaveLength(1);
	});

	it("hands out snapshots that later changes do not affect", () => {
		const { store } = setup();
		store.apply(event("UserPromptSubmit"));
		const snapshot = store.snapshot();
		store.apply(event("Stop"));
		expect(snapshot.sessions[0].state).toBe("running");
		expect(snapshot.counts.running).toBe(1);
	});
});

describe("sessions reported by other agents", () => {
	const reported = { id: "ses_1", agent: "opencode", state: "running", cwd: "/work/project" } as const;

	it("holds a reported session next to Claude Code's", () => {
		const { store } = setup();
		store.apply(event("UserPromptSubmit"));

		expect(store.report(reported)).toBe("running");
		expect(store.snapshot().counts).toEqual({ running: 2, waiting: 0, idle: 0, unseen: 0, total: 2 });
		expect(store.get("ses_1")).toEqual({
			id: "ses_1",
			agent: "opencode",
			state: "running",
			cwd: "/work/project",
			firstSeenAt: 1_000,
			lastEventAt: 1_000,
			stateSince: 1_000,
			backgroundTasks: 0,
			scheduledWakeups: 0,
			process: undefined,
		});
		expect(store.get("s1")?.agent).toBe("claude");
	});

	it("follows the state it is told, and remembers since when", () => {
		const { clock, store } = setup();
		store.report(reported);

		clock.now = 2_000;
		expect(store.report({ ...reported, state: "waiting" })).toBe("waiting");
		clock.now = 3_000;
		store.report({ ...reported, state: "waiting" });

		expect(store.get("ses_1")).toMatchObject({ state: "waiting", firstSeenAt: 1_000, stateSince: 2_000, lastEventAt: 3_000 });
		expect(store.longestWaiting()?.id).toBe("ses_1");
	});

	it("notifies subscribers of a change, and only of a change", () => {
		const { store } = setup();
		const seen: string[] = [];
		store.subscribe(({ sessions }) => seen.push(sessions.map((session) => `${session.state} in ${session.cwd}`).join()));

		store.report(reported);
		store.report(reported);
		store.report({ ...reported, state: "waiting" });
		store.report({ ...reported, state: "waiting", cwd: "/work/elsewhere" });
		store.remove("ses_1");

		expect(seen).toEqual(["running in /work/project", "waiting in /work/project", "waiting in /work/elsewhere", ""]);
	});

	it("picks the session that has waited the longest, whichever agent it belongs to", () => {
		const { clock, store } = setup();
		store.report({ ...reported, state: "waiting" });
		clock.now = 2_000;
		store.apply(event("PermissionRequest", bash));

		expect(store.longestWaiting()?.id).toBe("ses_1");
		store.remove("ses_1");
		expect(store.longestWaiting()?.id).toBe("s1");
	});

	it("keeps the two kinds apart when an id is used by both", () => {
		const { store } = setup();
		store.report(reported);
		expect(store.apply(event("UserPromptSubmit", { session_id: "ses_1" }))).toBeUndefined();
		expect(store.apply(event("SessionEnd", { session_id: "ses_1" }))).toBeUndefined();
		expect(store.get("ses_1")).toMatchObject({ agent: "opencode", state: "running" });

		store.apply(event("UserPromptSubmit"));
		expect(store.report({ ...reported, id: "s1", state: "waiting" })).toBeUndefined();
		expect(store.get("s1")).toMatchObject({ agent: "claude", state: "running" });
	});
});

describe("replies nobody has looked at", () => {
	/** Builds a store that is told who is watching each session; a session that is not listed is not known about. */
	function watching(watched: Record<string, boolean> = { s1: false }) {
		const clock = { now: 1_000 };
		const store = new SessionStore({ now: () => clock.now, isWatched: (id) => watched[id] });
		return { clock, store, watched };
	}

	it("marks a session whose turn ends while nobody has it open", () => {
		const { clock, store } = watching();
		store.apply(event("UserPromptSubmit"));
		clock.now = 5_000;
		store.apply(event("Stop"));

		expect(store.get("s1")).toMatchObject({ state: "idle", unseenSince: 5_000 });
		expect(store.snapshot().counts).toEqual({ running: 0, waiting: 0, idle: 1, unseen: 1, total: 1 });
		expect(store.unseen().map((session) => session.id)).toEqual(["s1"]);
	});

	it("marks it when the turn ended on an error too", () => {
		const { store } = watching();
		store.apply(event("UserPromptSubmit"));
		store.apply(event("StopFailure"));
		expect(store.get("s1")?.unseenSince).toBe(1_000);
	});

	it("leaves a session alone that somebody has open, or that nothing is known about", () => {
		const { store } = watching({ open: true });
		for (const id of ["open", "unknown"]) {
			store.apply(event("UserPromptSubmit", { session_id: id }));
			store.apply(event("Stop", { session_id: id }));
		}

		expect(store.unseen()).toEqual([]);
		expect(store.snapshot().counts).toMatchObject({ idle: 2, unseen: 0 });
	});

	it("never marks a session when it is not told who is watching", () => {
		const { store } = setup();
		store.apply(event("UserPromptSubmit"));
		store.apply(event("Stop"));
		expect(store.get("s1")?.unseenSince).toBeUndefined();
	});

	it("marks a session it first hears of as its turn ends", () => {
		const { store } = watching();
		store.apply(event("Stop"));
		expect(store.get("s1")?.unseenSince).toBe(1_000);
	});

	it("clears the mark when the session is opened", () => {
		const { store } = watching();
		store.apply(event("UserPromptSubmit"));
		store.apply(event("Stop"));
		const listener = vi.fn();
		store.subscribe(listener);

		expect(store.markSeen("s1")).toBe(true);
		expect(store.get("s1")).toMatchObject({ state: "idle", unseenSince: undefined });
		expect(listener).toHaveBeenCalledTimes(1);
		expect(listener.mock.calls[0][0].counts).toMatchObject({ idle: 1, unseen: 0 });

		expect(store.markSeen("s1")).toBe(false);
		expect(store.markSeen("nobody")).toBe(false);
		expect(listener).toHaveBeenCalledTimes(1);
	});

	it("clears the mark when the session carries on", () => {
		const { store } = watching();
		store.apply(event("UserPromptSubmit"));
		store.apply(event("Stop"));
		store.apply(event("UserPromptSubmit"));
		expect(store.get("s1")).toMatchObject({ state: "running", unseenSince: undefined });
	});

	it("does not mark a session that was interrupted: somebody was there", () => {
		const { store } = watching();
		store.apply(event("UserPromptSubmit"));
		store.apply(event("Interrupt"));
		expect(store.get("s1")).toMatchObject({ state: "idle", unseenSince: undefined });

		store.apply(event("UserPromptSubmit"));
		store.apply(event("Stop"));
		store.apply(event("Interrupt"));
		expect(store.get("s1")?.unseenSince).toBeUndefined();
	});

	it("waits for the session to be idle: one with work left in the background is not marked yet", () => {
		const { clock, store } = watching();
		store.apply(event("UserPromptSubmit"));
		store.apply(event("Stop", { background_tasks: [{ id: "b1", type: "shell", status: "running" }] }));
		expect(store.get("s1")).toMatchObject({ state: "running", unseenSince: undefined });

		store.apply(event("UserPromptSubmit"));
		clock.now = 9_000;
		store.apply(event("Stop", { background_tasks: [] }));
		expect(store.get("s1")).toMatchObject({ state: "idle", unseenSince: 9_000 });
	});

	it("takes no notice of a subagent finishing", () => {
		const { store } = watching();
		store.apply(event("SessionStart"));
		store.apply(event("Stop", { agent_id: "agent-1" }));
		expect(store.get("s1")?.unseenSince).toBeUndefined();
	});

	it("keeps the mark from the turn's end, whatever else the session reports while idle", () => {
		const { clock, store } = watching();
		store.apply(event("UserPromptSubmit"));
		store.apply(event("Stop"));
		clock.now = 70_000;
		store.apply(event("Notification", { notification_type: "idle_prompt" }));
		expect(store.get("s1")?.unseenSince).toBe(1_000);
	});

	it("keeps the mark of a session that is restarted out of sight, and drops it when it is resumed in view", () => {
		const { store, watched } = watching();
		store.apply(event("UserPromptSubmit"));
		store.apply(event("Stop"));

		store.apply(event("SessionStart", { source: "resume" }));
		expect(store.get("s1")?.unseenSince).toBe(1_000);

		watched.s1 = true;
		store.apply(event("SessionStart", { source: "resume" }));
		expect(store.get("s1")?.unseenSince).toBeUndefined();
	});

	it("lists the sessions with the reply that has gone unseen the longest first", () => {
		const { clock, store } = watching({ a: false, b: false, c: false });
		for (const [id, at] of [["b", 3_000], ["a", 2_000], ["c", 4_000]] as const) {
			clock.now = at;
			store.apply(event("Stop", { session_id: id }));
		}

		expect(store.unseen().map((session) => session.id)).toEqual(["a", "b", "c"]);
		store.markSeen("a");
		expect(store.unseen().map((session) => session.id)).toEqual(["b", "c"]);
	});

	it("notifies when a session becomes unseen without changing state", () => {
		const { store } = watching();
		store.apply(event("SessionStart"));
		const listener = vi.fn();
		store.subscribe(listener);

		store.apply(event("Stop"));
		expect(listener).toHaveBeenCalledTimes(1);
		expect(listener.mock.calls[0][0].counts).toMatchObject({ idle: 1, unseen: 1 });
	});

	it("never marks a session another agent reported", () => {
		const { store } = watching({ ses_1: false });
		store.report({ id: "ses_1", agent: "opencode", state: "idle", cwd: "/work/project" });
		expect(store.unseen()).toEqual([]);
	});
});
