import { list, record } from "../opencode/json";

/**
 * What tells that a pull request has changed, as SpecForge's own update badges tell it (`pullRequestUpdates.ts` in
 * SpecForge): its build, the feedback on it, its head and how many comments it has. A signal is left out when
 * it is not known: the list does not state it, or SpecForge's baseline does not hold it. One that is left out is
 * never compared. SpecForge also keeps the number of commits, for the wording of its badge alone.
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

/** A baseline as SpecForge stores it; see {@link parseBaseline}. Kept in step with `STORED` in SpecForge. */
const BASELINE = /^(none|passing|failing|pending):(\d+(?:,\d+){4})?(?::([0-9a-fA-F]*):(\d*):(\d*))?$/;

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
 * repository within its provider. The key is the one SpecForge keeps the pull request's baseline under
 * (`updateKey` there): `provider/owner/repo/number`, the owner and the repository with their ASCII letters
 * lowered.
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

	return `${provider}/${repoFullName.replace(/[A-Z]+/g, (run) => run.toLowerCase())}/${id as number}`;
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
		// As it is spelled: SpecForge compares the head with its baseline letter for letter.
		head: typeof headCommit === "string" && /^[0-9a-f]+$/i.test(headCommit) ? headCommit : undefined,
		comments: count(pullRequest.comments),
	};
}

/**
 * Tells whether a pull request has news: whether it changed in a way SpecForge puts a badge on (`updateReason`
 * there).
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
 * Reads a baseline: how a pull request looked when the user last saw it in SpecForge, in SpecForge's own notation,
 * `build:feedback:head:commits:comments`. Every part but the build is empty when not known, and a baseline from
 * before the head and the counts were kept ends after the feedback.
 * @param value The baseline, as SpecForge stores it.
 * @returns Its signals, or `undefined` when it is not a baseline: SpecForge then compares the pull request with
 * nothing either.
 */
export function parseBaseline(value: unknown): Signals | undefined {
	const match = typeof value === "string" ? BASELINE.exec(value) : null;
	if (match === null) {
		return undefined;
	}

	const [, build, feedback, head, , comments] = match;
	return {
		build,
		feedback: feedback || undefined,
		head: head || undefined,
		comments: comments ? Number(comments) : undefined,
	};
}

/**
 * Reads the baselines SpecForge keeps: for each pull request it has shown, how it looked when the user last saw it.
 * @param answer What SpecForge's `get_pull_request_seen` answered: a list of pairs, a key and a baseline.
 * @returns The signals of each baseline by key, or `undefined` when the answer is no such list, as when SpecForge
 * is too old to keep them where they can be asked for.
 */
export function readBaselines(answer: unknown): Map<string, Signals> | undefined {
	if (!Array.isArray(answer)) {
		return undefined;
	}

	const baselines = new Map<string, Signals>();
	for (const pair of answer as unknown[]) {
		const [key, value] = Array.isArray(pair) ? (pair as unknown[]) : [];
		const signals = parseBaseline(value);
		if (typeof key === "string" && signals !== undefined) {
			baselines.set(key, signals);
		}
	}

	return baselines;
}

/**
 * Counts the pull requests SpecForge shows as updated: those that differ from their baseline.
 *
 * One without a baseline is not counted. SpecForge gives it one, as it is, the next time its tree lists it, and
 * puts no badge on it until then.
 * @param signals The signals of each listed pull request, by key.
 * @param baselines The baselines, by key.
 * @returns How many have news.
 */
export function countUpdated(signals: ReadonlyMap<string, Signals>, baselines: ReadonlyMap<string, Signals>): number {
	let updated = 0;
	for (const [key, now] of signals) {
		const before = baselines.get(key);
		if (before !== undefined && hasNews(before, now)) {
			updated++;
		}
	}

	return updated;
}
