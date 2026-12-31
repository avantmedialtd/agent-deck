/**
 * Renders the image of a usage key. Loaded directly by Node.js from `scripts/render-images.ts` as well, so it must
 * stay free of imports and of TypeScript syntax that needs transpiling.
 */

/** How much of one usage limit is spent. */
export type UsageWindow = {
	/** Short name of the window: `5h`, `wk`, or the model a weekly limit applies to. */
	label: string;

	/** Share of the limit that is spent, as a whole percentage from 0 to 100. */
	utilization: number;

	/** When the window starts over, in epoch seconds. Absent when the provider does not say. */
	resetsAt?: number;

	/** Length of the window in seconds. */
	windowSecs: number;
};

/** What is known about a provider's usage limits. */
export type UsageSnapshot = {
	/**
	 * - `loading`: nothing has been read yet.
	 * - `unauthenticated`: there are no usable credentials, or the provider refused them.
	 * - `unavailable`: the usage could not be read, and no earlier reading exists.
	 * - `ok`: `windows` holds a reading.
	 */
	status: "loading" | "unauthenticated" | "unavailable" | "ok";

	/** Whether `windows` is the last reading known rather than a fresh one: the latest attempt failed. */
	stale: boolean;

	windows: UsageWindow[];
};

/** How a usage key names its provider. */
export type UsageProvider = {
	/** Heading of the key. */
	title: string;

	/** The program to sign in with, shown when there are no usable credentials. */
	signInWith: string;
};

/** Edge of the image in pixels: the high-DPI size of a key. */
export const USAGE_IMAGE_SIZE = 144;

/** The most windows a key has room for. */
export const MAX_USAGE_ROWS = 4;

/** The most characters of a window's label that fit beside its value. */
const MAX_LABEL_LENGTH = 7;

/** The most parts a time axis is divided into. A window that would have more is drawn without ticks. */
const MAX_SEGMENTS = 31;

/** Left edge and width of the bars. */
const BAR = { x: 8, width: 128 };

/** Top and height of the space below the heading, which the rows share. */
const ROWS = { top: 34, height: 104 };

const PALETTE = {
	fresh: {
		background: "#0d1117",
		heading: "#8b949e",
		label: "#8b949e",
		track: "#21262d",
		marker: "#ffffff",
		low: "#3fd97f",
		high: "#f5a623",
		critical: "#f85149",
	},
	/** The last reading known, after an attempt to refresh it failed. */
	stale: {
		background: "#0d1117",
		heading: "#4d5661",
		label: "#4d5661",
		track: "#161b22",
		marker: "#8b949e",
		low: "#2a6b47",
		high: "#7d5a1e",
		critical: "#7a2f2b",
	},
};

/** Label of the weekly window, whose row is always the last. */
const WEEK_LABEL = "wk";

/** The windows shown until the first reading arrives, and by the image Stream Deck shows before the plugin draws. */
const PLACEHOLDER_LABELS = ["5h", WEEK_LABEL];

/**
 * Says how long it is until a window starts over, for a window that is used up.
 * @param resetsAt When the window starts over, in epoch seconds.
 * @param nowMs The current time, in epoch milliseconds.
 * @returns `h:mm`, a number of days from 48 hours on, or `full` when the time is not known.
 */
export function countdown(resetsAt: number | undefined, nowMs: number): string {
	if (resetsAt === undefined) {
		return "full";
	}

	const minutes = Math.max(0, Math.floor((resetsAt * 1000 - nowMs) / 60_000));
	if (minutes >= 48 * 60) {
		return `${Math.floor(minutes / 1440)}d`;
	}

	return `${Math.floor(minutes / 60)}:${String(minutes % 60).padStart(2, "0")}`;
}

/**
 * Tells how much of a window's time has passed.
 * @param resetsAt When the window starts over, in epoch seconds.
 * @param nowMs The current time, in epoch milliseconds.
 * @param windowSecs Length of the window in seconds.
 * @returns A fraction from 0 to 1, or `undefined` when it is not known when the window starts over.
 */
export function elapsedFraction(
	resetsAt: number | undefined,
	nowMs: number,
	windowSecs: number,
): number | undefined {
	if (resetsAt === undefined || !(windowSecs > 0)) {
		return undefined;
	}

	return Math.min(1, Math.max(0, 1 - (resetsAt * 1000 - nowMs) / (windowSecs * 1000)));
}

/**
 * Tells into how many parts the time axis of a window is divided: hours for a window of up to a day, days beyond.
 * @param windowSecs Length of the window in seconds.
 * @returns The number of parts, at least one.
 */
export function segmentsOf(windowSecs: number): number {
	const unit = windowSecs <= 24 * 3600 ? 3600 : 86_400;
	return Math.max(1, Math.round(windowSecs / unit));
}

/**
 * Picks the windows a key shows, from top to bottom: in the order given, but with the weekly one at the bottom.
 * When there are more than fit, the weekly one keeps its row and the last of the others are left out.
 * @param windows The windows of a reading.
 * @returns At most {@link MAX_USAGE_ROWS} windows.
 */
function rowsOf(windows: UsageWindow[]): UsageWindow[] {
	const week = windows.filter((window) => window.label === WEEK_LABEL).slice(0, 1);
	const others = windows.filter((window) => window.label !== WEEK_LABEL);
	return [...others.slice(0, MAX_USAGE_ROWS - week.length), ...week];
}

/**
 * Shortens a window's label to what fits, and drops what an image cannot hold. A model's name comes from the
 * provider's answer: it is cut between characters rather than through one, and loses control characters and
 * halves of a surrogate pair, either of which would keep the image from being encoded or drawn.
 * @param label The label.
 * @returns The label as it is shown.
 */
function fitLabel(label: string): string {
	const clean = label.toWellFormed().replace(/[\p{Cc}\uFFFD]/gu, "");
	return [...clean].slice(0, MAX_LABEL_LENGTH).join("");
}

/**
 * Makes text safe to put into the SVG: a model's name comes from the provider's answer.
 * @param text Text to escape.
 * @returns The text with the characters XML reserves replaced.
 */
function escapeXml(text: string): string {
	return text.replace(/[&<>"']/g, (character) => `&#${character.charCodeAt(0)};`);
}

/**
 * Draws a line of text.
 * @param x Where the text is anchored.
 * @param y Baseline.
 * @param anchor Which part of the text sits at `x`.
 * @param fontSize Font size in pixels.
 * @param fill Colour.
 * @param content The text.
 * @returns The SVG element.
 */
function line(
	x: number,
	y: number,
	anchor: "start" | "middle" | "end",
	fontSize: number,
	fill: string,
	content: string,
): string {
	return (
		`<text x="${x}" y="${y}" text-anchor="${anchor}" font-family="Arial" font-weight="bold" ` +
		`font-size="${fontSize}" fill="${fill}">${escapeXml(content)}</text>`
	);
}

/**
 * Draws a rectangle.
 * @param x Left edge.
 * @param y Top edge.
 * @param width Width.
 * @param height Height.
 * @param fill Colour.
 * @returns The SVG element.
 */
function rect(x: number, y: number, width: number, height: number, fill: string): string {
	return `<rect x="${x}" y="${y}" width="${width}" height="${height}" fill="${fill}"/>`;
}

/**
 * Renders a usage key as an SVG: one row per window, each a bar that fills up as the limit is spent. The weekly
 * window is always at the bottom.
 *
 * Over the bar lies the window's time axis: a tick per hour or day, and a white marker at the present moment. The
 * fill is what has been spent and the marker is how much time has passed, so a fill that reaches past the marker
 * means the limit is being spent faster than the window runs out. Both are left out when the provider does not say
 * when the window starts over. A window that is used up shows the time until then instead of a percentage.
 *
 * Like the Agents key, the drawing sticks to plain shapes and text with explicit coordinates.
 * @param provider How the key names its provider.
 * @param snapshot What to show.
 * @param nowMs The current time, in epoch milliseconds.
 * @returns The SVG document.
 */
export function renderUsageImage(provider: UsageProvider, snapshot: UsageSnapshot, nowMs: number): string {
	const size = USAGE_IMAGE_SIZE;
	const centre = size / 2;
	const palette = snapshot.stale ? PALETTE.stale : PALETTE.fresh;

	let body: string;
	if (snapshot.status === "unauthenticated") {
		body =
			line(centre, 86, "middle", 26, palette.label, "SIGN IN") +
			line(centre, 112, "middle", 16, palette.label, provider.signInWith);
	} else if (snapshot.status === "unavailable") {
		body = line(centre, 92, "middle", 24, palette.label, "NO DATA");
	} else {
		const rows: (UsageWindow | string)[] =
			snapshot.status === "ok" ? rowsOf(snapshot.windows) : PLACEHOLDER_LABELS;
		// Rows share the space evenly, but a single one is not blown up to fill it.
		const count = Math.max(2, rows.length);
		const fontSize = count === 2 ? 22 : count === 3 ? 17 : 14;
		const barHeight = count === 2 ? 16 : count === 3 ? 10 : 7;
		const gap = count === 2 ? 6 : count === 3 ? 4 : 3;
		const rowHeight = ROWS.height / count;
		const first = ROWS.top + (ROWS.height - rowHeight * rows.length) / 2;

		body = rows
			.map((row, index) => {
				const baseline = Math.round(first + rowHeight * index + fontSize * 0.8);
				const barY = baseline + gap;
				const track = rect(BAR.x, barY, BAR.width, barHeight, palette.track);
				if (typeof row === "string") {
					return line(BAR.x, baseline, "start", fontSize, palette.label, row) + track;
				}

				const utilization = Math.min(100, Math.max(0, Math.round(row.utilization)));
				const colour = utilization >= 90 ? palette.critical : utilization >= 70 ? palette.high : palette.low;
				const value = utilization >= 100 ? countdown(row.resetsAt, nowMs) : `${utilization}%`;
				const filled = Math.round((BAR.width * utilization) / 100);

				let axis = "";
				const elapsed = elapsedFraction(row.resetsAt, nowMs, row.windowSecs);
				if (elapsed !== undefined) {
					const segments = segmentsOf(row.windowSecs);
					for (let tick = 1; tick < segments && segments <= MAX_SEGMENTS; tick++) {
						const x = BAR.x + Math.round((BAR.width * tick) / segments) - 1;
						axis += rect(x, barY, 2, barHeight, palette.background);
					}

					// Taller than the bar, and kept within it at either end.
					const x = BAR.x + Math.min(BAR.width - 4, Math.max(0, Math.round(BAR.width * elapsed) - 2));
					axis += rect(x, barY - 2, 4, barHeight + 4, palette.marker);
				}

				return (
					line(BAR.x, baseline, "start", fontSize, palette.label, fitLabel(row.label)) +
					line(BAR.x + BAR.width, baseline, "end", fontSize, colour, value) +
					track +
					(filled > 0 ? rect(BAR.x, barY, filled, barHeight, colour) : "") +
					axis
				);
			})
			.join("");
	}

	return (
		`<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 ${size} ${size}">` +
		`<rect width="${size}" height="${size}" fill="${palette.background}"/>` +
		line(centre, 24, "middle", 18, palette.heading, provider.title) +
		body +
		`</svg>`
	);
}
