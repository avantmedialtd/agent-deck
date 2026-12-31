import { describe, expect, it } from "vitest";

import { type InputDialFace, renderInputDialImage } from "./input-dial-image";

const texts = (svg: string): string[] => [...svg.matchAll(/<text[^>]*>([^<]*)<\/text>/g)].map((match) => match[1]);
const input = { label: "Laptop", color: "#3fd97f", index: 1, count: 3 };

describe("renderInputDialImage", () => {
	it("fills the strip with the colour of the input on screen, and of no other", () => {
		const filled = 'height="100" fill="#3fd97f"';
		expect(renderInputDialImage({ kind: "shown", stale: false, ...input })).toContain(filled);
		expect(renderInputDialImage({ kind: "shown", stale: true, ...input })).not.toContain(filled);
		expect(renderInputDialImage({ kind: "choosing", onScreen: false, ...input })).not.toContain(filled);
	});

	it("says what a press does while an input is being chosen", () => {
		expect(texts(renderInputDialImage({ kind: "choosing", onScreen: false, ...input }))).toEqual(["PRESS TO SWITCH", "Laptop"]);
		expect(texts(renderInputDialImage({ kind: "choosing", onScreen: true, ...input }))).toEqual(["ON SCREEN", "Laptop"]);
	});

	it("has a dot per input, with one filled in", () => {
		const dots = [...renderInputDialImage({ kind: "choosing", onScreen: false, ...input }).matchAll(/<circle[^>]*fill="([^"]+)"/g)];
		expect(dots.map((match) => match[1])).toEqual(["none", "#3fd97f", "none"]);
	});

	it("can be seen whatever the colour, and escapes the label", () => {
		const dark: InputDialFace = { kind: "choosing", onScreen: false, ...input, color: "#0d1117", label: "<A&B>" };
		const svg = renderInputDialImage(dark);
		expect(svg).not.toContain('stroke="#0d1117"');
		expect(texts(svg)).toContain("&#60;A&#38;B&#62;");
	});
});
