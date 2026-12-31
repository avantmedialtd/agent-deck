import { clean, layOut, line, TAB_IMAGE_SIZE } from "./tab-image";

/** What a Monitor Input key shows. */
export type InputFace =
	/** The key has not been told which monitor or which input it is for. */
	| { kind: "unset" }
	/** m1ddc is not installed. */
	| { kind: "missing" }
	| {
			kind: "input";

			/** What the user calls the input. */
			label: string;

			/** The key's colour, as `#rrggbb`. */
			color: string;

			/**
			 * Whether the monitor shows this input: it does (`on`), it did when it last answered (`last`), it does not
			 * or that is not known yet (`off`), or it has not answered at all (`unavailable`).
			 */
			state: "on" | "last" | "off" | "unavailable";
	  };

const SIZE = TAB_IMAGE_SIZE;
const BACKGROUND = "#0d1117";
const TITLE = "#e6edf3";
const LABEL = "#8b949e";
const DIM = "#3b424b";

/** The colours of text on a key that is filled in; the one that stands out more is used. */
const DARK = "#0d1117";
const LIGHT = "#ffffff";

/** The room the label has below the monitor, in pixels. */
const LABEL_TOP = 78;
const LABEL_HEIGHT = 60;

/** The sizes a label is tried in, the largest first, and how many lines of each fit. */
const LABEL_SIZES = [
	{ fontSize: 36, rows: 1 },
	{ fontSize: 30, rows: 1 },
	{ fontSize: 26, rows: 2 },
	{ fontSize: 22, rows: 2 },
	{ fontSize: 17, rows: 3 },
];

/**
 * Works out how bright a colour is.
 * @param color The colour, as `#rrggbb`.
 * @returns Its relative luminance as WCAG defines it, from 0 to 1.
 */
function luminanceOf(color: string): number {
	const [red, green, blue] = [1, 3, 5].map((start) => {
		const channel = Number.parseInt(color.slice(start, start + 2), 16) / 255;
		return channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4;
	});
	return 0.2126 * red + 0.7152 * green + 0.0722 * blue;
}

/**
 * Picks the colour of text on a colour.
 * @param color The colour behind the text, as `#rrggbb`.
 * @returns Dark or light, whichever has the higher contrast by WCAG's formula.
 */
export function textOn(color: string): string {
	// #0d1117 has a luminance of about 0.006: the two contrasts are equal where (L + .05)² = 1.05 × .056.
	return luminanceOf(color) > 0.192 ? DARK : LIGHT;
}

/**
 * Picks the colour to draw with on the dark background for an input of a colour.
 * @param color The input's colour, as `#rrggbb`.
 * @returns That colour, unless it is nearly as dark as the background: what is drawn would be lost.
 */
export function accentOf(color: string): string {
	return luminanceOf(color) < 0.03 ? LABEL : color;
}

/**
 * Draws a monitor on its stand.
 * @param color Its colour.
 * @param filled Whether its screen is lit.
 * @returns The SVG elements.
 */
function monitor(color: string, filled: boolean): string {
	return (
		`<rect x="42" y="14" width="60" height="40" rx="6" fill="${filled ? color : "none"}" stroke="${color}" stroke-width="5"/>` +
		`<path d="M72 54v12M56 67h32" fill="none" stroke="${color}" stroke-width="5" stroke-linecap="round"/>`
	);
}

/**
 * Renders a Monitor Input key as an SVG: a monitor in the key's colour, and the label under it. The key of the
 * input that is on screen is filled in with its colour.
 * @param face What to show.
 * @returns The SVG document.
 */
export function renderInputImage(face: InputFace): string {
	let background = BACKGROUND;
	let body: string;

	if (face.kind === "unset") {
		body = monitor(DIM, false) + line(100, 24, LABEL, "SET UP") + line(124, 15, LABEL, "in Stream Deck");
	} else if (face.kind === "missing") {
		body = line(60, 24, LABEL, "NO M1DDC") + line(88, 15, LABEL, "brew install") + line(107, 15, LABEL, "m1ddc");
	} else {
		const on = face.state === "on";
		const unavailable = face.state === "unavailable";
		background = on ? face.color : BACKGROUND;
		const accent = accentOf(face.color);
		const text = on ? textOn(face.color) : unavailable ? LABEL : TITLE;

		const { fontSize, lines } = layOut(clean(face.label), LABEL_SIZES);
		const lineHeight = Math.round(fontSize * 1.1);
		const top = LABEL_TOP + (LABEL_HEIGHT - lines.length * lineHeight) / 2;
		body =
			(unavailable ? line(46, 18, LABEL, "NO ANSWER") : monitor(on ? text : accent, on)) +
			// What was so when the monitor last answered is outlined, not filled in.
			(face.state === "last"
				? `<rect x="4" y="4" width="${SIZE - 8}" height="${SIZE - 8}" rx="14" fill="none" stroke="${accent}" stroke-width="5"/>`
				: "") +
			lines
				.map((content, index) => line(Math.round(top + (index + 0.5) * lineHeight + fontSize * 0.36), fontSize, text, content))
				.join("");
	}

	return (
		`<svg xmlns="http://www.w3.org/2000/svg" width="${SIZE}" height="${SIZE}" viewBox="0 0 ${SIZE} ${SIZE}">` +
		`<rect width="${SIZE}" height="${SIZE}" fill="${background}"/>` +
		body +
		`</svg>`
	);
}
