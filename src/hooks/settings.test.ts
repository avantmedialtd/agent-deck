import { describe, expect, it } from "vitest";

import {
	desiredHooks,
	hookCommand,
	hookUrl,
	isOwnHandler,
	mergeHooks,
	unmergeHooks,
	type HookTarget,
	type Settings,
} from "./settings";

const target: HookTarget = {
	host: "127.0.0.1",
	port: 47800,
	path: "/uk.avantmedia.claude-agents/event",
	pidHeader: "x-claude-pid",
};

const url = "http://127.0.0.1:47800/uk.avantmedia.claude-agents/event";

/** One of our hook handlers, as installed. */
const own = { type: "command", command: hookCommand(target), timeout: 2 };

/** A hook handler of ours in the HTTP form, which is still recognised so that it can be cleaned up. */
const ownHttp = { type: "http", url, timeout: 1 };

/** Settings as a user might have them: other settings, and hooks of their own on events we also use. */
function existingSettings(): Settings {
	return {
		model: "opus",
		permissions: { allow: ["Bash(npm test:*)"], deny: [] },
		hooks: {
			PreToolUse: [{ matcher: "Bash", hooks: [{ type: "command", command: "~/bin/check-command.sh" }] }],
			Stop: [{ hooks: [{ type: "command", command: "afplay /System/Library/Sounds/Glass.aiff" }] }],
			Notification: [
				{ matcher: "permission_prompt", hooks: [{ type: "http", url: "http://127.0.0.1:9000/notify", timeout: 5 }] },
			],
		},
		env: { FOO: "bar" },
	};
}

/** Lists every hook handler in settings, by event. */
function handlers(settings: Settings): [event: string, handler: Record<string, unknown>][] {
	const hooks = (settings.hooks ?? {}) as Record<string, { hooks: Record<string, unknown>[] }[]>;
	return Object.entries(hooks).flatMap(([event, groups]) =>
		groups.flatMap((group) => group.hooks.map((handler): [string, Record<string, unknown>] => [event, handler])),
	);
}

describe("desiredHooks", () => {
	const desired = desiredHooks(target);

	it("reports every event the state machine needs", () => {
		expect(Object.keys(desired).sort()).toEqual(
			[
				"Elicitation",
				"ElicitationResult",
				"Interrupt",
				"Notification",
				"PermissionRequest",
				"PostToolBatch",
				"PostToolUse",
				"PostToolUseFailure",
				"PreToolUse",
				"SessionEnd",
				"SessionStart",
				"Stop",
				"StopFailure",
				"SubagentStop",
				"UserPromptSubmit",
			].sort(),
		);
	});

	it("uses the same short-lived command for every event", () => {
		for (const group of Object.values(desired)) {
			expect(group.hooks).toEqual([{ type: "command", command: hookCommand(target), timeout: 2 }]);
		}
	});

	it("limits PreToolUse to the tools that ask the user something", () => {
		expect(desired.PreToolUse.matcher).toBe("AskUserQuestion|ExitPlanMode");
		expect(desired.PostToolUse).not.toHaveProperty("matcher");
	});
});

describe("hookCommand", () => {
	const command = hookCommand(target);

	it("posts the payload from standard input to the hook server, with the pid of Claude Code", () => {
		expect(command).toContain(`--data-binary @- ${url}`);
		expect(command).toContain(`-H 'Content-Type: application/json'`);
		expect(command).toContain(`-H "x-claude-pid: $PPID"`);
	});

	it("ignores curl configuration and proxies, so that payloads cannot leave the machine", () => {
		expect(command.startsWith("/usr/bin/curl -q --noproxy '*' ")).toBe(true);
	});

	it("cannot hold Claude Code up for long", () => {
		expect(command).toContain("-m 1 ");
		expect(command).toContain("--connect-timeout 0.5 ");
	});

	it("stays silent and succeeds even when nothing is listening", () => {
		expect(command).toMatch(/ -s -o \/dev\/null /);
		expect(command).toMatch(/>\/dev\/null 2>&1 \|\| true$/);
	});

	it("builds the URL from the target", () => {
		expect(hookUrl({ ...target, port: 5000 })).toBe("http://127.0.0.1:5000/uk.avantmedia.claude-agents/event");
		expect(hookCommand({ ...target, port: 5000 })).toContain("http://127.0.0.1:5000/uk.avantmedia.claude-agents/event ");
	});
});

describe("mergeHooks", () => {
	it("adds the hooks to empty settings", () => {
		const merged = mergeHooks({}, target);
		expect(merged).toEqual({
			hooks: Object.fromEntries(Object.entries(desiredHooks(target)).map(([event, group]) => [event, [group]])),
		});
	});

	it("preserves every existing setting and hook", () => {
		const original = existingSettings();
		const merged = mergeHooks(original, target);

		const { hooks: _hooks, ...otherSettings } = merged;
		const { hooks: _originalHooks, ...originalOtherSettings } = original;
		expect(otherSettings).toEqual(originalOtherSettings);
		expect(Object.keys(merged)).toEqual(Object.keys(original));

		const mergedHooks = merged.hooks as Record<string, unknown[]>;
		const originalHooks = original.hooks as Record<string, unknown[]>;
		for (const [event, groups] of Object.entries(originalHooks)) {
			expect(mergedHooks[event].slice(0, groups.length)).toEqual(groups);
			expect(mergedHooks[event]).toHaveLength(groups.length + 1);
		}
	});

	it("does not modify its input", () => {
		const original = existingSettings();
		mergeHooks(original, target);
		expect(original).toEqual(existingSettings());
	});

	it("is idempotent: merging again returns the very same object", () => {
		const once = mergeHooks(existingSettings(), target);
		expect(mergeHooks(once, target)).toBe(once);
		expect(handlers(once).filter(([, handler]) => isOwnHandler(handler, target))).toHaveLength(15);
	});

	it("replaces entries of an earlier install instead of adding to them", () => {
		const old = mergeHooks(existingSettings(), { ...target, port: 5000 });
		const merged = mergeHooks(old, target);

		const own = handlers(merged).filter(([, handler]) => isOwnHandler(handler, target));
		expect(own).toHaveLength(15);
		expect(JSON.stringify(merged)).not.toContain(":5000/");
		expect(mergeHooks(merged, target)).toBe(merged);
	});

	it("removes entries for events that are no longer hooked, and entries in an older form", () => {
		const stale: Settings = {
			hooks: { PreCompact: [{ hooks: [own] }], Stop: [{ hooks: [ownHttp] }] },
		};
		const merged = mergeHooks(stale, target);
		expect(merged.hooks).not.toHaveProperty("PreCompact");
		expect((merged.hooks as Record<string, unknown[]>).Stop).toEqual([desiredHooks(target).Stop]);
	});

	it("refuses to edit hooks that are not in the documented shape", () => {
		expect(() => mergeHooks({ hooks: [] }, target)).toThrow(/not an object/);
		expect(() => mergeHooks({ hooks: { Stop: "afplay" } }, target)).toThrow(/hooks\.Stop/);
	});
});

describe("unmergeHooks", () => {
	it("restores the settings exactly as they were before merging", () => {
		const original = existingSettings();
		expect(unmergeHooks(mergeHooks(original, target), target)).toEqual(original);
		expect(JSON.stringify(unmergeHooks(mergeHooks(original, target), target))).toBe(JSON.stringify(original));
	});

	it("removes the hooks object when nothing else is in it", () => {
		const merged = mergeHooks({ model: "opus" }, target);
		expect(unmergeHooks(merged, target)).toEqual({ model: "opus" });
	});

	it("keeps a hooks object that was empty to begin with", () => {
		const settings: Settings = { hooks: {} };
		expect(unmergeHooks(settings, target)).toBe(settings);
	});

	it("returns the very same object when there is nothing to remove", () => {
		const original = existingSettings();
		expect(unmergeHooks(original, target)).toBe(original);
		expect(unmergeHooks({}, target)).toEqual({});
	});

	it("removes only our handler from a group that also holds others", () => {
		const other = { type: "command", command: "say done" };
		const settings: Settings = {
			hooks: { Stop: [{ hooks: [other, own] }] },
		};
		expect(unmergeHooks(settings, target)).toEqual({ hooks: { Stop: [{ hooks: [other] }] } });
	});

	it("leaves groups that were already empty, and values it does not understand", () => {
		const settings: Settings = {
			hooks: {
				Stop: [{ hooks: [] }, { hooks: [own] }, "unexpected"],
				PreToolUse: [{ matcher: "Bash" }],
			},
		};
		expect(unmergeHooks(settings, target)).toEqual({
			hooks: { Stop: [{ hooks: [] }, "unexpected"], PreToolUse: [{ matcher: "Bash" }] },
		});
	});

	it("removes entries installed for another port", () => {
		const merged = mergeHooks(existingSettings(), { ...target, port: 5000 });
		expect(unmergeHooks(merged, target)).toEqual(existingSettings());
	});
});

describe("isOwnHandler", () => {
	it("recognises our command hooks, and HTTP hooks that post to our URL", () => {
		expect(isOwnHandler(own, target)).toBe(true);
		expect(isOwnHandler(ownHttp, target)).toBe(true);
		expect(isOwnHandler({ type: "command", command: `curl -s ${url} || true` }, target)).toBe(true);
	});

	it("does not claim other people's hooks", () => {
		expect(isOwnHandler({ type: "http", url: "http://127.0.0.1:47800/other" }, target)).toBe(false);
		expect(isOwnHandler({ type: "http", url: `${url}s` }, target)).toBe(false);
		expect(isOwnHandler({ type: "http", url: "http://example.com/uk.avantmedia.claude-agents/event" }, target)).toBe(false);
		expect(isOwnHandler({ type: "command", command: "echo uk.avantmedia.claude-agents" }, target)).toBe(false);
		expect(isOwnHandler({ type: "prompt", prompt: url }, target)).toBe(false);
		expect(isOwnHandler("http", target)).toBe(false);
		expect(isOwnHandler(null, target)).toBe(false);
	});
});
