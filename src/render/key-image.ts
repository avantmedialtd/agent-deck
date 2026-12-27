/**
 * Renders the image of the Agents key. Loaded directly by Node.js from `scripts/render-images.ts` as well, so it
 * must stay free of imports and of TypeScript syntax that needs transpiling.
 */

/** What the key shows. */
export type KeyCounts = {
	/** Sessions with a turn in progress. */
	running: number;

	/** Sessions blocked on the user. Not drawn when zero. */
	waiting: number;

	/** Sessions of any state. */
	total: number;
};

/**
 * Edge of the image in pixels: the high-DPI size of a key. The image is a vector, so Stream Deck scales it to
 * whatever the device needs (72 on a standard key).
 */
export const KEY_IMAGE_SIZE = 144;

const PALETTE = {
	/** Nothing needs attention. */
	calm: { background: "#0d1117", label: "#8b949e", divider: "#21262d", running: "#3fd97f", waiting: "#f5a623", zero: "#4d5661" },
	/** At least one session is waiting: the whole key turns amber. */
	alert: { background: "#f5a623", label: "#3d2800", divider: "#c27f0e", running: "#0b4d26", waiting: "#1a1000", zero: "#8a5a06" },
	/** No sessions at all. */
	dim: { background: "#0d1117", label: "#3b424b", divider: "#161b22", running: "#3b424b", waiting: "#3b424b", zero: "#3b424b" },
};

/**
 * Renders the key as an SVG.
 *
 * The drawing sticks to plain shapes and text with explicit coordinates: Stream Deck's renderer supports a subset
 * of SVG, so no style sheets, filters or baseline alignment.
 * @param counts Numbers to show.
 * @returns The SVG document.
 */
export function renderKeyImage(counts: KeyCounts): string {
	const palette = counts.total === 0 ? PALETTE.dim : counts.waiting > 0 ? PALETTE.alert : PALETTE.calm;
	const size = KEY_IMAGE_SIZE;
	const half = size / 2;

	const column = (centre: number, label: string, value: number, colour: string, hideZero = false): string => {
		const heading =
			`<text x="${centre}" y="34" text-anchor="middle" font-family="Arial" font-weight="bold" font-size="20" ` +
			`fill="${palette.label}">${label}</text>`;
		if (value === 0 && hideZero) {
			return heading;
		}

		const text = value > 99 ? "99+" : String(value);
		const fontSize = text.length === 1 ? 76 : text.length === 2 ? 58 : 40;
		// Keep the digits optically centred in the space below the label, whatever their size.
		const baseline = 86 + Math.round(fontSize * 0.36);
		return (
			heading +
			`<text x="${centre}" y="${baseline}" text-anchor="middle" font-family="Arial" font-weight="bold" ` +
			`font-size="${fontSize}" fill="${value === 0 ? palette.zero : colour}">${text}</text>`
		);
	};

	return (
		`<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 ${size} ${size}">` +
		`<rect width="${size}" height="${size}" fill="${palette.background}"/>` +
		`<rect x="${half - 1}" y="18" width="2" height="${size - 36}" fill="${palette.divider}"/>` +
		column(half / 2, "RUN", counts.running, palette.running) +
		// Nobody waiting needs no number: the column stays empty until a session is.
		column(half + half / 2, "WAIT", counts.waiting, palette.waiting, true) +
		`</svg>`
	);
}

/**
 * Encodes an SVG for `setImage`.
 * @param svg The SVG document.
 * @returns A data URL.
 */
export function toDataUrl(svg: string): string {
	return `data:image/svg+xml,${encodeURIComponent(svg)}`;
}
