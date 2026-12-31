/** A rectangle on the desktop all displays share, in points: `y` grows downwards from the top of the main one. */
export type Rect = { x: number; y: number; width: number; height: number };

/**
 * Half of a display. The halves of all displays are numbered from left to right: 0 and 1 are the halves of the
 * leftmost display, 2 and 3 those of the one to its right.
 */
export type Half = number;

/** Where a window was put, and what became of it: an application has the last word on the size of its windows. */
export type Placement = {
	/** The displays there were, as {@link inOrder} gives them. */
	screens: Rect[];

	/** The half the window was put in. */
	half: Half;

	/** The frame it then had. */
	frame: Rect;
};

/**
 * How far the edges of a window may be off for it to count as filling a half, in points. A terminal makes its
 * windows a whole number of characters wide and high, which leaves them up to one character short.
 */
const TOLERANCE = 40;

/**
 * Puts displays in the order the dial goes through them: from left to right, and from top to bottom where one is
 * right above another.
 * @param screens The usable part of each display.
 * @returns The displays in order.
 */
export function inOrder(screens: Rect[]): Rect[] {
	return [...screens].sort((a, b) => a.x - b.x || a.y - b.y);
}

/**
 * Tells the frame of a half.
 * @param screens The displays, in order.
 * @param half Which half.
 * @returns Its frame, or `undefined` when there is no such half.
 */
export function frameOf(screens: Rect[], half: Half): Rect | undefined {
	const screen = screens[Math.floor(half / 2)];
	if (screen === undefined) {
		return undefined;
	}

	const left = Math.floor(screen.width / 2);
	return half % 2 === 0
		? { ...screen, width: left }
		: { ...screen, x: screen.x + left, width: screen.width - left };
}

/**
 * Decides where a turn of the dial takes a window. The first step puts a window that is in no half yet in the half
 * of its own display the dial is turned towards. Each further one takes it to the next half in that direction,
 * which past the edge of a display is the near half of the display beside it. The outermost halves are the end.
 * @param screens The displays, in order; at least one.
 * @param window The window's frame.
 * @param ticks How far the dial was turned: positive to the right, negative to the left; not 0.
 * @param last Where this very window was last put, if it was.
 * @returns The half to put it in.
 */
export function nextHalf(screens: Rect[], window: Rect, ticks: number, last?: Placement): Half {
	let from = currentHalf(screens, window, last);
	let steps = ticks;
	if (from === undefined) {
		from = 2 * screenOf(screens, window) + (ticks > 0 ? 1 : 0);
		steps -= Math.sign(ticks);
	}

	return Math.min(Math.max(from + steps, 0), 2 * screens.length - 1);
}

/** Tells which half a window fills, or `undefined` when it fills none. */
function currentHalf(screens: Rect[], window: Rect, last?: Placement): Half | undefined {
	// A window that would not take the size it was given fills no half, but is still where the dial put it.
	if (last !== undefined && sameRect(last.frame, window) && sameScreens(last.screens, screens)) {
		return last.half;
	}

	const near = (a: number, b: number): boolean => Math.abs(a - b) <= TOLERANCE;
	for (let half = 0; half < 2 * screens.length; half++) {
		const frame = frameOf(screens, half);
		if (
			frame !== undefined &&
			near(frame.x, window.x) &&
			near(frame.y, window.y) &&
			near(frame.width, window.width) &&
			near(frame.height, window.height)
		) {
			return half;
		}
	}

	return undefined;
}

/** Tells which display shows the most of a window; the nearest one when none shows any of it. */
function screenOf(screens: Rect[], window: Rect): number {
	let best = 0;
	let bestScore = -Infinity;
	screens.forEach((screen, index) => {
		// Negative where the two are apart: by how much.
		const across = Math.min(screen.x + screen.width, window.x + window.width) - Math.max(screen.x, window.x);
		const down = Math.min(screen.y + screen.height, window.y + window.height) - Math.max(screen.y, window.y);
		const score = across > 0 && down > 0 ? across * down : Math.min(across, 0) + Math.min(down, 0);
		if (score > bestScore) {
			best = index;
			bestScore = score;
		}
	});
	return best;
}

function sameRect(a: Rect, b: Rect): boolean {
	return a.x === b.x && a.y === b.y && a.width === b.width && a.height === b.height;
}

function sameScreens(a: Rect[], b: Rect[]): boolean {
	return a.length === b.length && a.every((screen, index) => sameRect(screen, b[index]));
}
