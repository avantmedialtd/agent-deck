import { describe, expect, it } from "vitest";

import { renderKeyImage, toDataUrl } from "./key-image";

/** Extracts the text elements of an SVG, in document order. */
function texts(svg: string): string[] {
	return [...svg.matchAll(/<text[^>]*>([^<]*)<\/text>/g)].map((match) => match[1]);
}

/** Extracts the background colour of an SVG. */
function background(svg: string): string | undefined {
	return /<rect width="144" height="144" fill="(#[0-9a-f]{6})"/.exec(svg)?.[1];
}

describe("renderKeyImage", () => {
	it("shows the running and waiting counts, each with its label", () => {
		expect(texts(renderKeyImage({ running: 3, waiting: 1, total: 5 }))).toEqual(["RUN", "3", "WAIT", "1"]);
	});

	it("is drawn at the high-DPI key size", () => {
		expect(renderKeyImage({ running: 0, waiting: 0, total: 0 })).toMatch(
			/^<svg xmlns="http:\/\/www\.w3\.org\/2000\/svg" width="144" height="144" viewBox="0 0 144 144">/,
		);
	});

	it("turns the whole key amber when a session is waiting", () => {
		const calm = background(renderKeyImage({ running: 2, waiting: 0, total: 2 }));
		const alert = background(renderKeyImage({ running: 2, waiting: 1, total: 3 }));
		expect(alert).toBe("#f5a623");
		expect(calm).not.toBe(alert);
	});

	it("shows running in green and waiting in amber", () => {
		const svg = renderKeyImage({ running: 2, waiting: 0, total: 3 });
		expect(svg).toMatch(/fill="#3fd97f">2<\/text>/);
		expect(renderKeyImage({ running: 0, waiting: 0, total: 1 })).not.toContain("#3fd97f");
	});

	it("is dimmer with no sessions at all than with idle sessions only", () => {
		const none = renderKeyImage({ running: 0, waiting: 0, total: 0 });
		const idleOnly = renderKeyImage({ running: 0, waiting: 0, total: 2 });
		expect(none).not.toBe(idleOnly);
		expect(texts(none)).toEqual(["RUN", "0"]);
	});

	it("drops the WAIT column when no session is waiting, and centres RUN on the key", () => {
		const calm = renderKeyImage({ running: 2, waiting: 0, total: 2 });
		expect(texts(calm)).toEqual(["RUN", "2"]);
		expect(calm).not.toContain(`x="36"`);
		expect(calm.match(/<text x="72"/g)).toHaveLength(2);
		// The divider goes with the column.
		expect(calm.match(/<rect /g)).toHaveLength(1);
		expect(texts(renderKeyImage({ running: 0, waiting: 0, total: 2 }))).toEqual(["RUN", "0"]);
	});

	it("draws both columns and the divider once a session is waiting", () => {
		const alert = renderKeyImage({ running: 0, waiting: 2, total: 2 });
		expect(texts(alert)).toEqual(["RUN", "0", "WAIT", "2"]);
		expect(alert).toContain(`<text x="36"`);
		expect(alert).toContain(`<text x="108"`);
		expect(alert.match(/<rect /g)).toHaveLength(2);
	});

	it("adds a NEW column, in blue, for replies nobody has looked at", () => {
		const svg = renderKeyImage({ running: 2, waiting: 0, unseen: 1, total: 4 });
		expect(texts(svg)).toEqual(["RUN", "2", "NEW", "1"]);
		expect(svg).toContain(`<rect x="71" y="18" width="2"`);
		expect(svg).toMatch(/fill="#58a6ff">1</);
		expect(background(svg)).toBe(background(renderKeyImage({ running: 2, waiting: 0, total: 4 })));
	});

	it("leaves the NEW column out when every reply has been seen", () => {
		expect(texts(renderKeyImage({ running: 2, waiting: 0, unseen: 0, total: 4 }))).toEqual(["RUN", "2"]);
		expect(texts(renderKeyImage({ running: 2, waiting: 1, unseen: 0, total: 4 }))).toEqual(["RUN", "2", "WAIT", "1"]);
	});

	it("fits three columns on the key, with smaller lettering", () => {
		const svg = renderKeyImage({ running: 1, waiting: 2, unseen: 12, total: 20 });
		expect(texts(svg)).toEqual(["RUN", "1", "WAIT", "2", "NEW", "12"]);
		expect(svg).toContain(`<text x="24" y="34"`);
		expect(svg).toContain(`<text x="72" y="34"`);
		expect(svg).toContain(`<text x="120" y="34"`);
		expect(svg).toContain(`<rect x="47" y="18" width="2"`);
		expect(svg).toContain(`<rect x="95" y="18" width="2"`);
		expect(svg).toContain(`font-size="15"`);
		expect(svg).toContain(`font-size="54"`);
		expect(svg).toContain(`font-size="38"`);
		expect(svg).not.toContain(`font-size="76"`);
	});

	it("shrinks large numbers to fit and caps them", () => {
		expect(renderKeyImage({ running: 7, waiting: 0, total: 7 })).toContain(`font-size="76"`);
		expect(renderKeyImage({ running: 12, waiting: 0, total: 12 })).toContain(`font-size="58"`);
		expect(texts(renderKeyImage({ running: 250, waiting: 0, total: 250 }))).toContain("99+");
	});
});

describe("toDataUrl", () => {
	it("encodes the SVG as a data URL that setImage accepts", () => {
		const svg = renderKeyImage({ running: 1, waiting: 0, total: 1 });
		const dataUrl = toDataUrl(svg);
		expect(dataUrl.startsWith("data:image/svg+xml,")).toBe(true);
		expect(decodeURIComponent(dataUrl.slice("data:image/svg+xml,".length))).toBe(svg);
	});
});
