import { accentOf, textOn } from "./input-image";
import { clean, layOut, line } from "./tab-image";

/** What the touch strip shows above a Switch Input dial. */
export type InputDialFace =
	/** Something to say instead of an input, and what to do about it. */
	| { kind: "message"; text: string; hint: string }
	| {
			/** The input on screen. */
			kind: "shown";
			label: string;
			color: string;

			/** Whether that is only what the monitor said last: it does not answer now. */
			stale: boolean;

			/** Which of the dial's inputs it is, counted from 0, and how many there are. */
			index: number;
			count: number;
	  }
	| {
			/** An input the dial was turned to, which nothing has been done about yet. */
			kind: "choosing";
			label: string;
			color: string;

			/** Whether it is the one on screen already. */
			onScreen: boolean;
			index: number;
			count: number;
	  };

/** Size of the image in pixels: the part of the touch strip that belongs to one dial. */
const WIDTH = 200;
const HEIGHT = 100;
const CENTRE = WIDTH / 2;

const BACKGROUND = "#0d1117";
const TITLE = "#e6edf3";
const LABEL = "#8b949e";
const DIM = "#3b424b";

/** The sizes a label is tried in, the largest first, and how many lines of each fit. */
const LABEL_SIZES = [
	{ fontSize: 34, rows: 1 },
	{ fontSize: 28, rows: 1 },
	{ fontSize: 22, rows: 2 },
	{ fontSize: 18, rows: 2 },
];

/**
 * Draws a label.
 * @param label The label.
 * @param centre The middle of its room, from the top.
 * @param color Its colour.
 * @returns The SVG elements.
 */
function drawLabel(label: string, centre: number, color: string): string {
	const { fontSize, lines } = layOut(clean(label), LABEL_SIZES);
	const lineHeight = Math.round(fontSize * 1.1);
	const top = centre - (lines.length * lineHeight) / 2;
	return lines
		.map((content, index) => line(Math.round(top + (index + 0.5) * lineHeight + fontSize * 0.36), fontSize, color, content, CENTRE))
		.join("");
}

/**
 * Draws a dot per input, and fills in one.
 * @param index Which, counted from 0.
 * @param count How many there are.
 * @param color Their colour.
 * @returns The SVG elements.
 */
function drawDots(index: number, count: number, color: string): string {
	const left = CENTRE - ((count - 1) * 14) / 2;
	return Array.from(
		{ length: count },
		(_, dot) =>
			`<circle cx="${left + dot * 14}" cy="88" r="3.5" fill="${dot === index ? color : "none"}" stroke="${color}" stroke-width="1.5"/>`,
	).join("");
}

/**
 * Draws the touch strip above a Switch Input dial. The input on screen fills it with its colour, as it does a
 * Monitor Input key. One that is only being chosen is written on the dark, between two arrows, with what a press does.
 * @param face What to show.
 * @returns The SVG document.
 */
export function renderInputDialImage(face: InputDialFace): string {
	let background = BACKGROUND;
	let body: string;

	if (face.kind === "message") {
		body = line(50, 24, TITLE, face.text, CENTRE) + line(75, 15, LABEL, face.hint, CENTRE);
	} else if (face.kind === "shown") {
		background = face.stale ? BACKGROUND : face.color;
		const text = face.stale ? TITLE : textOn(face.color);
		body =
			(face.stale
				? `<rect x="3" y="3" width="${WIDTH - 6}" height="${HEIGHT - 6}" rx="10" fill="none" stroke="${accentOf(face.color)}" stroke-width="4"/>`
				: "") +
			drawLabel(face.label, 44, text) +
			drawDots(face.index, face.count, text);
	} else {
		const accent = accentOf(face.color);
		body =
			line(20, 14, face.onScreen ? LABEL : accent, face.onScreen ? "ON SCREEN" : "PRESS TO SWITCH", CENTRE) +
			`<path d="M20 42l-8 10 8 10M180 42l8 10-8 10" fill="none" stroke="${face.count > 1 ? LABEL : DIM}" stroke-width="4" ` +
			`stroke-linecap="round" stroke-linejoin="round"/>` +
			drawLabel(face.label, 52, TITLE) +
			drawDots(face.index, face.count, accent);
	}

	return (
		`<svg xmlns="http://www.w3.org/2000/svg" width="${WIDTH}" height="${HEIGHT}" viewBox="0 0 ${WIDTH} ${HEIGHT}">` +
		`<rect width="${WIDTH}" height="${HEIGHT}" fill="${background}"/>` +
		body +
		`</svg>`
	);
}
