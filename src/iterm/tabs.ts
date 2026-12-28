import { FIELD_END, ROW_END } from "./script";

/** A tab of iTerm that says something about itself. */
export type ITermTab = {
	/** Id of the session the status is of, which is the one a press selects. */
	sessionId: string;

	/** The tab's title, as iTerm shows it. */
	title: string;

	/** The status, as iTerm has it: one of {@link STATUS_ORDER}, or whatever else a program or a trigger set. */
	status: string;
};

/** What one report of the script says. */
export type ITermReport =
	| {
			/** iTerm is not running. */
			kind: "off";
	  }
	| {
			kind: "tabs";

			/** The tabs that have a status, in the order of their windows and then of the tab bar. */
			tabs: ITermTab[];
	  }
	| {
			/** iTerm could not be asked. */
			kind: "error";

			/** The error's number, as AppleScript has it; 0 when the report does not say. */
			number: number;
	  };

/** The most of a title, and of a status, that is kept, in characters: more than a key can show. */
const MAX_TEXT_LENGTH = 200;

/**
 * Tells whether a text can be the id of an iTerm session, which is a UUID. Anything else is not handed to a
 * command: an id that begins with a dash would be read as an option there.
 * @param text The text.
 * @returns `true` for letters, digits, `_` and `-`, the first of them a letter or a digit.
 */
export function isSessionId(text: string): boolean {
	return /^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/.test(text);
}

/**
 * The statuses iTerm knows by name, the most urgent first: the order its Session Status tool sorts by unless told
 * otherwise. A tab with several panes shows the most urgent status any of them has.
 */
export const STATUS_ORDER = ["waiting", "done", "error", "working", "idle"];

/**
 * Ranks a status by how urgent it is.
 * @param status The status.
 * @returns Its place in {@link STATUS_ORDER}; one past the last for a status iTerm has no name for.
 */
function rank(status: string): number {
	const place = STATUS_ORDER.indexOf(status.trim().toLowerCase());
	return place === -1 ? STATUS_ORDER.length : place;
}

/**
 * Reads a report of the script that watches iTerm.
 *
 * A session without a status is left out, and so is a tab none of whose sessions has one: a shell says nothing
 * about itself, and a key that shows it would have nothing to show. Windows are put in the order of their ids,
 * which is the order they were opened in, not the one they are stacked in: bringing a window to the front must not
 * move every tab to another key.
 * @param text The report, without what ends it.
 * @returns What it says; `undefined` when it is not a report.
 */
export function parseReport(text: string): ITermReport | undefined {
	const [kind, ...rows] = text.split(ROW_END);
	if (kind === "off") {
		return { kind: "off" };
	}

	if (kind === "error") {
		const number = Number.parseInt(rows[0]?.split(FIELD_END)[0] ?? "", 10);
		return { kind: "error", number: Number.isSafeInteger(number) ? number : 0 };
	}

	if (kind !== "on") {
		return undefined;
	}

	/** The sessions with a status, by window and tab. */
	const found = new Map<string, { window: number; tab: number; best: ITermTab }>();
	for (const row of rows) {
		const [window, tab, sessionId, title, status, ...rest] = row.split(FIELD_END);
		const place = { window: Number(window), tab: Number(tab) };

		// A row that is not what the script writes is nothing to go by, and one whose session id is not an id may
		// have been made up by whatever set a title.
		if (
			rest.length > 0 ||
			status === undefined ||
			!Number.isSafeInteger(place.window) ||
			!Number.isSafeInteger(place.tab) ||
			!isSessionId(sessionId) ||
			status.trim() === ""
		) {
			continue;
		}

		const key = `${place.window}:${place.tab}`;
		const known = found.get(key);
		// Of two panes with the same status, the first stays: the order is iTerm's own.
		if (known === undefined || rank(status) < rank(known.best.status)) {
			found.set(key, {
				...place,
				best: { sessionId, title: title.slice(0, MAX_TEXT_LENGTH), status: status.trim().slice(0, MAX_TEXT_LENGTH) },
			});
		}
	}

	return {
		kind: "tabs",
		tabs: [...found.values()].sort((a, b) => a.window - b.window || a.tab - b.tab).map(({ best }) => best),
	};
}
