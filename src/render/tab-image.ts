/**
 * Renders the image of an iTerm Tab key. Loaded directly by Node.js from `scripts/render-images.ts` as well, so it
 * must stay free of imports and of TypeScript syntax that needs transpiling.
 */

/** What a key shows. */
export type TabFace =
	| {
			/** A tab: its title, and under it what it says about itself. */
			kind: "tab";

			/** The tab's title, as iTerm shows it. */
			title: string;

			/** The status, as iTerm has it. */
			status: string;
	  }
	| {
			/** No tab: there are fewer tabs with a status than keys, or nothing has been read yet. */
			kind: "none";

			/** Which tab the key is tied to, counted from 1; left out for a key that takes the tabs as they come. */
			number?: number;
	  }
	| {
			/** iTerm could not be asked. */
			kind: "unreadable";

			/** Whether macOS refused, which only the user can change. */
			denied: boolean;
	  };

/** Edge of the image in pixels: the high-DPI size of a key. */
export const TAB_IMAGE_SIZE = 144;

const BACKGROUND = "#0d1117";
const LABEL = "#8b949e";
const DIM = "#3b424b";
const TITLE = "#e6edf3";

/** How a status is drawn. */
type StatusLook = {
	/** Colour of the whole key, when it is not the usual one. */
	key?: string;

	/** Colour of the band under the title, when it is filled in. */
	band?: string;

	/** Colour of the title. */
	title: string;

	/** Colour of the status. */
	text: string;
};

/**
 * How each status iTerm knows by name is drawn, in the colours the Agents key has for the same thing: green for
 * work in progress, amber for a prompt, blue for a reply nobody has looked at.
 *
 * A status that wants the user is filled in: the whole key for a prompt, which holds the work up, and the band
 * under the title for a tab that is done or has failed. One that wants nothing is only written.
 */
const STATUSES: Record<string, StatusLook> = {
	waiting: { key: "#f5a623", title: "#1a1000", text: "#1a1000" },
	done: { band: "#58a6ff", title: TITLE, text: "#06203f" },
	error: { band: "#f85149", title: TITLE, text: "#2d0704" },
	working: { title: TITLE, text: "#3fd97f" },
	idle: { title: LABEL, text: "#6e7681" },
};

/** How a status is drawn that iTerm has no name for: a program or a trigger may set any text. */
const OTHER_STATUS: StatusLook = { title: TITLE, text: LABEL };

/** The widest a line of text may be, in pixels. */
const MAX_WIDTH = 132;

/** Where the status begins, from the top, in pixels. Above it is the title's. */
const STATUS_TOP = 92;

/** The room the title has, from the top, in pixels. */
const TITLE_TOP = 6;
const TITLE_HEIGHT = STATUS_TOP - 4 - TITLE_TOP;

/** The sizes a title is tried in, the largest first, and how many lines of each fit. */
const TITLE_SIZES = [
	{ fontSize: 28, rows: 2 },
	{ fontSize: 24, rows: 2 },
	{ fontSize: 20, rows: 3 },
	{ fontSize: 17, rows: 4 },
];

/**
 * How wide the characters from the space to the tilde are in Arial Bold, in thousandths of the font size. The
 * renderer cannot be asked how wide a text comes out, and a title has to be broken into lines before it is drawn.
 */
const WIDTHS = [
	278, 333, 474, 556, 556, 889, 722, 238, 333, 333, 389, 584, 278, 333, 278, 278, 556, 556, 556, 556, 556, 556, 556, 556,
	556, 556, 333, 333, 584, 584, 584, 611, 975, 722, 722, 722, 722, 667, 611, 778, 722, 278, 556, 722, 611, 833, 722, 778,
	667, 778, 722, 667, 611, 722, 667, 944, 667, 667, 611, 333, 278, 333, 584, 556, 333, 556, 611, 556, 611, 556, 333, 611,
	611, 278, 278, 556, 278, 889, 611, 611, 611, 611, 389, 556, 333, 611, 556, 778, 556, 556, 500, 389, 280, 389, 584,
];

const ELLIPSIS = "\u2026";

/** The most of a title or a status that is looked at, in characters: several times what a key can show. */
const MAX_TEXT_LENGTH = 200;

/**
 * Estimates how wide a narrow character is that is not in {@link WIDTHS}.
 * @param character The character.
 * @returns The width in thousandths of the font size: that of the letter an accented one is made of; else the most
 * a capital takes, or what a small letter usually does.
 */
function narrowWidth(character: string): number {
	return WIDTHS[character.normalize("NFD").charCodeAt(0) - 32] ?? (character === character.toLowerCase() ? 611 : 1000);
}

/**
 * Estimates how wide a text is drawn.
 * @param text The text.
 * @param fontSize Font size in pixels.
 * @returns The width in pixels. Exact for the characters of {@link WIDTHS}; an estimate for other narrow characters,
 * see {@link narrowWidth}, and the font size for wide ones, ideographs and emoji among them.
 */
function widthOf(text: string, fontSize: number): number {
	let width = 0;
	for (const character of text) {
		const code = character.codePointAt(0) ?? 0;
		width += WIDTHS[code - 32] ?? (code < 0x1100 && character !== ELLIPSIS ? narrowWidth(character) : 1000);
	}

	return (width * fontSize) / 1000;
}

/**
 * Drops from a text what an image cannot hold: control characters and halves of a surrogate pair, either of which
 * would keep the image from being encoded or drawn. A title is whatever a program made it, and as long: only its
 * beginning is looked at.
 * @param text The text.
 * @returns The text on one line, with single spaces.
 */
export function clean(text: string): string {
	return text
		.slice(0, MAX_TEXT_LENGTH)
		.toWellFormed()
		.replace(/[\p{Cc}\uFFFD]/gu, " ")
		.replace(/\s+/gu, " ")
		.trim();
}

/**
 * Makes text safe to put into the SVG.
 * @param text Text to escape.
 * @returns The text with the characters XML reserves replaced.
 */
function escapeXml(text: string): string {
	return text.replace(/[&<>"']/g, (character) => `&#${character.charCodeAt(0)};`);
}

/**
 * Draws a line of text.
 * @param y Baseline.
 * @param fontSize Font size in pixels.
 * @param fill Colour.
 * @param content The text.
 * @param x Its middle; that of a key unless given.
 * @returns The SVG element.
 */
export function line(y: number, fontSize: number, fill: string, content: string, x = TAB_IMAGE_SIZE / 2): string {
	return (
		`<text x="${x}" y="${y}" text-anchor="middle" font-family="Arial" font-weight="bold" ` +
		`font-size="${fontSize}" fill="${fill}">${escapeXml(content)}</text>`
	);
}

/**
 * Cuts a text down to a width, and marks the cut.
 * @param text The text.
 * @param fontSize Font size in pixels.
 * @returns The text when it fits; otherwise as much of it as fits with an ellipsis after it.
 */
function cut(text: string, fontSize: number): string {
	if (widthOf(text, fontSize) <= MAX_WIDTH) {
		return text;
	}

	// Counted from the start, a character at a time: the text is as long as whoever set it made it.
	const room = MAX_WIDTH - widthOf(ELLIPSIS, fontSize);
	let kept = "";
	let width = 0;
	for (const character of text) {
		width += widthOf(character, fontSize);
		if (width > room) {
			break;
		}

		kept += character;
	}

	return kept.trimEnd() + ELLIPSIS;
}

/**
 * Breaks a title into lines: between words, and within a word after a hyphen, an underscore, a slash, a dot or a
 * colon. A piece that is wider than a line by itself is broken wherever the line ends.
 * @param title The title, cleaned.
 * @param fontSize Font size in pixels.
 * @returns The lines, and how hard the title had to be broken: 0 for between words alone, 1 for within a word,
 * 2 for within a piece of one.
 */
function wrap(title: string, fontSize: number): { lines: string[]; breaks: number } {
	const lines: string[] = [];
	let current = "";
	let breaks = 0;

	for (const word of title.split(" ")) {
		const pieces = word.match(/[^-_/.:]+[-_/.:]*|[-_/.:]+/g) ?? [];
		for (const [index, piece] of pieces.entries()) {
			const joined = current + (index === 0 && current !== "" ? " " : "") + piece;
			if (widthOf(joined, fontSize) <= MAX_WIDTH) {
				current = joined;
				continue;
			}

			if (current !== "") {
				lines.push(current);
				current = "";
			}

			breaks = Math.max(breaks, widthOf(piece, fontSize) > MAX_WIDTH ? 2 : index > 0 ? 1 : 0);
			for (const character of piece) {
				if (current !== "" && widthOf(current + character, fontSize) > MAX_WIDTH) {
					lines.push(current);
					current = "";
				}

				current += character;
			}
		}
	}

	if (current !== "") {
		lines.push(current);
	}

	return { lines, breaks };
}

/**
 * Lays a title out: in the largest size in which it fits with breaks between words alone; failing that in the
 * largest in which it fits with a word broken where it has a joint, then with one broken anywhere; and failing
 * all of that in the smallest, cut off.
 * @param title The title, cleaned.
 * @param sizes The sizes to try, the largest first, and how many lines of each fit.
 * @returns The size and the lines.
 */
export function layOut(title: string, sizes = TITLE_SIZES): { fontSize: number; lines: string[] } {
	const tried = sizes.map((size) => ({ ...size, ...wrap(title, size.fontSize) }));
	for (const allowed of [0, 1, 2]) {
		const fits = tried.find((size) => size.lines.length <= size.rows && size.breaks <= allowed);
		if (fits) {
			return fits;
		}
	}

	const smallest = tried[tried.length - 1];
	const { fontSize } = smallest;
	const lines = smallest.lines.slice(0, smallest.rows);
	lines[lines.length - 1] = cut(lines[lines.length - 1] + ELLIPSIS, fontSize);
	return { fontSize, lines };
}

/**
 * Shortens a tab's title to what tells it from the next one. iTerm puts the name of the program that runs in the
 * tab after the title, in brackets: on a key that is the first thing to go.
 * @param title The title, cleaned.
 * @returns The title without a bracketed word at its end, unless that is all there is.
 */
function shorten(title: string): string {
	return /^(.*\S) \([^\s()]+\)$/u.exec(title)?.[1] ?? title;
}

/**
 * Renders an iTerm Tab key as an SVG: the tab's title, and under it its status, in a colour of its own and filled
 * in when it wants the user.
 *
 * Like the other keys, the drawing sticks to plain shapes and text with explicit coordinates.
 * @param face What to show.
 * @returns The SVG document.
 */
export function renderTabImage(face: TabFace): string {
	const size = TAB_IMAGE_SIZE;
	let background = BACKGROUND;
	let body: string;

	if (face.kind === "none") {
		// A dash where the status will be. Also what Stream Deck shows before the plugin has drawn anything.
		// A key that is tied to a tab says which, so that it can be told from the next while both are empty.
		const number = Number.isSafeInteger(face.number) ? ` ${face.number}` : "";
		body = line(34, 20, DIM, `TAB${number}`) + `<rect x="${size / 2 - 16}" y="92" width="32" height="8" fill="${DIM}"/>`;
	} else if (face.kind === "unreadable") {
		// Something for the user to do is written as legibly as the usage keys write SIGN IN; the rest is dimmed.
		const colour = face.denied ? LABEL : DIM;
		body =
			line(30, 18, colour, "ITERM") +
			(face.denied ? line(84, 20, colour, "NO ACCESS") + line(110, 15, colour, "allow in Settings") : line(92, 24, colour, "NO DATA"));
	} else {
		const name = clean(face.status);
		const known = name.toLowerCase();
		const look = Object.hasOwn(STATUSES, known) ? STATUSES[known] : OTHER_STATUS;
		background = look.key ?? BACKGROUND;

		const { fontSize, lines } = layOut(shorten(clean(face.title)));
		const lineHeight = Math.round(fontSize * 1.15);
		const top = TITLE_TOP + (TITLE_HEIGHT - lines.length * lineHeight) / 2;
		const title = lines.map((content, index) =>
			// Keeps each line optically centred in its share of the height, whatever its size.
			line(Math.round(top + (index + 0.5) * lineHeight + fontSize * 0.36), fontSize, look.title, content),
		);

		// As large as its letters allow: IDLE has room that WORKING has not.
		const word = cut(name.toUpperCase(), 16);
		const wordSize = Math.max(16, Math.min(34, Math.floor(MAX_WIDTH / widthOf(word, 1))));
		const centre = (STATUS_TOP + size) / 2;
		body =
			(look.band ? `<rect x="0" y="${STATUS_TOP}" width="${size}" height="${size - STATUS_TOP}" fill="${look.band}"/>` : "") +
			title.join("") +
			line(Math.round(centre + wordSize * 0.36), wordSize, look.text, word);
	}

	return (
		`<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 ${size} ${size}">` +
		`<rect width="${size}" height="${size}" fill="${background}"/>` +
		body +
		`</svg>`
	);
}
