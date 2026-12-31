import { describe, expect, it } from "vitest";

import { frameOf, inOrder, nextHalf, type Rect } from "./plan";

const LEFT: Rect = { x: 0, y: 30, width: 2000, height: 1000 };
const RIGHT: Rect = { x: 2000, y: 0, width: 1001, height: 800 };
const SCREENS = [LEFT, RIGHT];
const LOOSE: Rect = { x: 300, y: 200, width: 500, height: 400 };

/** The frame of a half that is known to exist. */
const half = (index: number): Rect => frameOf(SCREENS, index) as Rect;

describe("inOrder", () => {
	it("goes from left to right whichever display is the main one, and down where they are stacked", () => {
		const farLeft = { ...LEFT, x: -2000 };
		const below = { ...LEFT, y: 1200 };
		expect(inOrder([below, RIGHT, LEFT, farLeft])).toEqual([farLeft, LEFT, below, RIGHT]);
	});
});

describe("frameOf", () => {
	it("splits each display in two without a gap", () => {
		expect([0, 1, 2, 3].map(half)).toEqual([
			{ x: 0, y: 30, width: 1000, height: 1000 },
			{ x: 1000, y: 30, width: 1000, height: 1000 },
			{ x: 2000, y: 0, width: 500, height: 800 },
			{ x: 2500, y: 0, width: 501, height: 800 },
		]);
		expect(frameOf(SCREENS, 4)).toBeUndefined();
	});
});

describe("nextHalf", () => {
	it("puts a loose window in the half of its own display the dial is turned towards", () => {
		expect(nextHalf(SCREENS, LOOSE, 1)).toBe(1);
		expect(nextHalf(SCREENS, LOOSE, -1)).toBe(0);
		const onRight = { ...LOOSE, x: 2300 };
		expect(nextHalf(SCREENS, onRight, 1)).toBe(3);
		expect(nextHalf(SCREENS, onRight, -1)).toBe(2);
	});

	it("takes a tiled window from half to half, across displays, and stops at the outermost", () => {
		expect([0, 1, 2, 3].map((from) => nextHalf(SCREENS, half(from), 1))).toEqual([1, 2, 3, 3]);
		expect([0, 1, 2, 3].map((from) => nextHalf(SCREENS, half(from), -1))).toEqual([0, 0, 1, 2]);
	});

	it("counts every tick of a fast turn", () => {
		expect(nextHalf(SCREENS, LOOSE, 2)).toBe(2);
		expect(nextHalf(SCREENS, half(3), -2)).toBe(1);
		expect(nextHalf(SCREENS, LOOSE, -9)).toBe(0);
	});

	it("takes a window for tiled that is a character short of its half", () => {
		expect(nextHalf(SCREENS, { ...half(1), width: 982, height: 985 }, 1)).toBe(2);
	});

	it("does not take a window for tiled that has only the width of a half", () => {
		expect(nextHalf(SCREENS, { ...half(1), height: 400 }, 1)).toBe(1);
	});

	it("goes on from where it put a window that would not take the size", () => {
		const frame = { x: 1300, y: 0, width: 1201, height: 800 };
		const last = { screens: SCREENS, half: 2, frame };
		expect(nextHalf(SCREENS, frame, 1, last)).toBe(3);
		// Moved by hand since, or the displays are others: where it was put says nothing any more.
		expect(nextHalf(SCREENS, { ...frame, x: 100 }, 1, last)).toBe(1);
		expect(nextHalf([LEFT], frame, 1, last)).toBe(1);
	});

	it("goes by the nearest display for a window that is on none", () => {
		expect(nextHalf(SCREENS, { ...LOOSE, x: 9000 }, -1)).toBe(2);
	});
});
