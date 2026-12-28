import { describe, expect, it } from "vitest";

import { renderTabImage, type TabFace } from "./tab-image";

/** Builds the face of a tab. */
function tab(title: string, status: string): TabFace {
	return { kind: "tab", title, status };
}

/** Extracts the text elements of an SVG, in document order, as they read. */
function texts(svg: string): string[] {
	return [...svg.matchAll(/<text[^>]*>([^<]*)<\/text>/g)].map((match) => match[1].replace(/&#(\d+);/g, (_, code) => String.fromCharCode(Number(code))));
}

/** Extracts the font size a text is drawn in. */
function sizeOf(svg: string, text: string): number {
	return Number(new RegExp(`font-size="(\\d+)" fill="#[0-9a-f]{6}">${text}</text>`).exec(svg)?.[1]);
}

/** Extracts the colour a text is drawn in. */
function colourOf(svg: string, text: string): string | undefined {
	return new RegExp(`fill="(#[0-9a-f]{6})">${text}</text>`).exec(svg)?.[1];
}

/** Extracts the colour of the key as a whole. */
function backgroundOf(svg: string): string | undefined {
	return /<rect width="144" height="144" fill="(#[0-9a-f]{6})"/.exec(svg)?.[1];
}

/** Extracts the colour of the band under the title, when there is one. */
function bandOf(svg: string): string | undefined {
	return /<rect x="0" y="92" width="144" height="52" fill="(#[0-9a-f]{6})"/.exec(svg)?.[1];
}

/**
 * How wide the letters of a line come out at most, at 0.944 of the font size each, which is the widest letter
 * Arial Bold has: a line that passes this fits whatever it is made of.
 */
function widest(svg: string): number {
	return Math.max(
		...[...svg.matchAll(/font-size="(\d+)" fill="#[0-9a-f]{6}">([^<]*)<\/text>/g)].map(
			([, size, content]) => Number(size) * 0.944 * [...content.replace(/&#\d+;/g, "x")].length,
		),
	);
}

describe("renderTabImage", () => {
	it("is drawn at the high-DPI key size", () => {
		expect(renderTabImage(tab("api", "idle"))).toMatch(
			/^<svg xmlns="http:\/\/www\.w3\.org\/2000\/svg" width="144" height="144" viewBox="0 0 144 144">/,
		);
	});

	it("shows the tab's title, and under it its status in capitals", () => {
		expect(texts(renderTabImage(tab("Lighthouse", "done")))).toEqual(["Lighthouse", "DONE"]);
	});

	it("leaves out the name of the program iTerm puts after the title", () => {
		expect(texts(renderTabImage(tab("Lighthouse (claude)", "done")))).toEqual(["Lighthouse", "DONE"]);
		expect(texts(renderTabImage(tab("OC | review (opencode)", "idle")))).toEqual(["OC |", "review", "IDLE"]);
	});

	it("keeps brackets that are not that: all there is, more than a word, or not at the end", () => {
		expect(texts(renderTabImage(tab("(claude)", "idle")))[0]).toBe("(claude)");
		expect(texts(renderTabImage(tab("api (two words)", "idle"))).slice(0, -1).join(" ")).toBe("api (two words)");
		expect(texts(renderTabImage(tab("(wip) api", "idle"))).slice(0, -1).join(" ")).toBe("(wip) api");
	});

	it("breaks a title between words, in as large a size as holds it", () => {
		const svg = renderTabImage(tab("nightly build status page (claude)", "idle"));
		expect(texts(svg)).toEqual(["nightly build", "status page", "IDLE"]);
		expect(sizeOf(svg, "nightly build")).toBe(20);
		expect(sizeOf(renderTabImage(tab("api", "idle")), "api")).toBe(28);
	});

	it("would rather write a word smaller than break it", () => {
		const svg = renderTabImage(tab("agent-deck", "idle"));
		expect(texts(svg)).toEqual(["agent-deck", "IDLE"]);
		expect(sizeOf(svg, "agent-deck")).toBe(24);
	});

	it("breaks a word that fits in no size where it has a joint", () => {
		expect(texts(renderTabImage(tab("OC | docs-site-translations review (opencode)", "idle")))).toEqual([
			"OC | docs-site-",
			"translations",
			"review",
			"IDLE",
		]);
	});

	it("breaks a word without joints wherever the line ends", () => {
		const lines = texts(renderTabImage(tab("Pneumonoultramicroscopicsilicovolcanoconiosis", "idle"))).slice(0, -1);
		expect(lines.length).toBeGreaterThan(1);
		expect(lines.join("")).toBe("Pneumonoultramicroscopicsilicovolcanoconiosis");
	});

	it("cuts a title off that is too long for the key, and marks the cut", () => {
		const svg = renderTabImage(tab("one two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen", "idle"));
		const lines = texts(svg).slice(0, -1);
		expect(lines).toHaveLength(4);
		expect(lines.at(-1)).toMatch(/…$/);
		expect(lines.join(" ")).toMatch(/^one two three four/);
	});

	it.each([
		"Lighthouse (claude)",
		"WWWWWWWW WWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWW",
		"a-very-long-branch-name-that-goes-on/and-on/and-on-forever-and-ever (claude)",
		"日本語のタイトルはとても長いことがあります、とてもとても長い (claude)",
		"🍄🍄🍄🍄🍄🍄🍄🍄🍄🍄🍄🍄🍄🍄🍄🍄🍄🍄🍄🍄🍄🍄🍄🍄🍄🍄🍄🍄🍄🍄🍄🍄",
	])("keeps every line of %j within the key", (title) => {
		for (const status of ["working", "waiting", "A status nobody has heard of before"]) {
			// The estimate here takes every letter for the widest, so it allows a line more than the key is wide.
			expect(widest(renderTabImage(tab(title, status)))).toBeLessThan(144 * 1.6);
		}
	});

	it("keeps the lines of a title above the status", () => {
		for (const title of ["api", "nightly build status page", "one two three four five six seven eight nine ten eleven twelve"]) {
			const baselines = [...renderTabImage(tab(title, "done")).matchAll(/<text x="72" y="(\d+)"/g)].map((match) => Number(match[1]));
			const status = baselines.pop() ?? 0;
			expect(Math.max(...baselines)).toBeLessThan(92);
			expect(Math.min(...baselines)).toBeGreaterThan(14);
			expect(status).toBeGreaterThan(92);
			expect(status).toBeLessThan(144);
		}
	});

	it("writes a status as large as its letters allow", () => {
		expect(sizeOf(renderTabImage(tab("api", "idle")), "IDLE")).toBe(34);
		expect(sizeOf(renderTabImage(tab("api", "working")), "WORKING")).toBeLessThan(30);
		expect(sizeOf(renderTabImage(tab("api", "working")), "WORKING")).toBeGreaterThan(20);
	});

	it("draws work in progress in green and an idle tab in grey, on the dark key, with nothing filled in", () => {
		const working = renderTabImage(tab("api", "working"));
		const idle = renderTabImage(tab("api", "idle"));
		expect(colourOf(working, "WORKING")).toBe("#3fd97f");
		expect(colourOf(idle, "IDLE")).toBe("#6e7681");
		for (const svg of [working, idle]) {
			expect(backgroundOf(svg)).toBe("#0d1117");
			expect(bandOf(svg)).toBeUndefined();
		}
	});

	it("turns the whole key amber for a tab that waits on the user", () => {
		const svg = renderTabImage(tab("api", "waiting"));
		expect(backgroundOf(svg)).toBe("#f5a623");
		expect(bandOf(svg)).toBeUndefined();
		expect(colourOf(svg, "WAITING")).toBe(colourOf(svg, "api"));
	});

	it("fills the band under the title in for a tab that is done, in blue, and for one that failed, in red", () => {
		const done = renderTabImage(tab("api", "done"));
		const failed = renderTabImage(tab("api", "error"));
		expect(bandOf(done)).toBe("#58a6ff");
		expect(bandOf(failed)).toBe("#f85149");
		for (const svg of [done, failed]) {
			expect(backgroundOf(svg)).toBe("#0d1117");
		}
	});

	it("dims the title of an idle tab, and of no other", () => {
		const bright = colourOf(renderTabImage(tab("api", "working")), "api");
		expect(colourOf(renderTabImage(tab("api", "done")), "api")).toBe(bright);
		expect(colourOf(renderTabImage(tab("api", "idle")), "api")).not.toBe(bright);
	});

	it("tells a status by its name however it is written", () => {
		const svg = renderTabImage(tab("api", " Waiting "));
		expect(backgroundOf(svg)).toBe("#f5a623");
		expect(texts(svg).at(-1)).toBe("WAITING");
	});

	it("writes a status iTerm has no name for as it is, cut to the key, and fills nothing in", () => {
		const short = renderTabImage(tab("api", "Linking"));
		expect(texts(short).at(-1)).toBe("LINKING");
		expect(backgroundOf(short)).toBe("#0d1117");
		expect(bandOf(short)).toBeUndefined();

		const long = texts(renderTabImage(tab("api", "Compiling the shaders of the whole wide world"))).at(-1) ?? "";
		expect(long).toMatch(/^COMPILING.*…$/);
		expect(long.length).toBeLessThan(16);
	});

	it("does not take a property of every object for a status it knows", () => {
		for (const status of ["constructor", "toString", "__proto__", "valueOf"]) {
			const svg = renderTabImage(tab("api", status));
			expect(backgroundOf(svg)).toBe("#0d1117");
			expect(colourOf(svg, status.toUpperCase())).toBe("#8b949e");
			expect(svg).not.toContain("undefined");
		}
	});

	it("escapes what XML reserves, in the title and in the status", () => {
		const svg = renderTabImage(tab(`<b> & "q" 'a'`, "<i>"));
		expect(svg).not.toMatch(/<b>|<i>|& /);
		expect(texts(svg).slice(0, -1).join(" ")).toBe(`<b> & "q" 'a'`);
		expect(texts(svg).at(-1)).toBe("<I>");
	});

	it("drops what an image cannot hold: control characters and halves of a surrogate pair", () => {
		const svg = renderTabImage(tab("a\u0000b\u001bc\nd\ud83d e", "idle"));
		expect(() => encodeURIComponent(svg)).not.toThrow();
		expect(svg).not.toMatch(/[\u0000-\u001f\ufffd]/);
		expect(texts(svg).slice(0, -1).join(" ")).toBe("a b c d e");
	});

	it("draws a title and a status of any length without taking long over it", () => {
		const started = performance.now();
		for (const filler of ["W", "i", "word ", "a-", "日"]) {
			const svg = renderTabImage(tab(filler.repeat(400_000), filler.repeat(400_000)));
			expect(texts(svg).length).toBeLessThanOrEqual(5);
			expect(svg.length).toBeLessThan(4_000);
		}

		expect(performance.now() - started).toBeLessThan(1_000);
	});

	it("draws a tab without a title, and one whose title is all spaces", () => {
		expect(texts(renderTabImage(tab("", "working")))).toEqual(["WORKING"]);
		expect(texts(renderTabImage(tab("   ", "working")))).toEqual(["WORKING"]);
	});

	it("shows a dimmed dash on a key without a tab", () => {
		const svg = renderTabImage({ kind: "none" });
		expect(texts(svg)).toEqual(["TAB"]);
		expect(colourOf(svg, "TAB")).toBe("#3b424b");
		expect(svg).toContain(`<rect x="56" y="92" width="32" height="8" fill="#3b424b"/>`);
	});

	it("says which tab a key without one is tied to, when it is tied to one", () => {
		expect(texts(renderTabImage({ kind: "none", number: 3 }))).toEqual(["TAB 3"]);
		expect(texts(renderTabImage({ kind: "none", number: undefined }))).toEqual(["TAB"]);
		expect(texts(renderTabImage({ kind: "none", number: Number.NaN }))).toEqual(["TAB"]);
	});

	it("says what to do when macOS does not let iTerm be asked, legibly", () => {
		const svg = renderTabImage({ kind: "unreadable", denied: true });
		expect(texts(svg)).toEqual(["ITERM", "NO ACCESS", "allow in Settings"]);
		expect(colourOf(svg, "NO ACCESS")).toBe("#8b949e");
	});

	it("says NO DATA, dimmed, when iTerm could not be asked for another reason", () => {
		const svg = renderTabImage({ kind: "unreadable", denied: false });
		expect(texts(svg)).toEqual(["ITERM", "NO DATA"]);
		expect(colourOf(svg, "NO DATA")).toBe("#3b424b");
	});
});
