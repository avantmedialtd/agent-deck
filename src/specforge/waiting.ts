import { list, record } from "../opencode/json";

/** The pull requests that wait on the user, by what they wait for. */
export type Waiting = {
	/** Pull requests of others that await the user's review. */
	reviewRequested: number;

	/** The user's own pull requests on which a reviewer asked for changes. */
	changesRequested: number;

	/** The user's own pull requests whose checks fail, and on which nobody asked for changes. */
	failingChecks: number;
};

/**
 * Counts the pull requests that wait on the user, the way the "Waiting on you" card on SpecForge's Dashboard
 * lists them (`reviewQueue.ts` in SpecForge), so that the key and the card agree:
 *
 * - every pull request that awaits the user's review;
 * - of the user's own, those with changes requested, and those with failing checks. One with both is counted
 *   once, under the changes.
 *
 * Only a provider with a list counts. One that is switched off, signed out or out of reach has none; a list kept
 * from an earlier refresh counts as it is. The card drops a provider's rows the moment it is switched off, where
 * the server keeps its list for a second or two more; the event that follows puts the key right.
 * @param github What SpecForge's `get_github_pull_requests` answered; anything else when it answered nothing.
 * @param bitbucket What its `get_bitbucket_pull_requests` answered.
 * @returns The counts.
 */
export function waitingOn(github: unknown, bitbucket: unknown): Waiting {
	const waiting: Waiting = { reviewRequested: 0, changesRequested: 0, failingChecks: 0 };

	// The two providers name the list of the user's own pull requests differently.
	for (const [answer, own] of [
		[github, "authored"],
		[bitbucket, "pullRequests"],
	] as const) {
		const snapshot = record(answer);
		if (snapshot.status !== "ok") {
			continue;
		}

		waiting.reviewRequested += list(snapshot.reviewRequested).length;
		for (const pullRequest of list(snapshot[own])) {
			const { changesRequested } = record(pullRequest.review);
			if (typeof changesRequested === "number" && changesRequested > 0) {
				waiting.changesRequested++;
			} else if (pullRequest.checks === "failing") {
				waiting.failingChecks++;
			}
		}
	}

	return waiting;
}
