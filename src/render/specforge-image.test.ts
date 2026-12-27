import { describe, expect, it } from "vitest";

import { renderSpecForgeImage } from "./specforge-image";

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
		expect(renderSpecForgeImage({ status: "ok", changes: 0, waiting: 0 })).toMatch(
			/^<svg xmlns="http:\/\/www\.w3\.org\/2000\/svg" width="144" height="144" viewBox="0 0 144 144">/,
		);
	});

	it("shows the changes in flight and the pull requests waiting, each with its label", () => {
		expect(texts(renderSpecForgeImage({ status: "ok", changes: 4, waiting: 1 }))).toEqual(["SPEC", "4", "PR", "1"]);
	});

	it("drops the PR column when nothing is waiting, and centres SPEC on the key", () => {
		const svg = renderSpecForgeImage({ status: "ok", changes: 4, waiting: 0 });
		expect(texts(svg)).toEqual(["SPEC", "4"]);
		expect(svg.match(/<text x="72"/g)).toHaveLength(2);
		// No divider either: the background is the only rectangle.
		expect(svg.match(/<rect/g)).toHaveLength(1);
	});

	it("puts the two columns side by side, with a divider between them", () => {
		const svg = renderSpecForgeImage({ status: "ok", changes: 4, waiting: 2 });
		expect(svg.match(/<text x="36"/g)).toHaveLength(2);
		expect(svg.match(/<text x="108"/g)).toHaveLength(2);
		expect(svg).toContain(`<rect x="71" y="18" width="2"`);
	});

	it("draws what is waiting in amber, and leaves the background alone", () => {
		const calm = renderSpecForgeImage({ status: "ok", changes: 4, waiting: 0 });
		const waiting = renderSpecForgeImage({ status: "ok", changes: 4, waiting: 2 });
		expect(colourOf(waiting, "2")).toBe("#f5a623");
		expect(colourOf(waiting, "4")).toBe(colourOf(calm, "4"));
		expect(/<rect width="144" height="144" fill="(#[0-9a-f]{6})"/.exec(waiting)?.[1]).toBe(
			/<rect width="144" height="144" fill="(#[0-9a-f]{6})"/.exec(calm)?.[1],
		);
	});

	it("still shows a pull request that waits while no change is in flight", () => {
		const svg = renderSpecForgeImage({ status: "ok", changes: 0, waiting: 2 });
		expect(texts(svg)).toEqual(["SPEC", "0", "PR", "2"]);
		expect(colourOf(svg, "2")).toBe("#f5a623");
		expect(colourOf(svg, "0")).not.toBe(colourOf(svg, "2"));
	});

	it("is dimmer with nothing in flight and nothing waiting than with a change in flight", () => {
		const nothing = renderSpecForgeImage({ status: "ok", changes: 0, waiting: 0 });
		const busy = renderSpecForgeImage({ status: "ok", changes: 1, waiting: 0 });
		expect(texts(nothing)).toEqual(["SPEC", "0"]);
		expect(colourOf(nothing, "SPEC")).not.toBe(colourOf(busy, "SPEC"));
	});

	it("shrinks the digits as there are more of them, and stops counting at 99", () => {
		const size = (svg: string, text: string): string | undefined =>
			new RegExp(`font-size="(\\d+)" fill="#[0-9a-f]{6}">${text.replace("+", "\\+")}</text>`).exec(svg)?.[1];
		expect(size(renderSpecForgeImage({ status: "ok", changes: 4, waiting: 0 }), "4")).toBe("76");
		expect(size(renderSpecForgeImage({ status: "ok", changes: 12, waiting: 0 }), "12")).toBe("58");
		const many = renderSpecForgeImage({ status: "ok", changes: 140, waiting: 100 });
		expect(texts(many)).toEqual(["SPEC", "99+", "PR", "99+"]);
		expect(size(many, "99+")).toBe("40");
	});

	it("shows its column without a number while nothing has been read", () => {
		const svg = renderSpecForgeImage({ status: "loading" });
		expect(texts(svg)).toEqual(["SPEC"]);
		// A dash where the number will be, as dim as the label.
		expect(svg).toContain(`<rect x="56" y="92" width="32" height="8"`);
		expect(colourOf(svg, "SPEC")).toBe(colourOf(renderSpecForgeImage({ status: "ok", changes: 0, waiting: 0 }), "SPEC"));
		expect(svg).not.toBe(renderSpecForgeImage({ status: "ok", changes: 0, waiting: 0 }));
	});

	it("says what it is and that SpecForge is out of reach, instead of numbers nobody knows", () => {
		const svg = renderSpecForgeImage({ status: "offline", webOff: false });
		expect(texts(svg)).toEqual(["SPECFORGE", "OFFLINE"]);
	});

	it("says what to switch on when SpecForge's web UI is off, as legibly as a key with numbers", () => {
		const svg = renderSpecForgeImage({ status: "offline", webOff: true });
		expect(texts(svg)).toEqual(["SPECFORGE", "WEB UI", "off in Settings"]);
		expect(colourOf(svg, "WEB UI")).toBe(colourOf(renderSpecForgeImage({ status: "ok", changes: 1, waiting: 0 }), "SPEC"));
		expect(colourOf(svg, "WEB UI")).not.toBe(colourOf(renderSpecForgeImage({ status: "offline", webOff: false }), "OFFLINE"));
	});

	it("draws a number that is not a count as the nearest one, never as it came", () => {
		expect(texts(renderSpecForgeImage({ status: "ok", changes: 2.9, waiting: -3 }))).toEqual(["SPEC", "2"]);
		expect(texts(renderSpecForgeImage({ status: "ok", changes: Number.NaN, waiting: Number.POSITIVE_INFINITY }))).toEqual([
			"SPEC",
			"0",
		]);
	});
});
