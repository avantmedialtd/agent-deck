import { describe, expect, it } from "vitest";

import { countdown, elapsedFraction, renderUsageImage, segmentsOf, type UsageSnapshot, type UsageWindow } from "./usage-image";

const PROVIDER = { title: "CLAUDE", signInWith: "Claude Code" };
const HOUR = 3600;
const DAY = 24 * HOUR;

/** The present moment in the tests, in epoch seconds and milliseconds. */
const NOW = 2_000_000_000;
const NOW_MS = NOW * 1000;

/** Builds a snapshot holding a reading. */
function reading(...windows: UsageWindow[]): UsageSnapshot {
	return { status: "ok", stale: false, windows };
}

/** Renders a snapshot at the present moment of the tests. */
function render(snapshot: UsageSnapshot): string {
	return renderUsageImage(PROVIDER, snapshot, NOW_MS);
}

/** Extracts the text elements of an SVG, in document order. */
function texts(svg: string): string[] {
	return [...svg.matchAll(/<text[^>]*>([^<]*)<\/text>/g)].map((match) => match[1]);
}

/** Extracts the rectangles of an SVG other than the background, in document order. */
function rects(svg: string): { x: number; width: number; height: number; fill: string }[] {
	return [...svg.matchAll(/<rect x="(\d+)" y="\d+" width="(\d+)" height="(\d+)" fill="(#[0-9a-f]{6})"\/>/g)].map((match) => ({
		x: Number(match[1]),
		width: Number(match[2]),
		height: Number(match[3]),
		fill: match[4],
	}));
}

describe("countdown", () => {
	it("counts hours and minutes down to the reset", () => {
		expect(countdown(NOW + 83 * 60, NOW_MS)).toBe("1:23");
		expect(countdown(NOW + 5 * 60 + 59, NOW_MS)).toBe("0:05");
		expect(countdown(NOW + 47 * HOUR, NOW_MS)).toBe("47:00");
	});

	it("counts days from 48 hours on", () => {
		expect(countdown(NOW + 48 * HOUR, NOW_MS)).toBe("2d");
		expect(countdown(NOW + 6 * DAY + 23 * HOUR, NOW_MS)).toBe("6d");
	});

	it("stays at zero once the reset has passed", () => {
		expect(countdown(NOW - 600, NOW_MS)).toBe("0:00");
	});

	it("says full when the reset is not known", () => {
		expect(countdown(undefined, NOW_MS)).toBe("full");
	});
});

describe("elapsedFraction", () => {
	it("is the share of the window's length that has passed", () => {
		expect(elapsedFraction(NOW + 2 * HOUR, NOW_MS, 5 * HOUR)).toBeCloseTo(0.6);
		expect(elapsedFraction(NOW + 7 * DAY, NOW_MS, 7 * DAY)).toBe(0);
		expect(elapsedFraction(NOW, NOW_MS, 7 * DAY)).toBe(1);
	});

	it("stays within the window when the reset has passed or lies further out than the window is long", () => {
		expect(elapsedFraction(NOW - HOUR, NOW_MS, 5 * HOUR)).toBe(1);
		expect(elapsedFraction(NOW + 9 * HOUR, NOW_MS, 5 * HOUR)).toBe(0);
	});

	it("is unknown without a reset time or a length", () => {
		expect(elapsedFraction(undefined, NOW_MS, 5 * HOUR)).toBeUndefined();
		expect(elapsedFraction(NOW + HOUR, NOW_MS, 0)).toBeUndefined();
	});
});

describe("segmentsOf", () => {
	it("counts hours for a window of up to a day, and days beyond", () => {
		expect(segmentsOf(5 * HOUR)).toBe(5);
		expect(segmentsOf(DAY)).toBe(24);
		expect(segmentsOf(7 * DAY)).toBe(7);
		expect(segmentsOf(7 * DAY - 90)).toBe(7);
	});

	it("is never less than one", () => {
		expect(segmentsOf(1)).toBe(1);
	});
});

describe("renderUsageImage", () => {
	const fiveHour: UsageWindow = { label: "5h", utilization: 42, resetsAt: NOW + 2 * HOUR, windowSecs: 5 * HOUR };
	const week: UsageWindow = { label: "wk", utilization: 76, resetsAt: NOW + 3 * DAY, windowSecs: 7 * DAY };

	it("is drawn at the high-DPI key size", () => {
		expect(render(reading(fiveHour))).toMatch(/^<svg xmlns="http:\/\/www\.w3\.org\/2000\/svg" width="144" height="144" viewBox="0 0 144 144">/);
	});

	it("shows the provider, and each window with its label and percentage", () => {
		expect(texts(render(reading(fiveHour, week)))).toEqual(["CLAUDE", "5h", "42%", "wk", "76%"]);
	});

	it("fills each bar in proportion to what is spent", () => {
		const fills = rects(render(reading({ ...fiveHour, utilization: 50 }, { ...week, utilization: 100 })))
			.filter((rect) => rect.fill !== "#21262d" && rect.fill !== "#0d1117" && rect.fill !== "#ffffff")
			.map((rect) => rect.width);
		expect(fills).toEqual([64, 128]);
	});

	it.each([
		[0, "#3fd97f"],
		[69, "#3fd97f"],
		[70, "#f5a623"],
		[89, "#f5a623"],
		[90, "#f85149"],
		[100, "#f85149"],
	])("colours a window that is %i%% spent %s", (utilization, colour) => {
		const svg = render(reading({ ...fiveHour, utilization }));
		expect(svg).toMatch(new RegExp(`fill="${colour}">[^<]+</text>`));
		for (const other of ["#3fd97f", "#f5a623", "#f85149"].filter((each) => each !== colour)) {
			expect(svg).not.toContain(other);
		}
	});

	it("shows the time until the reset instead of the percentage once a window is used up", () => {
		expect(texts(render(reading({ ...fiveHour, utilization: 100, resetsAt: NOW + 83 * 60 })))).toEqual(["CLAUDE", "5h", "1:23"]);
		expect(texts(render(reading({ ...fiveHour, utilization: 100, resetsAt: undefined })))).toEqual(["CLAUDE", "5h", "full"]);
	});

	it("divides the bar into the window's hours or days, and marks the present moment", () => {
		const ticksAndMarker = (window: UsageWindow): { ticks: number; marker?: number } => {
			const all = rects(render(reading(window)));
			const marker = all.find((rect) => rect.fill === "#ffffff");
			return { ticks: all.filter((rect) => rect.fill === "#0d1117").length, marker: marker && marker.x + marker.width / 2 };
		};

		// Three of the five hours have passed: the marker sits at 60% of a bar that starts at 8 and is 128 wide.
		expect(ticksAndMarker(fiveHour)).toEqual({ ticks: 4, marker: Math.round(8 + 128 * 0.6) });
		expect(ticksAndMarker(week).ticks).toBe(6);
	});

	it("moves the marker as time passes, without a new reading", () => {
		const markerAt = (nowMs: number): number | undefined => rects(renderUsageImage(PROVIDER, reading(fiveHour), nowMs)).find((rect) => rect.fill === "#ffffff")?.x;
		expect(markerAt(NOW_MS + HOUR * 1000)).toBeGreaterThan(markerAt(NOW_MS) ?? Number.NaN);
	});

	it("keeps the marker within the bar at either end", () => {
		const marker = (resetsAt: number): { x: number; width: number } | undefined =>
			rects(render(reading({ ...fiveHour, resetsAt }))).find((rect) => rect.fill === "#ffffff");
		expect(marker(NOW + 5 * HOUR)?.x).toBe(8);
		expect(marker(NOW - HOUR)?.x).toBe(8 + 128 - 4);
	});

	it("draws a plain bar, without ticks or marker, when the reset is not known", () => {
		const fills = rects(render(reading({ ...fiveHour, resetsAt: undefined }))).map((rect) => rect.fill);
		expect(fills).toEqual(["#21262d", "#3fd97f"]);
	});

	it("gives a weekly limit for one model a row of its own, named after the model", () => {
		const svg = render(reading(fiveHour, week, { label: "Fable", utilization: 12, resetsAt: NOW + 5 * DAY, windowSecs: 7 * DAY }));
		expect(texts(svg)).toEqual(["CLAUDE", "5h", "42%", "Fable", "12%", "wk", "76%"]);
	});

	it("keeps the weekly window at the bottom, wherever the reading has it", () => {
		const fable: UsageWindow = { ...week, label: "Fable", utilization: 12 };
		expect(texts(render(reading(week, fiveHour)))).toEqual(["CLAUDE", "5h", "42%", "wk", "76%"]);
		expect(texts(render(reading(week, fable)))).toEqual(["CLAUDE", "Fable", "12%", "wk", "76%"]);
	});

	it("shrinks the rows as their number grows, and stops at four", () => {
		const scoped = (label: string): UsageWindow => ({ ...week, label });
		expect(render(reading(fiveHour, week))).toContain(`font-size="22"`);
		expect(render(reading(fiveHour, week, scoped("Fable")))).toContain(`font-size="17"`);

		const five = render(reading(fiveHour, week, scoped("Fable"), scoped("Opus"), scoped("Sonnet")));
		expect(five).toContain(`font-size="14"`);
		expect(texts(five).filter((text) => !text.endsWith("%"))).toEqual(["CLAUDE", "5h", "Fable", "Opus", "wk"]);
	});

	it("keeps what the provider sent from breaking the image", () => {
		const svg = render(reading({ ...week, label: `<&">'` }));
		expect(svg).toContain("&#60;&#38;&#34;&#62;&#39;");
		expect(svg).not.toContain(`<&">'`);
	});

	it.each([
		["half of a surrogate pair", "Claude\ud83d"],
		["a character that a cut would split", "Claude\u{1f680}\u{1f680}"],
		["a lone surrogate", "\ud800"],
		["control characters", "Fa\u0000b\u001ble\u0085"],
	])("draws a label with %s as an image that can be encoded", (_what, label) => {
		const svg = render(reading({ ...week, label }));
		expect(() => encodeURIComponent(svg)).not.toThrow();
		// eslint-disable-next-line no-control-regex
		expect(svg).not.toMatch(/[\u0000-\u001f\u007f-\u009f\ufffd]/);
	});

	it("cuts a label between characters, not through one", () => {
		expect(texts(render(reading({ ...week, label: "Claude\u{1f680}\u{1f680}" })))).toContain("Claude\u{1f680}");
		expect(texts(render(reading({ ...week, label: "Fa\u0000ble" })))).toContain("Fable");
	});

	it("leaves the ticks out for a window too long to have any worth drawing", () => {
		const ticks = (windowSecs: number): number =>
			rects(render(reading({ ...week, resetsAt: NOW + DAY, windowSecs }))).filter((rect) => rect.fill === "#0d1117").length;
		expect(ticks(31 * DAY)).toBe(30);
		expect(ticks(32 * DAY)).toBe(0);
		expect(ticks(1e12)).toBe(0);
		expect(render(reading({ ...week, resetsAt: NOW + DAY, windowSecs: 1e12 })).length).toBeLessThan(2_000);
	});

	it("cuts a long model name short", () => {
		expect(texts(render(reading({ ...week, label: "Claude Fable 5" })))).toContain("Claude ");
	});

	it("dims a reading that could not be refreshed", () => {
		const fresh = render(reading(fiveHour, week));
		const stale = render({ ...reading(fiveHour, week), stale: true });
		expect(texts(stale)).toEqual(texts(fresh));
		expect(stale).not.toContain("#3fd97f");
		expect(stale).not.toContain("#ffffff");
	});

	it("asks to sign in when there are no usable credentials", () => {
		expect(texts(render({ status: "unauthenticated", stale: false, windows: [] }))).toEqual(["CLAUDE", "SIGN IN", "Claude Code"]);
	});

	it("says so when the usage could not be read", () => {
		expect(texts(render({ status: "unavailable", stale: false, windows: [] }))).toEqual(["CLAUDE", "NO DATA"]);
	});

	it("shows the usual windows, still empty, until the first reading", () => {
		const svg = render({ status: "loading", stale: false, windows: [] });
		expect(texts(svg)).toEqual(["CLAUDE", "5h", "wk"]);
		expect(rects(svg).map((rect) => rect.fill)).toEqual(["#21262d", "#21262d"]);
	});
});
