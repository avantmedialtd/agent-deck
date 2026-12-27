/**
 * Renders the image of the Agents key. Loaded directly by Node.js from `scripts/render-images.ts` as well, so it
 * must stay free of imports and of TypeScript syntax that needs transpiling.
 */

/** What the key shows. */
export type KeyCounts = {
	/** Sessions with a turn in progress. */
	running: number;

	/** Sessions blocked on the user. The WAIT column is only drawn when there are any. */
	waiting: number;

	/**
	 * Idle sessions that hold a reply nobody has looked at. The NEW column is only drawn when there are any;
	 * leaving the number out says there are none.
	 */
	unseen?: number;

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
	calm: {
		background: "#0d1117",
		label: "#8b949e",
		divider: "#21262d",
		running: "#3fd97f",
		waiting: "#f5a623",
		unseen: "#58a6ff",
		zero: "#4d5661",
	},
	/** At least one session is waiting: the whole key turns amber. */
	alert: {
		background: "#f5a623",
		label: "#3d2800",
		divider: "#c27f0e",
		running: "#0b4d26",
		waiting: "#1a1000",
		unseen: "#0b2f6b",
		zero: "#8a5a06",
	},
	/** No sessions at all. */
	dim: {
		background: "#0d1117",
		label: "#3b424b",
		divider: "#161b22",
		running: "#3b424b",
		waiting: "#3b424b",
		unseen: "#3b424b",
		zero: "#3b424b",
	},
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

	// A column with nothing to say is left out, and the others share the key: RUN alone takes all of it.
	const columns: [label: string, value: number, colour: string][] = [["RUN", counts.running, palette.running]];
	if (counts.waiting > 0) {
		columns.push(["WAIT", counts.waiting, palette.waiting]);
	}
	if ((counts.unseen ?? 0) > 0) {
		columns.push(["NEW", counts.unseen ?? 0, palette.unseen]);
	}

	// Three columns are a third narrower than two, and so is what is written in them.
	const narrow = columns.length > 2;
	const width = size / columns.length;

	const column = (centre: number, label: string, value: number, colour: string): string => {
		const text = value > 99 ? "99+" : String(value);
		const fontSize = (narrow ? [54, 38, 26] : [76, 58, 40])[text.length - 1];
		// Keep the digits optically centred in the space below the label, whatever their size.
		const baseline = 86 + Math.round(fontSize * 0.36);
		return (
			`<text x="${centre}" y="34" text-anchor="middle" font-family="Arial" font-weight="bold" ` +
			`font-size="${narrow ? 15 : 20}" fill="${palette.label}">${label}</text>` +
			`<text x="${centre}" y="${baseline}" text-anchor="middle" font-family="Arial" font-weight="bold" ` +
			`font-size="${fontSize}" fill="${value === 0 ? palette.zero : colour}">${text}</text>`
		);
	};

	const dividers = columns
		.slice(1)
		.map((_, index) => `<rect x="${width * (index + 1) - 1}" y="18" width="2" height="${size - 36}" fill="${palette.divider}"/>`);

	return (
		`<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 ${size} ${size}">` +
		`<rect width="${size}" height="${size}" fill="${palette.background}"/>` +
		dividers.join("") +
		columns.map(([label, value, colour], index) => column(width * (index + 0.5), label, value, colour)).join("") +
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
