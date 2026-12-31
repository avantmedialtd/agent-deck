/**
 * Renders the image of the Tile Window dial on the touch strip. Loaded directly by Node.js from
 * `scripts/render-images.ts` as well, so it must stay free of imports and of TypeScript syntax that needs transpiling.
 */

/** What the touch strip shows above the dial. */
export type TileFace =
	/** Nothing has just happened. */
	| { kind: "idle" }
	/** The window went to this half, counted from the left over all displays. */
	| { kind: "tiled"; half: number; screens: number }
	/** Nothing was moved, and why. */
	| { kind: "message"; text: string; hint?: string };

/** Size of the image in pixels: the part of the touch strip that belongs to one dial. */
export const TILE_IMAGE_WIDTH = 200;
export const TILE_IMAGE_HEIGHT = 100;

const OUTLINE = "#8b949e";
const FILL = "#58a6ff";
const TEXT = "#e6edf3";

/**
 * Draws the displays side by side, with the half the window is in filled.
 * @param face What to show.
 * @returns The SVG document.
 */
export function renderTileImage(face: TileFace): string {
	return (
		`<svg xmlns="http://www.w3.org/2000/svg" width="${TILE_IMAGE_WIDTH}" height="${TILE_IMAGE_HEIGHT}" ` +
		`viewBox="0 0 ${TILE_IMAGE_WIDTH} ${TILE_IMAGE_HEIGHT}">${body(face)}</svg>`
	);
}

function body(face: TileFace): string {
	if (face.kind === "message") {
		return face.hint === undefined
			? text(face.text, 57, 20, TEXT)
			: text(face.text, 46, 20, TEXT) + text(face.hint, 70, 14, OUTLINE);
	}

	const screens = face.kind === "tiled" ? face.screens : 1;
	const gap = 8;
	const width = Math.min(84, (176 - gap * (screens - 1)) / screens);
	const height = width * 0.625;
	const left = (TILE_IMAGE_WIDTH - width * screens - gap * (screens - 1)) / 2;
	const top = (TILE_IMAGE_HEIGHT - height) / 2;
	let drawn = "";
	for (let screen = 0; screen < screens; screen++) {
		const x = left + screen * (width + gap);
		if (face.kind === "tiled" && Math.floor(face.half / 2) === screen) {
			const half = x + (face.half % 2) * (width / 2);
			drawn += `<rect x="${half + 3}" y="${top + 3}" width="${width / 2 - 6}" height="${height - 6}" rx="2" fill="${FILL}"/>`;
		}

		drawn += `<rect x="${x}" y="${top}" width="${width}" height="${height}" rx="5" fill="none" stroke="${OUTLINE}" stroke-width="2.5"/>`;
	}

	if (face.kind === "idle") {
		drawn += `<path d="M100 ${top + 8}v${height - 16}" stroke="${OUTLINE}" stroke-width="2.5" stroke-dasharray="5 5"/>`;
	}

	return drawn;
}

function text(value: string, y: number, size: number, colour: string): string {
	return (
		`<text x="100" y="${y}" font-family="-apple-system, Helvetica, Arial, sans-serif" font-size="${size}" ` +
		`font-weight="600" text-anchor="middle" fill="${colour}">${value}</text>`
	);
}
