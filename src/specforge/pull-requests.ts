import { list, record } from "../opencode/json";

/**
 * What tells that a pull request has changed, as SpecForge's own update badges tell it (`pullRequestUpdates.ts` in
 * SpecForge): its build, the feedback on it, its head and how many comments it has. A signal is left out when
 * the list does not state it; one that is left out is never compared. SpecForge also keeps the number of commits,
 * for the wording of its badge alone.
 */
export type Signals = {
	/** State of the checks of the latest commit: `passing`, `failing`, `pending`, or `none`. */
	build: string;

	/** Approvals, requests for changes, pending reviews, unresolved conversations and open tasks, as one text. */
	feedback?: string;

	/** The latest commit. */
	head?: string;
	comments?: number;
};

/** The pull requests SpecForge lists. */
export type Listing = {
	/** Whether any provider has a list at all. Without one, the other two say nothing about pull requests. */
	listed: boolean;

	/** How many open pull requests are listed: the user's own and those that await their review, each once. */
	open: number;

	/** The signals of each pull request that can be told from every other, by a key that names it. */
	signals: Map<string, Signals>;
};

/** The most pull requests that are remembered. */
const MAX_SEEN = 512;

const BUILDS = ["passing", "failing", "pending"];

/**
 * Reads a value as a count.
 * @param value The value.
 * @returns The count, or `undefined` when the value is not a whole number that is not negative.
 */
function count(value: unknown): number | undefined {
	return typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? value : undefined;
}

/**
 * Names a pull request, whichever list it is found in: a number is unique within its repository only, and a
 * repository within its provider.
 * @param provider The provider whose list the pull request is in.
 * @param pullRequest The pull request, as SpecForge lists it.
 * @returns The key, or `undefined` for a row that does not say which pull request it is.
 */
function keyOf(provider: string, pullRequest: Record<string, unknown>): string | undefined {
	const { id, repoFullName, url } = pullRequest;

	// SpecForge puts no badge on a pull request it has no address for, and one without a link has none.
	if (url === "" || typeof repoFullName !== "string" || !/^[^/]+\/./.test(repoFullName) || (count(id) ?? 0) < 1) {
		return undefined;
	}

	return `${provider}/${repoFullName.toLowerCase()}/${id as number}`;
}

/**
 * Reads the signals of a pull request.
 * @param pullRequest The pull request, as SpecForge lists it.
 * @returns Its signals.
 */
export function signalsOf(pullRequest: Record<string, unknown>): Signals {
	const review = record(pullRequest.review);
	const feedback = [review.approvals, review.changesRequested, review.pending, pullRequest.unresolvedThreads, pullRequest.openTasks];
	const { checks, headCommit } = pullRequest;
	return {
		build: typeof checks === "string" && BUILDS.includes(checks) ? checks : "none",
		feedback: feedback.map((value) => count(value) ?? 0).join(","),
		head: typeof headCommit === "string" && /^[0-9a-f]+$/i.test(headCommit) ? headCommit.toLowerCase() : undefined,
		comments: count(pullRequest.comments),
	};
}

/**
 * Tells whether a pull request has news: whether it changed in a way SpecForge would put a badge on.
 *
 * Its head moved, its number of comments changed, its build changed state, or the feedback on it changed. A signal
 * either side does not know is not compared.
 * @param before The signals it was last seen with.
 * @param now Its signals now.
 * @returns Whether it differs.
 */
export function hasNews(before: Signals, now: Signals): boolean {
	const differs = <T>(was: T | undefined, is: T | undefined): boolean => was !== undefined && is !== undefined && was !== is;
	return (
		before.build !== now.build ||
		differs(before.feedback, now.feedback) ||
		differs(before.head, now.head) ||
		differs(before.comments, now.comments)
	);
}

/**
 * Reads what SpecForge lists into what the keys count.
 *
 * Only a provider with a list counts, as for the pull requests that wait: one that is switched off, signed out or
 * out of reach has none, and a list kept from an earlier refresh counts as it is. A pull request that is both the
 * user's own and awaiting their review is one pull request.
 * @param github What SpecForge's `get_github_pull_requests` answered; anything else when it answered nothing.
 * @param bitbucket What its `get_bitbucket_pull_requests` answered.
 * @returns The listing.
 */
export function listPullRequests(github: unknown, bitbucket: unknown): Listing {
	const listing: Listing = { listed: false, open: 0, signals: new Map() };

	// The two providers name the list of the user's own pull requests differently.
	for (const [provider, answer, own] of [
		["github", github, "authored"],
		["bitbucket", bitbucket, "pullRequests"],
	] as const) {
		const snapshot = record(answer);
		if (snapshot.status !== "ok") {
			continue;
		}

		listing.listed = true;
		for (const pullRequest of [...list(snapshot[own]), ...list(snapshot.reviewRequested)]) {
			const key = keyOf(provider, pullRequest);
			if (key === undefined) {
				// Cannot be told from the others, so it is counted, and never compared.
				listing.open++;
			} else if (!listing.signals.has(key)) {
				listing.open++;
				listing.signals.set(key, signalsOf(pullRequest));
			}
		}
	}

	return listing;
}

/**
 * Remembers how each pull request looked when the user last looked, and tells which have changed since.
 *
 * SpecForge keeps such a memory itself, but in the storage of its web view, where nothing outside can read it,
 * and its app and each browser have their own. So this is the plugin's: a pull request is seen as it is when it is
 * first listed, and from then on only when {@link PullRequestNews.acknowledge} says the user has looked.
 */
export class PullRequestNews {
	/** The signals each pull request was last seen with, by key. */
	readonly #seen = new Map<string, Signals>();

	/**
	 * Takes in what is listed now, and counts the pull requests that have news.
	 *
	 * A pull request that is listed for the first time is news to nobody: it is remembered as it is. So is a signal
	 * that was not known before.
	 * @param signals The signals of each listed pull request, by key.
	 * @returns How many of them differ from how they were last seen.
	 */
	take(signals: ReadonlyMap<string, Signals>): number {
		let news = 0;
		for (const [key, now] of signals) {
			const before = this.#seen.get(key);
			if (before === undefined) {
				this.#seen.set(key, { ...now });
				continue;
			}

			before.feedback ??= now.feedback;
			before.head ??= now.head;
			before.comments ??= now.comments;
			if (hasNews(before, now)) {
				news++;
			}
		}

		// Pull requests that are no longer listed are forgotten first, and only once there are too many.
		for (const key of this.#seen.keys()) {
			if (this.#seen.size <= MAX_SEEN) {
				break;
			}

			if (!signals.has(key)) {
				this.#seen.delete(key);
			}
		}

		return news;
	}

	/**
	 * Remembers every listed pull request as it is now: the user has looked.
	 * @param signals The signals of each listed pull request, by key.
	 */
	acknowledge(signals: ReadonlyMap<string, Signals>): void {
		for (const [key, now] of signals) {
			// What the list does not state now is kept as it was last known.
			this.#seen.set(key, { ...this.#seen.get(key), ...definedOf(now) });
		}
	}
}

/**
 * Leaves out the signals that are not known.
 * @param signals The signals.
 * @returns The ones that have a value.
 */
function definedOf(signals: Signals): Signals {
	return Object.fromEntries(Object.entries(signals).filter(([, value]) => value !== undefined)) as Signals;
}
