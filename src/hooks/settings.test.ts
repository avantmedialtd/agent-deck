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
	socketHomePath: "Library/Application Support/uk.avantmedia.agent-deck/hook.sock",
	path: "/uk.avantmedia.agent-deck/event",
	formerPaths: ["/uk.avantmedia.claude-agents/event"],
	pidHeader: "x-claude-pid",
};

const url = "http://localhost/uk.avantmedia.agent-deck/event";

/** URL the first version posted to: a TCP port, and the plugin's former name. */
const legacyUrl = "http://127.0.0.1:47800/uk.avantmedia.claude-agents/event";

/** One of our hook handlers, as installed. */
const own = { type: "command", command: hookCommand(target), timeout: 2 };

/** Hook handlers as earlier versions installed them, which are still recognised so that they get replaced. */
const legacyCommand = { type: "command", command: `/usr/bin/curl -s --data-binary @- ${legacyUrl} || true`, timeout: 2 };
const legacyHttp = { type: "http", url: legacyUrl, timeout: 1 };

/** The hook exactly as installed under the plugin's former name, over the socket. */
const formerNameCommand = {
	type: "command",
	command:
		`/usr/bin/curl -q --noproxy '*' -s -o /dev/null -m 1 --connect-timeout 0.5 ` +
		`--unix-socket "$HOME/Library/Application Support/uk.avantmedia.claude-agents/hook.sock" ` +
		`-H 'Content-Type: application/json' -H 'Expect:' -H "x-claude-pid: $PPID" --data-binary @- ` +
		`http://localhost/uk.avantmedia.claude-agents/event >/dev/null 2>&1 || true`,
	timeout: 2,
};

/** Settings holding an earlier version's hooks next to the user's own. */
function legacySettings(): Settings {
	const settings = existingSettings();
	const hooks = settings.hooks as Record<string, unknown[]>;
	hooks.Stop.push({ hooks: [legacyCommand] });
	hooks.SessionEnd = [{ hooks: [legacyHttp] }];
	hooks.Interrupt = [{ hooks: [formerNameCommand] }];
	return settings;
}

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

	it("talks to the plugin's socket in the user's home directory, not to a port", () => {
		expect(command).toContain(
			` --unix-socket "$HOME/Library/Application Support/uk.avantmedia.agent-deck/hook.sock" `,
		);
		expect(hookUrl(target)).toBe(url);
		expect(command).not.toMatch(/127\.0\.0\.1|:\d{2,5}\//);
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

	it("replaces entries of an earlier version instead of adding to them", () => {
		const merged = mergeHooks(legacySettings(), target);

		const ours = handlers(merged).filter(([, handler]) => isOwnHandler(handler, target));
		expect(ours).toHaveLength(15);
		expect(JSON.stringify(merged)).not.toContain("127.0.0.1:47800");
		expect(JSON.stringify(merged)).not.toContain("claude-agents");
		expect(mergeHooks(merged, target)).toBe(merged);
		expect(unmergeHooks(merged, target)).toEqual(existingSettings());
	});

	it("removes entries for events that are no longer hooked, and entries in an older form", () => {
		const stale: Settings = {
			hooks: { PreCompact: [{ hooks: [own] }], Stop: [{ hooks: [legacyHttp] }] },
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

	it("removes entries installed by an earlier version", () => {
		expect(unmergeHooks(legacySettings(), target)).toEqual(existingSettings());
	});
});

describe("isOwnHandler", () => {
	it("recognises our command hooks, and those of earlier versions", () => {
		expect(isOwnHandler(own, target)).toBe(true);
		expect(isOwnHandler(legacyCommand, target)).toBe(true);
		expect(isOwnHandler(legacyHttp, target)).toBe(true);
		expect(isOwnHandler(formerNameCommand, target)).toBe(true);
		expect(isOwnHandler({ type: "http", url: "http://127.0.0.1:47800/uk.avantmedia.agent-deck/event" }, target)).toBe(true);
		expect(isOwnHandler(formerNameCommand, { ...target, formerPaths: undefined })).toBe(false);
		expect(isOwnHandler({ type: "command", command: `curl -s ${url} || true` }, target)).toBe(true);
	});

	it("does not claim other people's hooks", () => {
		expect(isOwnHandler({ type: "http", url: "http://127.0.0.1:47800/other" }, target)).toBe(false);
		expect(isOwnHandler({ type: "http", url: `${url}s` }, target)).toBe(false);
		expect(isOwnHandler({ type: "http", url: "http://example.com/uk.avantmedia.agent-deck/event" }, target)).toBe(false);
		expect(isOwnHandler({ type: "command", command: "echo uk.avantmedia.agent-deck" }, target)).toBe(false);
		expect(isOwnHandler({ type: "prompt", prompt: url }, target)).toBe(false);
		expect(isOwnHandler("http", target)).toBe(false);
		expect(isOwnHandler(null, target)).toBe(false);
	});
});
