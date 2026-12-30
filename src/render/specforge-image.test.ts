import { describe, expect, it } from "vitest";

import { renderSpecForgeImage, type SpecForgeFace, type SpecForgeSnapshot } from "./specforge-image";

/** Builds a snapshot with numbers in it; the pull requests are listed unless said otherwise. */
function ok(changes: number, rest: { open?: number; updated?: number; listed?: boolean } = {}): SpecForgeSnapshot {
	return { status: "ok", changes, open: 0, updated: 0, listed: true, ...rest };
}

/** Extracts the text elements of an SVG, in document order. */
function texts(svg: string): string[] {
	return [...svg.matchAll(/<text[^>]*>([^<]*)<\/text>/g)].map((match) => match[1]);
}

/** Extracts the colour a text is drawn in. */
function colourOf(svg: string, text: string): string | undefined {
	return new RegExp(`fill="(#[0-9a-f]{6})">${text}</text>`).exec(svg)?.[1];
}

describe.each<[SpecForgeFace, string, (value: number) => SpecForgeSnapshot]>([
	["specs", "SPECS", (value) => ok(value)],
	["updated", "UPDATED PRS", (value) => ok(0, { updated: value })],
	["open", "OPEN PRS", (value) => ok(0, { open: value })],
])("renderSpecForgeImage, as the %s key", (face, label, withValue) => {
	it("is drawn at the high-DPI key size", () => {
		expect(renderSpecForgeImage(withValue(7), face)).toMatch(
			/^<svg xmlns="http:\/\/www\.w3\.org\/2000\/svg" width="144" height="144" viewBox="0 0 144 144">/,
		);
	});

	it("shows its one number under its name, in the middle of the key", () => {
		const svg = renderSpecForgeImage(withValue(7), face);
		expect(texts(svg)).toEqual([label, "7"]);
		expect([...svg.matchAll(/<text x="(\d+)"/g)].map((match) => match[1])).toEqual(["72", "72"]);
		// Nothing else is drawn: the background is the only rectangle.
		expect(svg.match(/<rect/g)).toHaveLength(1);
	});

	it("shows none of the other numbers", () => {
		const all: SpecForgeSnapshot = { status: "ok", changes: 11, open: 33, updated: 44, listed: true };
		const shown = texts(renderSpecForgeImage(all, face));
		expect(shown).toHaveLength(2);
		expect(shown[1]).toBe({ specs: "11", updated: "44", open: "33" }[face]);
	});

	it("is dimmer at zero than with something to count", () => {
		const zero = renderSpecForgeImage(withValue(0), face);
		expect(texts(zero)).toEqual([label, "0"]);
		expect(colourOf(zero, label)).not.toBe(colourOf(renderSpecForgeImage(withValue(1), face), label));
		expect(colourOf(zero, "0")).toBe(colourOf(zero, label));
	});

	it("shrinks the digits as there are more of them, and stops counting at 99", () => {
		const sizeOf = (value: number): number => Number(/font-size="(\d+)" fill="#[0-9a-f]{6}">[\d+]+</.exec(renderSpecForgeImage(withValue(value), face))?.[1]);
		expect([7, 42, 420].map(sizeOf)).toEqual([76, 58, 40]);
		expect(texts(renderSpecForgeImage(withValue(99), face))).toEqual([label, "99"]);
		expect(texts(renderSpecForgeImage(withValue(100), face))).toEqual([label, "99+"]);
	});

	it("keeps its name, without a number, while nothing has been read", () => {
		const svg = renderSpecForgeImage({ status: "loading" }, face);
		expect(texts(svg)).toEqual([label]);
		// A dash where the number will be, as dim as a key with nothing to count.
		const dim = colourOf(renderSpecForgeImage(withValue(0), face), label);
		expect(colourOf(svg, label)).toBe(dim);
		expect(svg).toContain(`<rect x="56" y="92" width="32" height="8" fill="${dim}"/>`);
	});

	it("keeps its name when SpecForge is out of reach, so it can be told from the key beside it", () => {
		expect(texts(renderSpecForgeImage({ status: "offline", webOff: false }, face))).toEqual([label, "OFFLINE"]);
		expect(texts(renderSpecForgeImage({ status: "offline", webOff: true }, face))).toEqual([label, "WEB UI", "off in Settings"]);
	});

	it("says what to switch on when SpecForge's web UI is off as legibly as it shows a number, unlike OFFLINE", () => {
		const svg = renderSpecForgeImage({ status: "offline", webOff: true }, face);
		expect(colourOf(svg, "WEB UI")).toBe(colourOf(renderSpecForgeImage(withValue(1), face), label));
		expect(colourOf(svg, "WEB UI")).not.toBe(colourOf(renderSpecForgeImage({ status: "offline", webOff: false }, face), "OFFLINE"));
	});

	it("draws a number that is not a count as the nearest one, never as it came", () => {
		expect(texts(renderSpecForgeImage(withValue(2.9), face))).toEqual([label, "2"]);
		expect(texts(renderSpecForgeImage(withValue(-3), face))).toEqual([label, "0"]);
		expect(texts(renderSpecForgeImage(withValue(Number.NaN), face))).toEqual([label, "0"]);
		expect(texts(renderSpecForgeImage(withValue(Number.POSITIVE_INFINITY), face))).toEqual([label, "0"]);
	});
});

describe("the keys that count pull requests", () => {
	it.each<[SpecForgeFace, string]>([
		["updated", "UPDATED PRS"],
		["open", "OPEN PRS"],
	])("show a dash, not a zero, when no provider lists pull requests (%s)", (face, label) => {
		const svg = renderSpecForgeImage(ok(4, { open: 0, updated: 0, listed: false }), face);
		expect(texts(svg)).toEqual([label]);
		expect(svg).toContain(`<rect x="56" y="92" width="32" height="8"`);
		expect(svg).not.toBe(renderSpecForgeImage(ok(4, { listed: true }), face));
	});

	it("shows a dash on Updated PRs alone when SpecForge does not tell which are updated", () => {
		const untold: SpecForgeSnapshot = { status: "ok", changes: 4, open: 3, updated: undefined, listed: true };
		const svg = renderSpecForgeImage(untold, "updated");
		expect(texts(svg)).toEqual(["UPDATED PRS"]);
		expect(svg).toContain(`<rect x="56" y="92" width="32" height="8"`);
		// As dim as with nothing to count, and not a zero.
		expect(svg).not.toBe(renderSpecForgeImage({ ...untold, updated: 0 }, "updated"));
		expect(svg).toBe(renderSpecForgeImage({ ...untold, listed: false }, "updated"));

		expect(texts(renderSpecForgeImage(untold, "open"))).toEqual(["OPEN PRS", "3"]);
		expect(texts(renderSpecForgeImage(untold, "specs"))).toEqual(["SPECS", "4"]);
	});

	it("leave the changes in flight on the key that counts those, which needs no provider", () => {
		expect(texts(renderSpecForgeImage(ok(4, { listed: false }), "specs"))).toEqual(["SPECS", "4"]);
	});
});

describe("the SpecForge keys together", () => {
	it("each draw their number in a colour of its own, and none in the amber of what waits on the user", () => {
		const all: SpecForgeSnapshot = { status: "ok", changes: 1, open: 3, updated: 4, listed: true };
		const colours = [
			colourOf(renderSpecForgeImage(all, "specs"), "1"),
			colourOf(renderSpecForgeImage(all, "open"), "3"),
			colourOf(renderSpecForgeImage(all, "updated"), "4"),
		];
		expect(new Set(colours).size).toBe(3);
		expect(colours).not.toContain("#f5a623");
	});
});
