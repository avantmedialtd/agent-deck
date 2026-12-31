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

import { PLUGIN_UUID, USAGE_PROVIDERS } from "../src/config.ts";
import { KEY_IMAGE_SIZE, renderKeyImage } from "../src/render/key-image.ts";
import { renderSpecForgeImage, SPECFORGE_IMAGE_SIZE } from "../src/render/specforge-image.ts";
import { renderTabImage, TAB_IMAGE_SIZE } from "../src/render/tab-image.ts";
import { renderUsageImage, USAGE_IMAGE_SIZE } from "../src/render/usage-image.ts";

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
 * Draws the glyph of the usage keys, two meters that are partly full, on a 28-unit grid.
 * @param colour Stroke and fill colour.
 * @returns SVG elements.
 */
function meters(colour: string): string {
	return (
		`<g fill="none" stroke="${colour}" stroke-width="2.2" stroke-linejoin="round">` +
		`<rect x="3" y="6" width="22" height="6" rx="3"/>` +
		`<rect x="3" y="16" width="22" height="6" rx="3"/>` +
		`</g>` +
		`<rect x="3" y="6" width="15" height="6" rx="3" fill="${colour}"/>` +
		`<rect x="3" y="16" width="9" height="6" rx="3" fill="${colour}"/>`
	);
}

/**
 * Draws the glyph of the Active Specs key, a sheet with a task that is ticked off and one that is not, on a
 * 28-unit grid.
 * @param colour Stroke colour.
 * @returns SVG elements.
 */
function sheet(colour: string): string {
	return (
		`<g fill="none" stroke="${colour}" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round">` +
		`<rect x="5" y="3" width="18" height="22" rx="3"/>` +
		`<path d="M9 10.5l1.8 1.8 3.2-3.6"/>` +
		`<path d="M17 10.5h2"/>` +
		`<path d="M9.5 18h9.5"/>` +
		`</g>`
	);
}

/**
 * Draws the glyph of the keys that count pull requests, a branch that is led back into the one it left, on a
 * 28-unit grid.
 * @param colour Stroke colour.
 * @returns SVG elements.
 */
function pullRequest(colour: string): string {
	return (
		`<g fill="none" stroke="${colour}" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round">` +
		`<circle cx="8" cy="7" r="3"/>` +
		`<circle cx="8" cy="21" r="3"/>` +
		`<circle cx="20" cy="21" r="3"/>` +
		`<path d="M8 10v8"/>` +
		`<path d="M20 18v-6a5 5 0 0 0-5-5h-1.5"/>` +
		`<path d="M16.5 4l-3 3 3 3"/>` +
		`</g>`
	);
}

/**
 * Draws the glyph of the iTerm Tab key, a window with a tab bar of which one tab is selected, on a 28-unit grid.
 * @param colour Stroke and fill colour.
 * @returns SVG elements.
 */
function tabs(colour: string): string {
	return (
		`<g fill="none" stroke="${colour}" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round">` +
		`<rect x="3" y="5" width="22" height="18" rx="3.5"/>` +
		`<path d="M3 12h22"/>` +
		`<path d="M17.5 17.5h3"/>` +
		`</g>` +
		`<rect x="6" y="7.5" width="7" height="4.5" rx="1" fill="${colour}"/>`
	);
}

/**
 * Draws the glyph of the Tile Window dial, a screen of which one half is filled, on a 28-unit grid.
 * @param colour Stroke and fill colour.
 * @returns SVG elements.
 */
function halves(colour: string): string {
	return (
		`<rect x="3" y="5" width="22" height="18" rx="3.5" fill="none" stroke="${colour}" stroke-width="2.2"/>` +
		`<rect x="14" y="8" width="8" height="12" rx="1" fill="${colour}"/>`
	);
}

/**
 * Draws the glyph of the Switch App dial, a window in front of another, on a 28-unit grid.
 * @param colour Stroke and fill colour.
 * @returns SVG elements.
 */
function stack(colour: string): string {
	return (
		`<path d="M8 9V7a3 3 0 0 1 3-3h11a3 3 0 0 1 3 3v8a3 3 0 0 1-3 3h-1" fill="none" stroke="${colour}" stroke-width="2.2" ` +
		`stroke-linecap="round"/>` +
		`<rect x="3" y="11" width="16" height="13" rx="3" fill="${colour}"/>`
	);
}

/**
 * Draws the glyph of the Monitor Input key, a monitor with an arrow going into it, on a 28-unit grid.
 * @param colour Stroke colour.
 * @returns SVG elements.
 */
function monitorInput(colour: string): string {
	return (
		`<g fill="none" stroke="${colour}" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round">` +
		`<rect x="3" y="4" width="22" height="15" rx="3"/>` +
		`<path d="M14 19v5M9 24.5h10"/>` +
		`<path d="M8.5 11.5h10M15 8l3.5 3.5L15 15"/>` +
		`</g>`
	);
}

/**
 * Wraps a glyph in a square, monochrome icon, as Stream Deck expects for action and category icons.
 * @param size Edge of the icon in pixels.
 * @param draw Draws the glyph in a colour.
 * @returns The SVG document.
 */
function icon(size: number, draw: (colour: string) => string = glyph): string {
	return `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 28 28">${draw("#FFFFFF")}</svg>`;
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

// The iTerm Tab key, until iTerm has been asked: a key without a tab.
const noTabKey = renderTabImage({ kind: "none" });
writeSvg("actions/iterm-tab/icon.svg", icon(20, tabs));
writePng("actions/iterm-tab/key.png", noTabKey, TAB_IMAGE_SIZE / 2);
writePng("actions/iterm-tab/key@2x.png", noTabKey, TAB_IMAGE_SIZE);

// The usage keys, until their first reading: the windows they will show, still empty.
for (const [folder, provider] of [
	["claude-usage", USAGE_PROVIDERS.claude],
	["chatgpt-usage", USAGE_PROVIDERS.chatGpt],
] as const) {
	const emptyKey = renderUsageImage(provider, { status: "loading", stale: false, windows: [] }, 0);
	writeSvg(`actions/${folder}/icon.svg`, icon(20, meters));
	writePng(`actions/${folder}/key.png`, emptyKey, USAGE_IMAGE_SIZE / 2);
	writePng(`actions/${folder}/key@2x.png`, emptyKey, USAGE_IMAGE_SIZE);
}

// The SpecForge keys, until the server has answered: what each always shows, without a number.
for (const [folder, face, draw] of [
	["specforge-specs", "specs", sheet],
	["specforge-updated-prs", "updated", pullRequest],
	["specforge-open-prs", "open", pullRequest],
] as const) {
	const unreadKey = renderSpecForgeImage({ status: "loading" }, face);
	writeSvg(`actions/${folder}/icon.svg`, icon(20, draw));
	writePng(`actions/${folder}/key.png`, unreadKey, SPECFORGE_IMAGE_SIZE / 2);
	writePng(`actions/${folder}/key@2x.png`, unreadKey, SPECFORGE_IMAGE_SIZE);
}

// The Tile Window dial. It draws on the touch strip; the key image only stands for it in Stream Deck's own window.
const tileKey = `<svg xmlns="http://www.w3.org/2000/svg" width="144" height="144" viewBox="0 0 28 28">${halves("#e6edf3")}</svg>`;
writeSvg("actions/tile-window/icon.svg", icon(20, halves));
writePng("actions/tile-window/key.png", tileKey, 72);
writePng("actions/tile-window/key@2x.png", tileKey, 144);

// The Switch App dial. Between two turns its touch strip shows the glyph too, in the size its layout has room for.
const switchKey = `<svg xmlns="http://www.w3.org/2000/svg" width="144" height="144" viewBox="0 0 28 28">${stack("#e6edf3")}</svg>`;
writeSvg("actions/switch-app/icon.svg", icon(20, stack));
writePng("actions/switch-app/key.png", switchKey, 72);
writePng("actions/switch-app/key@2x.png", switchKey, 144);
writePng("actions/switch-app/dial.png", switchKey.replace(stack("#e6edf3"), stack("#8b949e")), 56);

// The Monitor Input key, until the plugin has read what it is set to; and the Switch Input dial, whose key image only
// stands for it in Stream Deck's own window.
const inputKey = `<svg xmlns="http://www.w3.org/2000/svg" width="144" height="144" viewBox="0 0 28 28">${monitorInput("#e6edf3")}</svg>`;
for (const folder of ["monitor-input", "switch-input"]) {
	writeSvg(`actions/${folder}/icon.svg`, icon(20, monitorInput));
	writePng(`actions/${folder}/key.png`, inputKey, 72);
	writePng(`actions/${folder}/key@2x.png`, inputKey, 144);
}
