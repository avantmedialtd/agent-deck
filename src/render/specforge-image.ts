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

/** Which number of the snapshot a key shows: the changes in flight, or the updated or the open pull requests. */
export type SpecForgeFace = "specs" | "updated" | "open";

/** Edge of the image in pixels: the high-DPI size of a key. */
export const SPECFORGE_IMAGE_SIZE = 144;

const PALETTE = {
	calm: {
		background: "#0d1117",
		label: "#8b949e",
		changes: "#a5b4fc",
		updated: "#58a6ff",
		open: "#e6edf3",
	},
	/** Nothing to show but a zero, or nothing known. */
	dim: {
		background: "#0d1117",
		label: "#3b424b",
		changes: "#3b424b",
		updated: "#3b424b",
		open: "#3b424b",
	},
};

/** How each key names its number, and which colour the number has. */
const FACES = {
	specs: { label: "SPECS", colour: "changes" },
	updated: { label: "UPDATED PRS", colour: "updated" },
	open: { label: "OPEN PRS", colour: "open" },
} as const;

/**
 * Draws a line of text, centred on the key.
 * @param y Baseline.
 * @param fontSize Font size in pixels.
 * @param fill Colour.
 * @param content The text; never anything but what this file spells out, or digits.
 * @returns The SVG element.
 */
function line(y: number, fontSize: number, fill: string, content: string): string {
	return (
		`<text x="${SPECFORGE_IMAGE_SIZE / 2}" y="${y}" text-anchor="middle" font-family="Arial" font-weight="bold" ` +
		`font-size="${fontSize}" fill="${fill}">${content}</text>`
	);
}

/**
 * Draws a number, as large as its digits allow, in the space below a label.
 * @param value The number.
 * @param fill Colour.
 * @returns The SVG element.
 */
function digits(value: number, fill: string): string {
	const text = value > 99 ? "99+" : String(value);
	const fontSize = [76, 58, 40][text.length - 1];
	// Keep the digits optically centred in the space below the label, whatever their size.
	const baseline = 86 + Math.round(fontSize * 0.36);
	return line(baseline, fontSize, fill, text);
}

/**
 * Draws a dash where a number will be, for one that is not known.
 * @param fill Colour.
 * @returns The SVG element.
 */
function dash(fill: string): string {
	return `<rect x="${SPECFORGE_IMAGE_SIZE / 2 - 16}" y="92" width="32" height="8" fill="${fill}"/>`;
}

/**
 * Renders a SpecForge key as an SVG: one number, under its name.
 *
 * Like the other keys, the drawing sticks to plain shapes and text with explicit coordinates.
 * @param snapshot What is known.
 * @param face Which number of it this key shows.
 * @returns The SVG document.
 */
export function renderSpecForgeImage(snapshot: SpecForgeSnapshot, face: SpecForgeFace): string {
	const size = SPECFORGE_IMAGE_SIZE;
	const { label, colour } = FACES[face];

	let palette = PALETTE.dim;
	let body: string;
	if (snapshot.status === "loading") {
		// A dash where the number will be. Also what Stream Deck shows before the plugin has drawn anything.
		body = dash(palette.label);
	} else if (snapshot.status === "offline") {
		// Something for the user to do is written as legibly as the usage keys write SIGN IN; the rest is dimmed.
		if (snapshot.webOff) {
			palette = PALETTE.calm;
		}

		body = snapshot.webOff
			? line(86, 26, palette.label, "WEB UI") + line(112, 16, palette.label, "off in Settings")
			: line(92, 24, palette.label, "OFFLINE");
	} else {
		// Without a list of pull requests from any provider, how many there are is not zero but unknown; and so
		// is how many are updated when SpecForge does not tell.
		const number = face === "specs" ? snapshot.changes : face === "updated" ? snapshot.updated : snapshot.open;
		const known = (face === "specs" || snapshot.listed) && number !== undefined;
		const value = count(number);
		if (known && value > 0) {
			palette = PALETTE.calm;
		}

		body = known ? digits(value, palette[colour]) : dash(palette.label);
	}

	return (
		`<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 ${size} ${size}">` +
		`<rect width="${size}" height="${size}" fill="${palette.background}"/>` +
		// A key is told from the next by its name, so it keeps it whatever else it says.
		line(30, 18, palette.label, label) +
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
