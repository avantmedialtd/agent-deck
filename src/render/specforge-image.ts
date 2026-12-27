/**
 * Renders the images of the SpecForge keys. Loaded directly by Node.js from `scripts/render-images.ts` as well, so
 * it must stay free of imports and of TypeScript syntax that needs transpiling.
 */

/** What is known about SpecForge. */
export type SpecForgeSnapshot =
	| {
			/** Nothing has been read yet: SpecForge is not being watched, or is being looked for the first time. */
			status: "loading";
	  }
	| {
			/** SpecForge's server could not be reached, so nothing is known. */
			status: "offline";

			/**
			 * Whether SpecForge's settings say that its desktop app does not serve the web UI, which is where the
			 * numbers come from: the one thing that has to be switched on by hand.
			 */
			webOff: boolean;
	  }
	| {
			status: "ok";

			/** Changes in flight: what the badge in SpecForge's menu bar counts. */
			changes: number;

			/** Pull requests waiting on the user: the rows of the "Waiting on you" card on SpecForge's Dashboard. */
			waiting: number;

			/** Open pull requests SpecForge lists: the user's own and those that await their review, each once. */
			open: number;

			/**
			 * Of those, the ones SpecForge shows as updated: changed since the user last saw them there. Not a
			 * number when SpecForge does not tell how each looked then, as one does not that is too old to.
			 */
			updated: number | undefined;

			/**
			 * Whether SpecForge has a list of pull requests from any provider. Without one, `open` and `updated`
			 * are zero for want of anything to count, not because there is nothing.
			 */
			listed: boolean;
	  };

/**
 * What a key shows of the snapshot:
 *
 * - `summary`: the changes in flight, and beside them the pull requests that wait, when there are any;
 * - `specs`, `updated`, `open`: one number each, under its name.
 */
export type SpecForgeFace = "summary" | "specs" | "updated" | "open";

/** Edge of the image in pixels: the high-DPI size of a key. */
export const SPECFORGE_IMAGE_SIZE = 144;

const PALETTE = {
	calm: {
		background: "#0d1117",
		label: "#8b949e",
		divider: "#21262d",
		changes: "#a5b4fc",
		waiting: "#f5a623",
		updated: "#58a6ff",
		open: "#e6edf3",
		zero: "#4d5661",
	},
	/** Nothing to show but a zero, or nothing known. */
	dim: {
		background: "#0d1117",
		label: "#3b424b",
		divider: "#161b22",
		changes: "#3b424b",
		waiting: "#3b424b",
		updated: "#3b424b",
		open: "#3b424b",
		zero: "#3b424b",
	},
};

type Palette = typeof PALETTE.calm;

/** How each key that shows one number names it, and which colour the number has. */
const FACES = {
	specs: { label: "SPECS", colour: "changes" },
	updated: { label: "UPDATED PRS", colour: "updated" },
	open: { label: "OPEN PRS", colour: "open" },
} as const;

/**
 * Draws a line of text.
 * @param x Where the middle of the text sits.
 * @param y Baseline.
 * @param fontSize Font size in pixels.
 * @param fill Colour.
 * @param content The text; never anything but what this file spells out, or digits.
 * @returns The SVG element.
 */
function line(x: number, y: number, fontSize: number, fill: string, content: string): string {
	return (
		`<text x="${x}" y="${y}" text-anchor="middle" font-family="Arial" font-weight="bold" ` +
		`font-size="${fontSize}" fill="${fill}">${content}</text>`
	);
}

/**
 * Draws a number, as large as its digits allow, in the space below a label.
 * @param x Where the middle of the number sits.
 * @param value The number.
 * @param colour Colour of a number that is not zero.
 * @param palette The colours of the key.
 * @returns The SVG element.
 */
function digits(x: number, value: number, colour: string, palette: Palette): string {
	const text = value > 99 ? "99+" : String(value);
	const fontSize = [76, 58, 40][text.length - 1];
	// Keep the digits optically centred in the space below the label, whatever their size.
	const baseline = 86 + Math.round(fontSize * 0.36);
	return line(x, baseline, fontSize, value === 0 ? palette.zero : colour, text);
}

/**
 * Draws a dash where a number will be, for one that is not known.
 * @param x Where the middle of the dash sits.
 * @param palette The colours of the key.
 * @returns The SVG element.
 */
function dash(x: number, palette: Palette): string {
	return `<rect x="${x - 16}" y="92" width="32" height="8" fill="${palette.zero}"/>`;
}

/**
 * Renders a SpecForge key as an SVG.
 *
 * The summary has a column for the changes in flight, and one for the pull requests waiting on the user when
 * there are any. Unlike the Agents key, it does not turn amber as a whole when something is waiting: a pull
 * request waits for days where a prompt waits for minutes, and a key that is always lit says nothing. The number
 * alone is amber. The other faces show one number under its name.
 *
 * Like the other keys, the drawing sticks to plain shapes and text with explicit coordinates.
 * @param snapshot What to show.
 * @param face What of it this key shows.
 * @returns The SVG document.
 */
export function renderSpecForgeImage(snapshot: SpecForgeSnapshot, face: SpecForgeFace = "summary"): string {
	const size = SPECFORGE_IMAGE_SIZE;
	const centre = size / 2;

	// A key with one number is told from the next by its name, so it keeps it whatever else it says.
	const single = face === "summary" ? undefined : FACES[face];
	const name = (palette: Palette): string =>
		single === undefined ? line(centre, 34, 20, palette.label, "SPEC") : line(centre, 30, 18, palette.label, single.label);

	let palette = PALETTE.dim;
	let body: string;
	if (snapshot.status === "loading") {
		// A dash where the number will be. Also what Stream Deck shows before the plugin has drawn anything.
		body = name(palette) + dash(centre, palette);
	} else if (snapshot.status === "offline") {
		// Something for the user to do is written as legibly as the usage keys write SIGN IN; the rest is dimmed.
		if (snapshot.webOff) {
			palette = PALETTE.calm;
		}

		// The summary has no columns to tell it by here, so it says what it is.
		body =
			(single === undefined ? line(centre, 24, 18, palette.label, "SPECFORGE") : name(palette)) +
			(snapshot.webOff
				? line(centre, 86, 26, palette.label, "WEB UI") + line(centre, 112, 16, palette.label, "off in Settings")
				: line(centre, 92, 24, palette.label, "OFFLINE"));
	} else if (single !== undefined) {
		// Without a list of pull requests from any provider, how many there are is not zero but unknown; and so
		// is how many are updated when SpecForge does not tell.
		const number = face === "specs" ? snapshot.changes : face === "updated" ? snapshot.updated : snapshot.open;
		const known = (face === "specs" || snapshot.listed) && number !== undefined;
		const value = count(number);
		if (known && value > 0) {
			palette = PALETTE.calm;
		}

		body = name(palette) + (known ? digits(centre, value, palette[single.colour], palette) : dash(centre, palette));
	} else {
		const changes = count(snapshot.changes);
		const waiting = count(snapshot.waiting);
		if (changes > 0 || waiting > 0) {
			palette = PALETTE.calm;
		}

		// A column with nothing to say is left out, and SPEC takes the whole key.
		const columns: [label: string, value: number, colour: string][] = [["SPEC", changes, palette.changes]];
		if (waiting > 0) {
			columns.push(["PR", waiting, palette.waiting]);
		}

		const width = size / columns.length;
		body = columns
			.map(([label, value, colour], index) => {
				const x = width * (index + 0.5);
				return line(x, 34, 20, palette.label, label) + digits(x, value, colour, palette);
			})
			.join("");
		if (columns.length > 1) {
			body = `<rect x="${width - 1}" y="18" width="2" height="${size - 36}" fill="${palette.divider}"/>` + body;
		}
	}

	return (
		`<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 ${size} ${size}">` +
		`<rect width="${size}" height="${size}" fill="${palette.background}"/>` +
		body +
		`</svg>`
	);
}

/**
 * Reads a number as a count. The numbers come from SpecForge's answers, and one that is not a count must not end
 * up in the drawing.
 * @param value The number.
 * @returns The number as a whole one that is not negative; zero when it is not a number at all.
 */
function count(value: number | undefined): number {
	return value !== undefined && Number.isFinite(value) ? Math.max(0, Math.floor(value)) : 0;
}
