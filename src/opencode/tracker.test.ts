import { describe, expect, it } from "vitest";

import { type OpenCodeEvent, OpenCodeTracker } from "./tracker";

/** Builds an event. */
function event(type: string, data: Record<string, unknown> = {}): OpenCodeEvent {
	return { type, data: { sessionID: "ses_root", ...data } };
}

/** Builds a tracker that knows a session the user started in `/work/project`. */
function setup() {
	const tracker = new OpenCodeTracker();
	tracker.apply(event("session.created", { location: { directory: "/work/project" } }));
	return tracker;
}

/** Feeds events to a tracker and returns the busy sessions as `id:state`. */
function states(tracker: OpenCodeTracker, ...events: OpenCodeEvent[]): string[] {
	for (const each of events) {
		tracker.apply(each);
	}

	return tracker.sessions().map((session) => `${session.id}:${session.state}`);
}

const started = event("session.execution.started");
const asked = event("permission.asked", { id: "per_1", action: "bash", resources: ["npm test"] });
const replied = event("permission.replied", { requestID: "per_1", reply: "once" });
const child = { sessionID: "ses_child" };

describe("turns", () => {
	it("tracks nothing until a session does something", () => {
		expect(states(setup())).toEqual([]);
	});

	it("is running from the start of a turn to its end", () => {
		const tracker = setup();
		expect(tracker.sessions()).toEqual([]);
		expect(states(tracker, started)).toEqual(["ses_root:running"]);
		expect(tracker.sessions()[0].cwd).toBe("/work/project");
		expect(states(tracker, event("session.execution.succeeded"))).toEqual([]);
	});

	it.each(["failed", "interrupted"])("stops running when the turn is %s", (outcome) => {
		expect(states(setup(), started, event(`session.execution.${outcome}`, { reason: "user" }))).toEqual([]);
	});

	it("keeps sessions apart", () => {
		const tracker = setup();
		const other = { sessionID: "ses_other" };
		expect(states(tracker, started, event("session.execution.started", other))).toEqual([
			"ses_root:running",
			"ses_other:running",
		]);
		expect(states(tracker, event("session.execution.succeeded"))).toEqual(["ses_other:running"]);
	});

	it("follows a session that moves to another directory", () => {
		const tracker = setup();
		states(tracker, started, event("session.moved", { location: { directory: "/work/elsewhere" } }));
		expect(tracker.sessions()[0].cwd).toBe("/work/elsewhere");
	});

	it("forgets a session that is deleted", () => {
		const tracker = setup();
		expect(states(tracker, started, asked, event("session.deleted"))).toEqual([]);
		expect(tracker.knows("ses_root")).toBe(false);
	});

	it("ignores events it does not understand, and events that lack what they should carry", () => {
		expect(
			states(
				setup(),
				event("session.text.delta", { delta: "hello" }),
				{ type: "session.execution.started" },
				{ type: "permission.asked", data: { sessionID: "ses_root" } },
				{ type: "form.created", data: { form: "nonsense" } },
				{ type: "session.execution.started", data: "nonsense" },
			),
		).toEqual([]);
	});
});

describe("prompts", () => {
	it("is waiting from a permission prompt until the answer", () => {
		const tracker = setup();
		expect(states(tracker, started, asked)).toEqual(["ses_root:waiting"]);
		expect(states(tracker, replied)).toEqual(["ses_root:running"]);
	});

	it("is waiting from a form until it is answered or cancelled", () => {
		const tracker = setup();
		const form = event("form.created", { form: { id: "frm_1", sessionID: "ses_root", title: "Which one?" } });
		expect(states(tracker, started, form)).toEqual(["ses_root:waiting"]);
		expect(states(tracker, event("form.replied", { id: "frm_1", answer: {} }))).toEqual(["ses_root:running"]);
		expect(states(tracker, form, event("form.cancelled", { id: "frm_1" }))).toEqual(["ses_root:running"]);
	});

	it("keeps waiting while another prompt is open", () => {
		const tracker = setup();
		const second = event("permission.asked", { id: "per_2" });
		expect(states(tracker, started, asked, second, replied)).toEqual(["ses_root:waiting"]);
		expect(states(tracker, event("permission.replied", { requestID: "per_2" }))).toEqual(["ses_root:running"]);
	});

	it("does not confuse a permission and a form that share an id", () => {
		const tracker = setup();
		const form = event("form.created", { form: { id: "per_1", sessionID: "ses_root" } });
		expect(states(tracker, started, asked, form, replied)).toEqual(["ses_root:waiting"]);
	});

	it("is waiting on a prompt raised outside a turn", () => {
		const tracker = setup();
		expect(states(tracker, asked)).toEqual(["ses_root:waiting"]);
		expect(states(tracker, replied)).toEqual([]);
	});

	it("drops the prompts of a turn that ends, answered or not", () => {
		// OpenCode keeps listing a permission request after the turn that raised it was interrupted.
		expect(states(setup(), started, asked, event("session.execution.interrupted", { reason: "user" }))).toEqual([]);
	});

	it("is unmoved by an answer to a prompt it never saw", () => {
		expect(states(setup(), started, event("permission.replied", { requestID: "per_9" }))).toEqual(["ses_root:running"]);
	});
});

describe("subagents", () => {
	/** Builds a tracker that knows a session and a subagent session below it. */
	function family() {
		const tracker = setup();
		tracker.apply(event("session.created", { ...child, parentID: "ses_root", location: { directory: "/work/project" } }));
		return tracker;
	}

	it("counts a subagent's turn as its parent's", () => {
		const tracker = family();
		expect(states(tracker, started, event("session.execution.started", child))).toEqual(["ses_root:running"]);

		// A subagent can outlive the turn that started it; the work is not over until it is.
		expect(states(tracker, event("session.execution.succeeded"))).toEqual(["ses_root:running"]);
		expect(states(tracker, event("session.execution.succeeded", child))).toEqual([]);
	});

	it("shows the parent as waiting on a subagent's prompt", () => {
		const tracker = family();
		const childAsked = event("permission.asked", { ...child, id: "per_c" });
		const childStarted = event("session.execution.started", child);
		expect(states(tracker, started, childStarted, childAsked)).toEqual(["ses_root:waiting"]);
		expect(states(tracker, event("permission.replied", { ...child, requestID: "per_c" }))).toEqual(["ses_root:running"]);
	});

	it("keeps the parent's prompt when a subagent finishes", () => {
		const tracker = family();
		expect(states(tracker, started, asked, event("session.execution.started", child))).toEqual(["ses_root:waiting"]);
		expect(states(tracker, event("session.execution.succeeded", child))).toEqual(["ses_root:waiting"]);
	});

	it("follows subagents of subagents up to the session the user started", () => {
		const tracker = family();
		tracker.learn("ses_grandchild", { parentID: "ses_child" });
		const grandchildStarted = event("session.execution.started", { sessionID: "ses_grandchild" });
		expect(states(tracker, grandchildStarted)).toEqual(["ses_root:running"]);
		expect(tracker.sessions()[0].cwd).toBe("/work/project");
	});

	it("takes a session it knows nothing about for one the user started", () => {
		const tracker = new OpenCodeTracker();
		expect(states(tracker, event("session.execution.started", { sessionID: "ses_unknown" }))).toEqual(["ses_unknown:running"]);
		expect(tracker.sessions()[0].cwd).toBe("");
	});

	it("survives sessions that claim to be each other's parent", () => {
		const tracker = new OpenCodeTracker();
		tracker.learn("ses_a", { parentID: "ses_b" });
		tracker.learn("ses_b", { parentID: "ses_a" });
		expect(states(tracker, event("session.execution.started", { sessionID: "ses_a" }))).toEqual(["ses_a:running"]);
	});
});

describe("what has to be known first", () => {
	it("names the session an event can make busy", () => {
		expect(OpenCodeTracker.subjectOf(started)).toBe("ses_root");
		expect(OpenCodeTracker.subjectOf(asked)).toBe("ses_root");
		const form = { type: "form.created", data: { form: { id: "frm_1", sessionID: "ses_child" } } };
		expect(OpenCodeTracker.subjectOf(form)).toBe("ses_child");
	});

	it("names none for an event that cannot", () => {
		expect(OpenCodeTracker.subjectOf(replied)).toBeUndefined();
		expect(OpenCodeTracker.subjectOf(event("session.execution.succeeded"))).toBeUndefined();
		expect(OpenCodeTracker.subjectOf({ type: "session.execution.started" })).toBeUndefined();
	});

	it("forgets everything when reset", () => {
		const tracker = setup();
		states(tracker, started, asked);
		tracker.reset();
		expect(tracker.sessions()).toEqual([]);
		expect(tracker.knows("ses_root")).toBe(false);
	});
});
