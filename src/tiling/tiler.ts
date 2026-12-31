import type { Log } from "../server/hook-server";
import type { StartTileHelper, TileHelper } from "./helper";
import { frameOf, type Half, inOrder, nextHalf, type Placement } from "./plan";

/** What came of a turn of the dial. */
export type TileResult =
	/** The window is in this half, of so many displays. */
	| { kind: "tiled"; half: Half; screens: number }
	/** There is no window that can be moved. */
	| { kind: "none" }
	/** macOS does not let Stream Deck control windows. */
	| { kind: "denied" }
	/** The window could not be asked for or moved for another reason. */
	| { kind: "failed" };

/** Moves the active window from half to half as a dial is turned; knows nothing about Stream Deck. */
export class Tiler {
	readonly #startHelper: StartTileHelper;
	readonly #log: Log;
	#helper?: TileHelper;

	/** Where the window that was last moved was put. */
	#last?: Placement;

	/** Ticks that have not been acted on: a dial turns faster than some windows move. */
	#ticks = 0;
	#turning?: Promise<TileResult>;

	/** The outcome that was last logged, so that a turn which fails like the one before adds no line. */
	#logged = "";

	constructor(startHelper: StartTileHelper, log: Log) {
		this.#startHelper = startHelper;
		this.#log = log;
	}

	/** Gets ready for a turn, so that the first one need not wait for the script to start. */
	start(): void {
		if (this.#helper !== undefined) {
			return;
		}

		const helper = this.#startHelper(() => {
			if (this.#helper === helper) {
				this.#helper = undefined;
				this.#last = undefined;
			}
		});
		this.#helper = helper;
	}

	/** Lets go of what {@link start} began. */
	stop(): void {
		const helper = this.#helper;
		this.#helper = undefined;
		this.#last = undefined;
		helper?.stop();
	}

	/**
	 * Moves the active window. Turns that come in while a window is being moved are added up and made next, in one
	 * go. Never rejects.
	 * @param ticks How far the dial was turned: positive to the right, negative to the left.
	 * @returns What came of it, once no turn is left to make.
	 */
	turn(ticks: number): Promise<TileResult> {
		this.#ticks += ticks;
		this.#turning ??= this.#work().finally(() => {
			this.#turning = undefined;
		});
		return this.#turning;
	}

	async #work(): Promise<TileResult> {
		let result: TileResult = { kind: "none" };
		try {
			while (this.#ticks !== 0) {
				const looked = await this.#move();
				if (looked !== undefined) {
					result = looked;
				}
			}
		} catch (error) {
			this.#ticks = 0;
			result = { kind: "failed" };
			this.#note("failed", () => this.#log.warn("Could not move the active window", error));
		}

		return result;
	}

	/** Makes the turns that have come in; `undefined` when they cancelled each other out. */
	async #move(): Promise<TileResult | undefined> {
		// One that ended is started again by the turn that needs it.
		this.start();
		const helper = this.#helper as TileHelper;

		const seen = await helper.ask({ do: "look" });
		const ticks = this.#ticks;
		this.#ticks = 0;
		if (seen.window === undefined || seen.screens === undefined || seen.screens.length === 0) {
			return this.#refused(seen.none, seen.message);
		}

		if (ticks === 0) {
			return undefined;
		}

		const screens = inOrder(seen.screens);
		const half = nextHalf(screens, seen.window, ticks, seen.same ? this.#last : undefined);
		const frame = frameOf(screens, half);
		if (frame === undefined) {
			throw new Error(`there is no half ${half}`);
		}

		const placed = await helper.ask({ do: "place", frame, right: half % 2 === 1 });
		if (placed.window === undefined) {
			return this.#refused(placed.none, placed.message);
		}

		this.#last = { screens, half, frame: placed.window };
		this.#logged = "";
		return { kind: "tiled", half, screens: screens.length };
	}

	#refused(reason?: string, message?: string): TileResult {
		if (reason === "denied") {
			this.#note(reason, () => this.#log.warn("Not moving windows: Stream Deck is not allowed to control them (Accessibility)"));
			return { kind: "denied" };
		}

		if (reason === "window") {
			return { kind: "none" };
		}

		throw new Error(message ?? "the script gave no window");
	}

	#note(outcome: string, write: () => void): void {
		if (this.#logged !== outcome) {
			this.#logged = outcome;
			write();
		}
	}
}
