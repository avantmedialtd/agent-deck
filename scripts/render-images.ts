/**
 * Regenerates the static images of the plugin (icons, and the key image Stream Deck shows before the plugin has
 * drawn one). The results are committed, so this only needs running when the artwork changes.
 *
 *   node scripts/render-images.ts
 *
 * Requires `rsvg-convert` (brew install librsvg) for the PNG files.
 */
import { spawnSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

import { PLUGIN_UUID } from "../src/config.ts";
import { KEY_IMAGE_SIZE, renderKeyImage } from "../src/render/key-image.ts";

const root = join(import.meta.dirname, "..", `${PLUGIN_UUID}.sdPlugin`, "imgs");

/**
 * Draws the plugin's glyph, a terminal window with a prompt, on a 28-unit grid.
 * @param colour Stroke colour.
 * @returns SVG elements.
 */
function glyph(colour: string): string {
	return (
		`<g fill="none" stroke="${colour}" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round">` +
		`<rect x="3" y="5" width="22" height="18" rx="3.5"/>` +
		`<path d="M8.5 11l4 3.5-4 3.5"/>` +
		`<path d="M15 18.5h5"/>` +
		`</g>`
	);
}

/**
 * Wraps the glyph in a square, monochrome icon, as Stream Deck expects for action and category icons.
 * @param size Edge of the icon in pixels.
 * @returns The SVG document.
 */
function icon(size: number): string {
	return `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 28 28">${glyph("#FFFFFF")}</svg>`;
}

/**
 * Draws the plugin's icon for the plugin list and Marketplace.
 * @returns The SVG document.
 */
function marketplace(): string {
	return (
		`<svg xmlns="http://www.w3.org/2000/svg" width="256" height="256" viewBox="0 0 256 256">` +
		`<rect width="256" height="256" rx="48" fill="#0d1117"/>` +
		`<g transform="translate(44 30) scale(6)">${glyph("#e6edf3")}</g>` +
		`<circle cx="100" cy="212" r="16" fill="#3fd97f"/>` +
		`<circle cx="156" cy="212" r="16" fill="#f5a623"/>` +
		`</svg>`
	);
}

/**
 * Writes an SVG file.
 * @param path Path relative to the images folder.
 * @param svg The SVG document.
 */
function writeSvg(path: string, svg: string): void {
	const file = join(root, path);
	mkdirSync(dirname(file), { recursive: true });
	writeFileSync(file, `${svg}\n`);
	console.log(`wrote ${path}`);
}

/**
 * Renders an SVG to a PNG file.
 * @param path Path relative to the images folder.
 * @param svg The SVG document.
 * @param size Edge of the PNG in pixels.
 */
function writePng(path: string, svg: string, size: number): void {
	const file = join(root, path);
	mkdirSync(dirname(file), { recursive: true });
	const result = spawnSync("rsvg-convert", ["-w", String(size), "-h", String(size), "-o", file], { input: svg });
	if (result.status !== 0) {
		console.error(`Failed to render ${path}: ${result.error?.message ?? result.stderr}`);
		process.exit(1);
	}
	console.log(`wrote ${path}`);
}

// Action and category icons may be SVG, and scale to both sizes Stream Deck asks for.
writeSvg("actions/agents/icon.svg", icon(20));
writeSvg("plugin/category-icon.svg", icon(28));

// The plugin icon must be PNG.
writePng("plugin/marketplace.png", marketplace(), 256);
writePng("plugin/marketplace@2x.png", marketplace(), 512);

// What a key shows until the plugin draws it: the same image as "no sessions", at both key sizes.
const idleKey = renderKeyImage({ running: 0, waiting: 0, total: 0 });
writePng("actions/agents/key.png", idleKey, KEY_IMAGE_SIZE / 2);
writePng("actions/agents/key@2x.png", idleKey, KEY_IMAGE_SIZE);
