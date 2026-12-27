import { describe, expect, it } from "vitest";

import { hasNews, listPullRequests, PullRequestNews, type Signals, signalsOf } from "./pull-requests";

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
		expect(signalsOf(row)).toEqual({ build: "passing", feedback: "1,2,3,4,5", head: "abc123", comments: 3 });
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

describe("PullRequestNews", () => {
	it("finds no news in pull requests it is told of for the first time", () => {
		const news = new PullRequestNews();
		expect(news.take(listed(pullRequest(1), pullRequest(2)))).toBe(0);
		expect(news.take(listed(pullRequest(1), pullRequest(2), pullRequest(3, { checks: "failing" })))).toBe(0);
	});

	it("counts the pull requests that differ from how they were first listed", () => {
		const news = new PullRequestNews();
		news.take(listed(pullRequest(1), pullRequest(2), pullRequest(3)));
		expect(news.take(listed(pullRequest(1, { checks: "failing" }), pullRequest(2), pullRequest(3, { comments: 4 })))).toBe(2);
	});

	it("counts a pull request once, however much about it changed", () => {
		const news = new PullRequestNews();
		news.take(listed(pullRequest(1)));
		expect(news.take(listed(pullRequest(1, { checks: "failing", comments: 9, headCommit: "def456" })))).toBe(1);
	});

	it("keeps counting a pull request until the user has looked, whatever is listed in between", () => {
		const news = new PullRequestNews();
		news.take(listed(pullRequest(1)));
		const changed = listed(pullRequest(1, { comments: 4 }));
		expect(news.take(changed)).toBe(1);
		expect(news.take(changed)).toBe(1);
		expect(news.take(listed(pullRequest(1, { comments: 5 })))).toBe(1);
	});

	it("stops counting a pull request that is again as it was last seen", () => {
		const news = new PullRequestNews();
		news.take(listed(pullRequest(1)));
		expect(news.take(listed(pullRequest(1, { checks: "pending" })))).toBe(1);
		expect(news.take(listed(pullRequest(1)))).toBe(0);
	});

	it("counts nothing once the user has looked, until something changes again", () => {
		const news = new PullRequestNews();
		news.take(listed(pullRequest(1), pullRequest(2)));
		const changed = listed(pullRequest(1, { comments: 4 }), pullRequest(2, { checks: "failing" }));
		expect(news.take(changed)).toBe(2);

		news.acknowledge(changed);
		expect(news.take(changed)).toBe(0);
		expect(news.take(listed(pullRequest(1, { comments: 5 }), pullRequest(2, { checks: "failing" })))).toBe(1);
	});

	it("remembers a pull request as it was listed, not the list it was given", () => {
		const news = new PullRequestNews();
		const signals = listed(pullRequest(1));
		news.take(signals);

		signals.get("github/acme/rockets/1")!.build = "failing";
		expect(news.take(signals)).toBe(1);

		news.acknowledge(signals);
		signals.get("github/acme/rockets/1")!.build = "passing";
		expect(news.take(signals)).toBe(1);
	});

	it("takes a signal it did not know quietly, and compares it from then on", () => {
		const news = new PullRequestNews();
		news.take(listed(pullRequest(1, { headCommit: null, comments: null })));
		expect(news.take(listed(pullRequest(1)))).toBe(0);
		expect(news.take(listed(pullRequest(1, { comments: 4 })))).toBe(1);
		expect(news.take(listed(pullRequest(1, { headCommit: "def456" })))).toBe(1);
	});

	it("keeps what it knew of a signal the list no longer states when the user looks", () => {
		const news = new PullRequestNews();
		news.take(listed(pullRequest(1)));
		news.acknowledge(listed(pullRequest(1, { comments: null })));
		expect(news.take(listed(pullRequest(1, { comments: null })))).toBe(0);
		expect(news.take(listed(pullRequest(1, { comments: 4 })))).toBe(1);
	});

	it("still knows a pull request that was not listed for a while", () => {
		const news = new PullRequestNews();
		news.take(listed(pullRequest(1)));
		expect(news.take(listed())).toBe(0);
		expect(news.take(listed(pullRequest(1, { checks: "failing" })))).toBe(1);
	});

	it("takes the user to have seen only what was listed when they looked", () => {
		const news = new PullRequestNews();
		news.take(listed(pullRequest(1), pullRequest(2)));
		news.acknowledge(listed(pullRequest(1, { comments: 4 })));
		expect(news.take(listed(pullRequest(1, { comments: 4 }), pullRequest(2, { comments: 4 })))).toBe(1);
	});

	it("forgets pull requests that are no longer listed once it remembers too many, and none that is listed", () => {
		const news = new PullRequestNews();
		const rows = (from: number, to: number, rest = {}): Record<string, unknown>[] =>
			Array.from({ length: to - from + 1 }, (_, index) => pullRequest(from + index, rest));

		news.take(listed(...rows(1, 512)));
		// One more than is remembered: the oldest that is not listed goes, and nothing else.
		news.take(listed(...rows(2, 513)));
		expect(news.take(listed(...rows(2, 513, { checks: "failing" })))).toBe(512);
		expect(news.take(listed(pullRequest(1, { checks: "failing" })))).toBe(0);

		// More than fit are listed: all of them are remembered all the same.
		const many = new PullRequestNews();
		many.take(listed(...rows(1, 600)));
		expect(many.take(listed(...rows(1, 600, { checks: "failing" })))).toBe(600);
	});
});
