import { describe, expect, it } from "vitest";

import { renderSpecForgeImage, type SpecForgeFace, type SpecForgeSnapshot } from "./specforge-image";

/** Builds a snapshot with numbers in it; the pull requests are listed unless said otherwise. */
function ok(changes: number, waiting: number, rest: { open?: number; updated?: number; listed?: boolean } = {}): SpecForgeSnapshot {
	return { status: "ok", changes, waiting, open: 0, updated: 0, listed: true, ...rest };
}

/** Extracts the text elements of an SVG, in document order. */
function texts(svg: string): string[] {
	return [...svg.matchAll(/<text[^>]*>([^<]*)<\/text>/g)].map((match) => match[1]);
}

/** Extracts the colour a text is drawn in. */
function colourOf(svg: string, text: string): string | undefined {
	return new RegExp(`fill="(#[0-9a-f]{6})">${text}</text>`).exec(svg)?.[1];
}

describe("renderSpecForgeImage", () => {
	it("is drawn at the high-DPI key size", () => {
		expect(renderSpecForgeImage(ok(0, 0))).toMatch(
			/^<svg xmlns="http:\/\/www\.w3\.org\/2000\/svg" width="144" height="144" viewBox="0 0 144 144">/,
		);
	});

	it("shows the changes in flight and the pull requests waiting, each with its label", () => {
		expect(texts(renderSpecForgeImage(ok(4, 1)))).toEqual(["SPEC", "4", "PR", "1"]);
	});

	it("drops the PR column when nothing is waiting, and centres SPEC on the key", () => {
		const svg = renderSpecForgeImage(ok(4, 0));
		expect(texts(svg)).toEqual(["SPEC", "4"]);
		expect(svg.match(/<text x="72"/g)).toHaveLength(2);
		// No divider either: the background is the only rectangle.
		expect(svg.match(/<rect/g)).toHaveLength(1);
	});

	it("puts the two columns side by side, with a divider between them", () => {
		const svg = renderSpecForgeImage(ok(4, 2));
		expect(svg.match(/<text x="36"/g)).toHaveLength(2);
		expect(svg.match(/<text x="108"/g)).toHaveLength(2);
		expect(svg).toContain(`<rect x="71" y="18" width="2"`);
	});

	it("draws what is waiting in amber, and leaves the background alone", () => {
		const calm = renderSpecForgeImage(ok(4, 0));
		const waiting = renderSpecForgeImage(ok(4, 2));
		expect(colourOf(waiting, "2")).toBe("#f5a623");
		expect(colourOf(waiting, "4")).toBe(colourOf(calm, "4"));
		expect(/<rect width="144" height="144" fill="(#[0-9a-f]{6})"/.exec(waiting)?.[1]).toBe(
			/<rect width="144" height="144" fill="(#[0-9a-f]{6})"/.exec(calm)?.[1],
		);
	});

	it("still shows a pull request that waits while no change is in flight", () => {
		const svg = renderSpecForgeImage(ok(0, 2));
		expect(texts(svg)).toEqual(["SPEC", "0", "PR", "2"]);
		expect(colourOf(svg, "2")).toBe("#f5a623");
		expect(colourOf(svg, "0")).not.toBe(colourOf(svg, "2"));
	});

	it("is dimmer with nothing in flight and nothing waiting than with a change in flight", () => {
		const nothing = renderSpecForgeImage(ok(0, 0));
		const busy = renderSpecForgeImage(ok(1, 0));
		expect(texts(nothing)).toEqual(["SPEC", "0"]);
		expect(colourOf(nothing, "SPEC")).not.toBe(colourOf(busy, "SPEC"));
	});

	it("shrinks the digits as there are more of them, and stops counting at 99", () => {
		const size = (svg: string, text: string): string | undefined =>
			new RegExp(`font-size="(\\d+)" fill="#[0-9a-f]{6}">${text.replace("+", "\\+")}</text>`).exec(svg)?.[1];
		expect(size(renderSpecForgeImage(ok(4, 0)), "4")).toBe("76");
		expect(size(renderSpecForgeImage(ok(12, 0)), "12")).toBe("58");
		const many = renderSpecForgeImage(ok(140, 100));
		expect(texts(many)).toEqual(["SPEC", "99+", "PR", "99+"]);
		expect(size(many, "99+")).toBe("40");
	});

	it("shows its column without a number while nothing has been read", () => {
		const svg = renderSpecForgeImage({ status: "loading" });
		expect(texts(svg)).toEqual(["SPEC"]);
		// A dash where the number will be, as dim as the label.
		expect(svg).toContain(`<rect x="56" y="92" width="32" height="8"`);
		expect(colourOf(svg, "SPEC")).toBe(colourOf(renderSpecForgeImage(ok(0, 0)), "SPEC"));
		expect(svg).not.toBe(renderSpecForgeImage(ok(0, 0)));
	});

	it("says what it is and that SpecForge is out of reach, instead of numbers nobody knows", () => {
		const svg = renderSpecForgeImage({ status: "offline", webOff: false });
		expect(texts(svg)).toEqual(["SPECFORGE", "OFFLINE"]);
	});

	it("says what to switch on when SpecForge's web UI is off, as legibly as a key with numbers", () => {
		const svg = renderSpecForgeImage({ status: "offline", webOff: true });
		expect(texts(svg)).toEqual(["SPECFORGE", "WEB UI", "off in Settings"]);
		expect(colourOf(svg, "WEB UI")).toBe(colourOf(renderSpecForgeImage(ok(1, 0)), "SPEC"));
		expect(colourOf(svg, "WEB UI")).not.toBe(colourOf(renderSpecForgeImage({ status: "offline", webOff: false }), "OFFLINE"));
	});

	it("draws a number that is not a count as the nearest one, never as it came", () => {
		expect(texts(renderSpecForgeImage(ok(2.9, -3)))).toEqual(["SPEC", "2"]);
		expect(texts(renderSpecForgeImage(ok(Number.NaN, Number.POSITIVE_INFINITY)))).toEqual([
			"SPEC",
			"0",
		]);
	});
});

describe.each<["specs" | "updated" | "open", string, (value: number) => SpecForgeSnapshot]>([
	["specs", "SPECS", (value) => ok(value, 0)],
	["updated", "UPDATED PRS", (value) => ok(0, 0, { updated: value })],
	["open", "OPEN PRS", (value) => ok(0, 0, { open: value })],
])("renderSpecForgeImage, as the %s key", (face, label, withValue) => {
	it("shows its one number under its name, in the middle of the key", () => {
		const svg = renderSpecForgeImage(withValue(7), face);
		expect(texts(svg)).toEqual([label, "7"]);
		expect([...svg.matchAll(/<text x="(\d+)"/g)].map((match) => match[1])).toEqual(["72", "72"]);
		expect(svg).toMatch(/^<svg xmlns="http:\/\/www.w3.org\/2000\/svg" width="144" height="144" /);
	});

	it("shows none of the other numbers", () => {
		const all: SpecForgeSnapshot = { status: "ok", changes: 11, waiting: 22, open: 33, updated: 44, listed: true };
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
		expect(sizeOf(7)).toBeGreaterThan(sizeOf(42));
		expect(sizeOf(42)).toBeGreaterThan(sizeOf(420));
		expect(texts(renderSpecForgeImage(withValue(99), face))).toEqual([label, "99"]);
		expect(texts(renderSpecForgeImage(withValue(100), face))).toEqual([label, "99+"]);
	});

	it("keeps its name, without a number, while nothing has been read", () => {
		const svg = renderSpecForgeImage({ status: "loading" }, face);
		expect(texts(svg)).toEqual([label]);
		expect(svg).toContain(`<rect x="56" y="92" width="32" height="8"`);
	});

	it("keeps its name when SpecForge is out of reach, so it can be told from the key beside it", () => {
		expect(texts(renderSpecForgeImage({ status: "offline", webOff: false }, face))).toEqual([label, "OFFLINE"]);
		expect(texts(renderSpecForgeImage({ status: "offline", webOff: true }, face))).toEqual([label, "WEB UI", "off in Settings"]);
	});

	it("draws a number that is not a count as the nearest one, never as it came", () => {
		expect(texts(renderSpecForgeImage(withValue(2.9), face))).toEqual([label, "2"]);
		expect(texts(renderSpecForgeImage(withValue(-3), face))).toEqual([label, "0"]);
		expect(texts(renderSpecForgeImage(withValue(Number.NaN), face))).toEqual([label, "0"]);
	});
});

describe("the keys that count pull requests", () => {
	it.each<[SpecForgeFace, string]>([
		["updated", "UPDATED PRS"],
		["open", "OPEN PRS"],
	])("show a dash, not a zero, when no provider lists pull requests (%s)", (face, label) => {
		const svg = renderSpecForgeImage(ok(4, 0, { open: 0, updated: 0, listed: false }), face);
		expect(texts(svg)).toEqual([label]);
		expect(svg).toContain(`<rect x="56" y="92" width="32" height="8"`);
		expect(svg).not.toBe(renderSpecForgeImage(ok(4, 0, { listed: true }), face));
	});

	it("shows a dash on Updated PRs alone when SpecForge does not tell which are updated", () => {
		const untold: SpecForgeSnapshot = { status: "ok", changes: 4, waiting: 1, open: 3, updated: undefined, listed: true };
		const svg = renderSpecForgeImage(untold, "updated");
		expect(texts(svg)).toEqual(["UPDATED PRS"]);
		expect(svg).toContain(`<rect x="56" y="92" width="32" height="8"`);
		// As dim as with nothing to count, and not a zero.
		expect(svg).not.toBe(renderSpecForgeImage({ ...untold, updated: 0 }, "updated"));
		expect(svg).toBe(renderSpecForgeImage({ ...untold, listed: false }, "updated"));

		expect(texts(renderSpecForgeImage(untold, "open"))).toEqual(["OPEN PRS", "3"]);
		expect(texts(renderSpecForgeImage(untold, "specs"))).toEqual(["SPECS", "4"]);
		expect(texts(renderSpecForgeImage(untold, "summary"))).toEqual(["SPEC", "4", "PR", "1"]);
	});

	it("leave the changes in flight on the keys that count those, which need no provider", () => {
		const unlisted = ok(4, 0, { listed: false });
		expect(texts(renderSpecForgeImage(unlisted, "specs"))).toEqual(["SPECS", "4"]);
		expect(texts(renderSpecForgeImage(unlisted, "summary"))).toEqual(["SPEC", "4"]);
	});

	it("draw what is updated and what is open in colours of their own, and neither in the amber of what waits", () => {
		const all: SpecForgeSnapshot = { status: "ok", changes: 1, waiting: 2, open: 3, updated: 4, listed: true };
		const colours = [
			colourOf(renderSpecForgeImage(all, "summary"), "1"),
			colourOf(renderSpecForgeImage(all, "summary"), "2"),
			colourOf(renderSpecForgeImage(all, "open"), "3"),
			colourOf(renderSpecForgeImage(all, "updated"), "4"),
		];
		expect(new Set(colours).size).toBe(4);
		expect(colourOf(renderSpecForgeImage(all, "specs"), "1")).toBe(colours[0]);
	});
});

describe("the key with both numbers", () => {
	it("is what is drawn when no face is asked for", () => {
		const all: SpecForgeSnapshot = { status: "ok", changes: 1, waiting: 2, open: 3, updated: 4, listed: true };
		expect(renderSpecForgeImage(all)).toBe(renderSpecForgeImage(all, "summary"));
		expect(texts(renderSpecForgeImage(all))).toEqual(["SPEC", "1", "PR", "2"]);
	});

	it("shows the pull requests that wait whether or not any is updated or open", () => {
		expect(renderSpecForgeImage(ok(1, 2, { open: 9, updated: 9 }))).toBe(renderSpecForgeImage(ok(1, 2)));
	});
});
