import { describe, expect, it } from "vitest";

import { waitingOn } from "./waiting";

/** Builds a pull request as SpecForge lists one. */
function pullRequest(options: { changesRequested?: number; checks?: string } = {}): Record<string, unknown> {
	return {
		id: 7,
		title: "Secret plans",
		draft: false,
		checks: options.checks ?? "passing",
		review: { approvals: 0, changesRequested: options.changesRequested ?? 0, pending: 0 },
	};
}

/** Builds what `get_github_pull_requests` answers. */
function github(authored: unknown[], reviewRequested: unknown[], status = "ok", stale = false): Record<string, unknown> {
	return { status, stale, withheld: 0, fetchedAtUnix: 1, authored, reviewRequested };
}

/** Builds what `get_bitbucket_pull_requests` answers. */
function bitbucket(pullRequests: unknown[], reviewRequested: unknown[], status = "ok"): Record<string, unknown> {
	return { status, stale: false, reason: null, skippedWorkspaces: [], fetchedAtUnix: 1, pullRequests, reviewRequested };
}

const NOTHING = { reviewRequested: 0, changesRequested: 0, failingChecks: 0 };

describe("waitingOn", () => {
	it("counts every pull request that awaits the user's review, whatever its state", () => {
		const answer = github([], [pullRequest(), pullRequest({ checks: "failing" }), pullRequest({ changesRequested: 1 })]);
		expect(waitingOn(answer, undefined)).toEqual({ ...NOTHING, reviewRequested: 3 });
	});

	it("counts the user's own pull requests with changes requested or with failing checks, and no others", () => {
		const answer = github(
			[
				pullRequest(),
				pullRequest({ checks: "pending" }),
				pullRequest({ changesRequested: 2 }),
				pullRequest({ checks: "failing" }),
				pullRequest({ checks: "failing" }),
			],
			[],
		);
		expect(waitingOn(answer, undefined)).toEqual({ reviewRequested: 0, changesRequested: 1, failingChecks: 2 });
	});

	it("counts a pull request with changes requested and failing checks once, under the changes", () => {
		const answer = github([pullRequest({ changesRequested: 1, checks: "failing" })], []);
		expect(waitingOn(answer, undefined)).toEqual({ ...NOTHING, changesRequested: 1 });
	});

	it("adds up both providers, reading the user's own pull requests from the list each names its own way", () => {
		const fromGithub = github([pullRequest({ checks: "failing" })], [pullRequest()]);
		const fromBitbucket = bitbucket([pullRequest({ changesRequested: 1 }), pullRequest()], [pullRequest(), pullRequest()]);
		expect(waitingOn(fromGithub, fromBitbucket)).toEqual({ reviewRequested: 3, changesRequested: 1, failingChecks: 1 });

		// Each list is only read where it belongs.
		expect(waitingOn(bitbucket([pullRequest({ checks: "failing" })], []), github([pullRequest({ checks: "failing" })], []))).toEqual(
			NOTHING,
		);
	});

	it.each(["disabled", "unauthenticated", "unavailable"])("takes nothing from a provider that is %s", (status) => {
		const rows = [pullRequest({ checks: "failing" })];
		expect(waitingOn(github(rows, rows, status), bitbucket(rows, rows, status))).toEqual(NOTHING);
	});

	it("counts a list kept from an earlier refresh as it is", () => {
		expect(waitingOn(github([], [pullRequest()], "ok", true), undefined)).toEqual({ ...NOTHING, reviewRequested: 1 });
	});

	it("counts a pull request without a review summary or checks as not waiting", () => {
		expect(waitingOn(github([{ id: 1 }, { id: 2, review: null, checks: null }], []), undefined)).toEqual(NOTHING);
	});

	it.each([undefined, null, 4, "ok", [], { status: "ok" }, { status: "ok", authored: "many", reviewRequested: 3 }])(
		"takes nothing from an answer that is not a list of pull requests (%j)",
		(answer) => {
			expect(waitingOn(answer, answer)).toEqual(NOTHING);
		},
	);
});
