import type { UsageWindow } from "../render/usage-image";

export type { UsageProvider, UsageSnapshot, UsageWindow } from "../render/usage-image";

/** What one attempt to read a provider's usage came to. */
export type FetchResult =
	/** A reading with at least one window. */
	| { kind: "ok"; windows: UsageWindow[] }
	/** The provider refused the credentials. */
	| { kind: "unauthenticated" }
	/** The provider answered, but not with anything that could be read as usage. */
	| { kind: "unavailable" }
	/** The provider asked to be left alone, for `retryAfterSecs` seconds when it said for how long. */
	| { kind: "rateLimited"; retryAfterSecs?: number }
	/** No answer, or one that says nothing about usage or the credentials: worth another try later. */
	| { kind: "transient" };

/**
 * Reads a provider's usage once. Resolves to `undefined` when there are no usable credentials to ask with, in
 * which case nothing was sent anywhere.
 */
export type UsageSource = () => Promise<FetchResult | undefined>;

/** A request for a provider's usage. */
export type UsageRequest = {
	url: URL;

	/** Headers to send, the credentials among them. */
	headers: Record<string, string>;
};
