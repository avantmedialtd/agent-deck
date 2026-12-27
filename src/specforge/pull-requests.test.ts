import { describe, expect, it } from "vitest";

import { countUpdated, hasNews, listPullRequests, parseBaseline, readBaselines, type Signals, signalsOf } from "./pull-requests";

/** Builds a pull request as SpecForge lists one. */
function pullRequest(id: number, rest: Record<string, unknown> = {}): Record<string, unknown> {
	return {
		id,
		repoFullName: "acme/rockets",
		url: `https://example.test/acme/rockets/pull/${id}`,
		title: "Secret plans",
		checks: "passing",
		review: { approvals: 0, changesRequested: 0, pending: 1 },
		unresolvedThreads: 0,
		openTasks: 0,
		headCommit: "abc123",
		commits: 2,
		comments: 3,
		...rest,
	};
}

/** Builds what `get_github_pull_requests` answers. */
function github(authored: unknown[], reviewRequested: unknown[] = [], status = "ok"): Record<string, unknown> {
	return { status, stale: false, withheld: 0, fetchedAtUnix: 1, authored, reviewRequested };
}

/** Builds what `get_bitbucket_pull_requests` answers. */
function bitbucket(pullRequests: unknown[], reviewRequested: unknown[] = [], status = "ok"): Record<string, unknown> {
	return { status, stale: false, reason: null, skippedWorkspaces: [], fetchedAtUnix: 1, pullRequests, reviewRequested };
}

/** Builds the signals of the listed pull requests from rows of GitHub's list. */
function listed(...rows: Record<string, unknown>[]): Map<string, Signals> {
	return listPullRequests(github(rows), undefined).signals;
}

describe("listPullRequests", () => {
	it("counts the user's own pull requests and those that await their review, at both providers", () => {
		const listing = listPullRequests(github([pullRequest(1), pullRequest(2)], [pullRequest(3)]), bitbucket([pullRequest(4)], [pullRequest(5)]));
		expect(listing.listed).toBe(true);
		expect(listing.open).toBe(5);
		expect([...listing.signals.keys()]).toEqual([
			"github/acme/rockets/1",
			"github/acme/rockets/2",
			"github/acme/rockets/3",
			"bitbucket/acme/rockets/4",
			"bitbucket/acme/rockets/5",
		]);
	});

	it("counts a pull request once that is the user's own and awaits their review too", () => {
		expect(listPullRequests(github([pullRequest(1)], [pullRequest(1), pullRequest(2)]), undefined).open).toBe(2);
	});

	it("tells apart the same number in two repositories, and the same repository at two providers", () => {
		const elsewhere = pullRequest(1, { repoFullName: "acme/launchpad" });
		expect(listPullRequests(github([pullRequest(1), elsewhere]), bitbucket([pullRequest(1)])).open).toBe(3);
	});

	it("takes a repository for the same one however its name is cased", () => {
		expect(listPullRequests(github([pullRequest(1)], [pullRequest(1, { repoFullName: "Acme/Rockets" })]), undefined).open).toBe(1);
	});

	it("names a pull request as SpecForge names its baseline: only the ASCII letters lowered", () => {
		const rows = [pullRequest(7, { repoFullName: "Acme/Rockets.JS" }), pullRequest(8, { repoFullName: "ÄCME/Ünit" })];
		expect([...listPullRequests(github(rows), bitbucket([pullRequest(9, { repoFullName: "Team/Repo" })])).signals.keys()]).toEqual([
			"github/acme/rockets.js/7",
			"github/Äcme/Ünit/8",
			"bitbucket/team/repo/9",
		]);
	});

	it("counts a row that does not say which pull request it is, and never compares it", () => {
		const rows = [
			{ id: 1 },
			{ id: 1 },
			pullRequest(0),
			pullRequest(1.5),
			pullRequest(2, { repoFullName: "rockets" }),
			pullRequest(3, { repoFullName: 7 }),
			pullRequest(4, { url: "" }),
		];
		const listing = listPullRequests(github(rows), undefined);
		expect(listing.open).toBe(7);
		expect(listing.signals.size).toBe(0);
	});

	it.each([["disabled"], ["signedOut"], ["error"], [undefined]])("counts nothing for a provider whose list is %s", (status) => {
		const listing = listPullRequests({ ...github([pullRequest(1)]), status }, { ...bitbucket([pullRequest(2)]), status });
		expect(listing).toEqual({ listed: false, open: 0, signals: new Map() });
	});

	it("has a list when one provider has, and counts that one alone", () => {
		const listing = listPullRequests(github([pullRequest(1)], [], "disabled"), bitbucket([pullRequest(2)]));
		expect(listing.listed).toBe(true);
		expect(listing.open).toBe(1);
	});

	it("has a list, of nothing, when a provider lists no pull request", () => {
		expect(listPullRequests(github([]), undefined)).toEqual({ listed: true, open: 0, signals: new Map() });
	});

	it.each([[undefined], [null], ["nonsense"], [[1, 2]], [{ status: "ok", authored: "many", reviewRequested: 3 }]])(
		"survives an answer that is not a list of pull requests (%j)",
		(answer) => {
			expect(listPullRequests(answer, answer).open).toBe(0);
		},
	);
});

describe("signalsOf", () => {
	it("reads the build, the feedback, the head and the number of comments", () => {
		const row = pullRequest(1, { review: { approvals: 1, changesRequested: 2, pending: 3 }, unresolvedThreads: 4, openTasks: 5, headCommit: "ABC123" });
		expect(signalsOf(row)).toEqual({ build: "passing", feedback: "1,2,3,4,5", head: "ABC123", comments: 3 });
	});

	it("reads them as SpecForge writes the baseline of the same pull request", () => {
		// What `updateSignals` in SpecForge makes of this row.
		const row = pullRequest(1, { review: { approvals: 1, changesRequested: 2, pending: 3 }, unresolvedThreads: 4, openTasks: 5 });
		expect(parseBaseline("passing:1,2,3,4,5:abc123:2:3")).toEqual(signalsOf(row));
		expect(parseBaseline("none:0,0,0,0,0:::")).toEqual(signalsOf({ id: 1 }));
	});

	it("takes a pull request without checks, or with a state nobody has heard of, to have no build", () => {
		expect(signalsOf(pullRequest(1, { checks: null })).build).toBe("none");
		expect(signalsOf(pullRequest(1, { checks: "exploded" })).build).toBe("none");
		expect(signalsOf(pullRequest(1, { checks: 3 })).build).toBe("none");
	});

	it("does not know a head that is not a commit, nor a number of comments that is not a count", () => {
		expect(signalsOf(pullRequest(1, { headCommit: null, comments: null }))).toEqual({ build: "passing", feedback: "0,0,1,0,0" });
		expect(signalsOf(pullRequest(1, { headCommit: "main", comments: -1 })).head).toBeUndefined();
		expect(signalsOf(pullRequest(1, { headCommit: "", comments: 1.5 })).comments).toBeUndefined();
	});

	it("reads feedback nobody gave as none", () => {
		expect(signalsOf({ id: 1 }).feedback).toBe("0,0,0,0,0");
	});
});

describe("hasNews", () => {
	const before: Signals = { build: "passing", feedback: "0,0,1,0,0", head: "abc123", comments: 3 };

	it("has none for a pull request that is as it was", () => {
		expect(hasNews(before, { ...before })).toBe(false);
	});

	it.each<[string, Partial<Signals>]>([
		["its build changed state", { build: "failing" }],
		["the feedback on it changed", { feedback: "1,0,0,0,0" }],
		["its head moved", { head: "def456" }],
		["it was commented on", { comments: 4 }],
		["a comment on it was deleted", { comments: 2 }],
	])("has news when %s", (_, change) => {
		expect(hasNews(before, { ...before, ...change })).toBe(true);
	});

	it("does not compare a signal that either side does not know", () => {
		expect(hasNews({ build: "passing" }, before)).toBe(false);
		expect(hasNews(before, { build: "passing" })).toBe(false);
	});
});

describe("parseBaseline", () => {
	it("reads the build, the feedback, the head and the number of comments", () => {
		expect(parseBaseline("failing:1,0,2,3,4:8D2AE6c0:5:12")).toEqual({ build: "failing", feedback: "1,0,2,3,4", head: "8D2AE6c0", comments: 12 });
	});

	it("reads a baseline from before the head and the counts were kept", () => {
		expect(parseBaseline("pending:0,0,0,0,0")).toEqual({ build: "pending", feedback: "0,0,0,0,0" });
	});

	it("does not know what the baseline leaves empty", () => {
		expect(parseBaseline("none:0,0,1,0,0:::")).toEqual({ build: "none", feedback: "0,0,1,0,0" });
		expect(parseBaseline("passing::abc123:3:")).toEqual({ build: "passing", head: "abc123" });
		expect(parseBaseline("passing::::4")).toEqual({ build: "passing", comments: 4 });
		expect(parseBaseline("passing:")).toEqual({ build: "passing" });
	});

	it("knows a count of zero", () => {
		expect(parseBaseline("none:0,0,0,0,0:abc:0:0")?.comments).toBe(0);
	});

	it.each([
		[""],
		["passing"],
		["exploded:0,0,0,0,0"],
		["passing:0,0,0,0"],
		["passing:0,0,0,0,0,0"],
		["passing:0,0,0,0,0:main:1:2"],
		["passing:0,0,0,0,0:abc:1"],
		["passing:0,0,0,0,0:abc:1:2:3"],
		["passing:0,0,0,0,0:abc:-1:2"],
		[" passing:0,0,0,0,0"],
		["passing:0,0,0,0,0\n"],
		[undefined],
		[null],
		[7],
		[["passing:0,0,0,0,0"]],
	])("reads nothing from what is not a baseline (%j)", (value) => {
		expect(parseBaseline(value)).toBeUndefined();
	});
});

describe("readBaselines", () => {
	it("reads each pair of a key and a baseline", () => {
		const baselines = readBaselines([
			["github/acme/rockets/1", "passing:0,0,1,0,0:abc123:2:3"],
			["bitbucket/acme/rockets/2", "none:0,0,0,0,0"],
		]);
		expect(baselines).toEqual(
			new Map<string, Signals>([
				["github/acme/rockets/1", { build: "passing", feedback: "0,0,1,0,0", head: "abc123", comments: 3 }],
				["bitbucket/acme/rockets/2", { build: "none", feedback: "0,0,0,0,0" }],
			]),
		);
	});

	it("reads an empty list as no baselines, which is not the same as none being told", () => {
		expect(readBaselines([])).toEqual(new Map());
	});

	it("leaves out a pair that is not a key and a baseline, and keeps the rest", () => {
		const baselines = readBaselines([
			["github/acme/rockets/1", "junk"],
			[2, "passing:0,0,0,0,0"],
			["github/acme/rockets/3"],
			"github/acme/rockets/4",
			null,
			{ key: "github/acme/rockets/5", baseline: "passing:0,0,0,0,0" },
			["github/acme/rockets/6", "passing:0,0,0,0,0"],
		]);
		expect([...baselines!.keys()]).toEqual(["github/acme/rockets/6"]);
	});

	it("takes the last baseline of a key that is listed twice", () => {
		const baselines = readBaselines([
			["github/acme/rockets/1", "passing:0,0,0,0,0"],
			["github/acme/rockets/1", "failing:0,0,0,0,0"],
		]);
		expect(baselines!.get("github/acme/rockets/1")!.build).toBe("failing");
	});

	it.each([[undefined], [null], ["nonsense"], [7], [{}], [{ "github/acme/rockets/1": "passing:0,0,0,0,0" }]])(
		"is told nothing by an answer that is not a list (%j)",
		(answer) => {
			expect(readBaselines(answer)).toBeUndefined();
		},
	);
});

describe("countUpdated", () => {
	/** The baselines SpecForge would hold after showing these rows. */
	const seen = (...rows: Record<string, unknown>[]): Map<string, Signals> => new Map(listed(...rows));

	it("counts none while every pull request is as it was last seen", () => {
		expect(countUpdated(listed(pullRequest(1), pullRequest(2)), seen(pullRequest(1), pullRequest(2)))).toBe(0);
	});

	it("counts the pull requests that differ from their baseline", () => {
		const now = listed(pullRequest(1, { checks: "failing" }), pullRequest(2), pullRequest(3, { comments: 4 }));
		expect(countUpdated(now, seen(pullRequest(1), pullRequest(2), pullRequest(3)))).toBe(2);
	});

	it("counts a pull request once, however much about it changed", () => {
		const now = listed(pullRequest(1, { checks: "failing", comments: 9, headCommit: "def456" }));
		expect(countUpdated(now, seen(pullRequest(1)))).toBe(1);
	});

	it("does not count a pull request SpecForge has no baseline for: it has not shown it yet", () => {
		expect(countUpdated(listed(pullRequest(1), pullRequest(2, { checks: "failing" })), seen(pullRequest(1)))).toBe(0);
		expect(countUpdated(listed(pullRequest(1)), new Map())).toBe(0);
	});

	it("counts nothing for a baseline of a pull request that is no longer listed", () => {
		expect(countUpdated(listed(pullRequest(1)), seen(pullRequest(1), pullRequest(2)))).toBe(0);
		expect(countUpdated(listed(), seen(pullRequest(1)))).toBe(0);
	});

	it("does not compare what the baseline does not know: SpecForge takes it quietly", () => {
		// As stored before the head and the counts were kept, or by a view that had read them more recently.
		const before = new Map<string, Signals>([["github/acme/rockets/1", parseBaseline("passing:0,0,1,0,0")!]]);
		expect(countUpdated(listed(pullRequest(1, { headCommit: "def456", comments: 9 })), before)).toBe(0);
		expect(countUpdated(listed(pullRequest(1, { headCommit: "def456", checks: "failing" })), before)).toBe(1);
	});

	it("tells a head apart by its letters as they are, like SpecForge", () => {
		const before = new Map<string, Signals>([["github/acme/rockets/1", parseBaseline("passing:0,0,1,0,0:ABC123:2:3")!]]);
		expect(countUpdated(listed(pullRequest(1, { headCommit: "ABC123" })), before)).toBe(0);
		expect(countUpdated(listed(pullRequest(1, { headCommit: "abc123" })), before)).toBe(1);
	});

	it("finds the baseline of a repository whose name is cased otherwise in the list", () => {
		const before = new Map<string, Signals>([["github/acme/rockets/1", parseBaseline("failing:0,0,1,0,0:abc123:2:3")!]]);
		expect(countUpdated(listed(pullRequest(1, { repoFullName: "Acme/Rockets" })), before)).toBe(1);
	});
});
