import { describe, expect, it } from "vitest";

import { type InputFace, renderInputImage } from "./input-image";

const face = (rest: Partial<Extract<InputFace, { kind: "input" }>> = {}): InputFace => ({
	kind: "input",
	label: "Laptop",
	color: "#58a6ff",
	state: "off",
	...rest,
});

/** Gets the texts of an image, and the colour of the first. */
const texts = (svg: string): string[] => [...svg.matchAll(/<text[^>]*>([^<]*)<\/text>/g)].map((match) => match[1]);
const background = (svg: string): string | undefined => /<rect width="144" height="144" fill="([^"]+)"/.exec(svg)?.[1];

describe("renderInputImage", () => {
	it("fills in only the key of the input on screen", () => {
		expect(background(renderInputImage(face({ state: "on" })))).toBe("#58a6ff");
		for (const state of ["off", "last", "unavailable"] as const) {
			expect(background(renderInputImage(face({ state })))).toBe("#0d1117");
		}
	});

	it("draws each state differently, all with the label", () => {
		const images = (["on", "last", "off", "unavailable"] as const).map((state) => renderInputImage(face({ state })));
		expect(new Set(images).size).toBe(4);
		for (const image of images) {
			expect(texts(image)).toContain("Laptop");
		}
	});

	it("writes on a filled key in what stands out from its colour", () => {
		expect(renderInputImage(face({ state: "on", color: "#ffee00" }))).toMatch(/<text[^>]*fill="#0d1117"/);
		expect(renderInputImage(face({ state: "on", color: "#1a2b8c" }))).toMatch(/<text[^>]*fill="#ffffff"/);
	});

	it("does not draw in a colour that cannot be seen on the key", () => {
		for (const state of ["off", "last"] as const) {
			expect(renderInputImage(face({ state, color: "#0d1117" }))).not.toContain('stroke="#0d1117"');
			expect(renderInputImage(face({ state, color: "#1f6feb" }))).toContain('stroke="#1f6feb"');
		}
		expect(background(renderInputImage(face({ state: "on", color: "#000000" })))).toBe("#000000");
	});

	it("leaves capitals of other scripts the room they take", () => {
		const size = (label: string): number => Number(/font-size="(\d+)"/.exec(renderInputImage(face({ label })))?.[1]);
		expect(size("МАШИНА")).toBeLessThan(30);
		expect(size("ÉTÉ")).toBe(size("ETE"));
	});

	it("breaks a long label, and escapes it", () => {
		expect(texts(renderInputImage(face({ label: "Work computer" })))).toEqual(["Work", "computer"]);
		expect(texts(renderInputImage(face({ label: "<A&B>" })))).toEqual(["&#60;A&#38;B&#62;"]);
	});

	it("says what is to be done when the key cannot work", () => {
		expect(texts(renderInputImage({ kind: "unset" }))).toContain("SET UP");
		expect(texts(renderInputImage({ kind: "missing" }))).toContain("NO M1DDC");
	});
});
